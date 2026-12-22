import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import { createDapicClients, stripReferenciaPrefix, parseDapicDateTime, stableItemIndexes, isGarrafaBrinde, waitMsFromDapicError, sleep, mapWithConcurrency, parseTabelaPrecosLabel, setDapicDeadline, getDapicDeadline, type DapicClient } from "@/lib/connectors/dapic";
// (import type { Prisma } removido abaixo — já importado acima como valor+tipo)
import { displayGroupFor, sellsProducts, PRIMARY_STORE_CODE_BY_CLIENT_LABEL, verificarArmazemNovo, carregarArmazensConhecidos } from "@/lib/connectors/armazenadores";
import { upsertStockSnapshots, upsertStockSnapshotsDiario, type StockSnapshotRow } from "@/lib/connectors/upsert-stock";
import { upsertProductionOrders, type ProductionOrderRow } from "@/lib/connectors/upsert-production-order";
import { fetchPriceCatalogCached, inferTabelaPreco, type PriceCatalog } from "@/lib/connectors/tabela-preco";
import { sendTelegramMessage } from "@/lib/telegram";
import { getTopParaIncentivar, getTopVendidosPorLoja, getPromotionRows, getB2BClienteNomes, classifySaleChannel, sincronizarAtribuicoesComVendaReal } from "@/lib/metrics";
import { brasiliaDayStart, brasiliaDayEnd, todayBrasiliaStr } from "@/lib/filters";
import { buildClienteCadastroIndex, resolverClienteCadastro, type ClienteCadastroIndex } from "@/lib/cliente-cadastro-link";

// Lógica compartilhada pelas duas rotas de sync (/api/sync e /api/sync-evening) — precisam ser
// arquivos de rota separados (paths diferentes) porque o plano Hobby da Vercel só permite um
// cron job rodando 1x/dia CADA, e dois crons apontando pro mesmo path deixavam o registro deles
// num estado ambíguo (a sync da manhã simplesmente parou de disparar).

function toDateStr(d: Date) {
  return d.toISOString().slice(0, 10);
}

// Fase 0 de instrumentação passiva (2026-12-11, pedido do Rodrigo) — só CAPTURA o DataModificacao
// que a /faturas da DAPIC já manda, nunca inventa. Qualquer problema aqui (campo ausente, data
// inválida, ou qualquer erro inesperado) vira null + log de aviso, NUNCA uma exceção — a
// instrumentação não pode, em nenhuma circunstância, derrubar ou atrasar o sync real (ver
// Sale.dataModificacaoDapic no schema pro porquê de null nunca significar "não mudou").
function parseDataModificacaoDapicSegura(raw: string | null | undefined, faturaId: number): Date | null {
  try {
    if (!raw) {
      console.warn(`[instrumentacao] fatura ${faturaId}: DAPIC não mandou DataModificacao nesta sync`);
      return null;
    }
    const data = parseDapicDateTime(raw);
    if (isNaN(data.getTime())) {
      console.warn(`[instrumentacao] fatura ${faturaId}: DataModificacao recebida é inválida ("${raw}")`);
      return null;
    }
    return data;
  } catch (e) {
    console.warn(`[instrumentacao] fatura ${faturaId}: falha ao processar DataModificacao, seguindo sem o dado:`, e);
    return null;
  }
}

// Fase 1 do cache de reconciliação de faturas (2026-12-22, autorizada pelo Rodrigo depois do
// incidente de 6 dias travado + validação em produção do circuit breaker de orçamento — ver
// setDapicDeadline, dapic.ts). A Fase 0 (2026-12-11) só CAPTURAVA dataModificacaoDapic; esta fase
// USA esse dado pra pular as 2 chamadas caras (fetchFaturaProdutos + fetchFaturaDetalhe) de
// syncFaturas quando a fatura comprovadamente não mudou desde a última vez — são essas 2 chamadas
// por fatura, multiplicadas por centenas de faturas na janela de reconciliação de 7 dias, que
// martelam o rate-limit da DAPIC em cd-atacado toda sincronização, mesmo pra fatura que não mudou
// nada.
//
// Mescla o dataModificacaoDapic já gravado (pode vir de Sale OU Gift — mesma fatura pode ter os
// dois) numa única fonte de verdade por fatura. Se os valores discordarem entre si (não deveria
// acontecer — é replicado igual em cada linha/item da mesma fatura — mas dado real já surpreendeu
// antes), marca como "ambigua": nunca pula, sempre busca de novo. Conservador de propósito, dado
// financeiro real nunca é aproximado.
type ValorCacheDataModificacao = Date | null | "ambigua";

function mesclarCacheDataModificacao(
  linhas: { dapicVendaId: number; dataModificacaoDapic: Date | null }[]
): Map<number, ValorCacheDataModificacao> {
  const cache = new Map<number, ValorCacheDataModificacao>();
  for (const linha of linhas) {
    const atual = cache.get(linha.dapicVendaId);
    if (atual === undefined) {
      cache.set(linha.dapicVendaId, linha.dataModificacaoDapic);
      continue;
    }
    if (atual === "ambigua") continue;
    const mesmoValor =
      (atual === null && linha.dataModificacaoDapic === null) ||
      (atual !== null && linha.dataModificacaoDapic !== null && atual.getTime() === linha.dataModificacaoDapic.getTime());
    if (!mesmoValor) cache.set(linha.dapicVendaId, "ambigua");
  }
  return cache;
}

// Regra de skip: só pula quando os dois valores (o já gravado e o da listagem de agora) são
// conhecidos (não-null, não ambíguo) E idênticos. Qualquer outro caso — nunca visto antes, valor
// gravado null, valor atual null/inválido, valores diferentes, ou ambíguo entre Sale/Gift —
// busca de novo, igual ao comportamento de antes da Fase 1. Sem meio-termo: é exatidão ou busca.
function podeReaproveitarCacheDeFatura(
  dataGravada: ValorCacheDataModificacao | undefined,
  dataAtual: Date | null
): boolean {
  if (dataGravada === undefined || dataGravada === "ambigua" || dataGravada === null) return false;
  if (dataAtual === null) return false;
  return dataGravada.getTime() === dataAtual.getTime();
}

// Carrega o índice de ClienteCadastro 1x por chamada de syncVendas/syncFaturas (não 1x por
// venda) — ver cliente-cadastro-link.ts pro porquê do índice O(1) em vez de escanear a tabela
// inteira (26k+ linhas) item a item. Resolve Sale.clienteCadastroId/clienteCadastroMatchConfianca
// pra venda NOVA, de agora em diante (histórico anterior a esta migration é responsabilidade do
// backfill, ver scripts/clientes/backfill-clientecadastro-link.ts).
async function carregarClienteCadastroIndex(): Promise<ClienteCadastroIndex> {
  const candidatos = await prisma.clienteCadastro.findMany({ select: { id: true, dapicId: true, nome: true } });
  return buildClienteCadastroIndex(candidatos);
}

export async function syncArmazenadores(client: DapicClient) {
  const armazenadores = await client.fetchArmazenadores();
  // Achado na auditoria de falsos sucessos de 2026-11-12/13 (continuação da investigação do PR
  // #81): um token sempre tem pelo menos o próprio armazém (e, na prática, vários — CD/ATACADO/
  // Defeito/Bonificação/etc para cd-atacado, por exemplo) — resposta vazia aqui nunca é legítima
  // pra nenhum dos 5 tokens já configurados. Sem esta checagem, uma resposta vazia transitória da
  // API (HTTP 200 sem exceção, mesmo bug de transporte do PR #81, um nível acima) não lançava
  // nada: `storeByDapicId` ficava um Map vazio e `primaryStoreId` ficava `null`, e ISSO SE
  // PROPAGAVA: syncVendas/syncFaturas devolvem {vendas:0,...} na hora quando storeId é null (ver
  // `if (!storeId) return ...` logo no início de syncVendas), e syncEstoque descartava TODA linha
  // de estoque recebida via `if (!storeId) continue` — mesmo que a API de estoque (endpoint
  // diferente) tivesse devolvido dado real. O resultado era "sucesso" (ok:true, tudo zero) pra
  // vendas E estoque da loja inteira no ciclo, sem nenhum erro, sem SyncLog FAILED, sem aviso.
  // Lançar aqui fecha a cascata na origem, reusando o mesmo caminho de falha que já existe
  // (catch mais externo de syncOneClient, estágio "armazenadores") — nenhuma infraestrutura nova.
  if (armazenadores.length === 0) {
    throw new Error(
      `DAPIC /armazenadores (${client.label}) devolveu 0 armazenadores — tratando como falha (todo token conhecido tem pelo menos 1), não como ausência legítima`
    );
  }
  const storeByDapicId = new Map<number, string>();
  let primaryStoreId: string | null = null;
  let atacadoStoreId: string | null = null;

  // Achado em 2026-10-30: nunca houve aviso automático quando um armazenador novo aparece — o
  // incidente do "Conserto" só foi notado 5 dias depois, por inspeção visual do número errado.
  // Corrigido em 2026-10-31 (ver verificarArmazemNovo, armazenadores.ts): a 1ª versão comparava
  // por NOME contra um snapshot do Store tirado no início da sync — qualquer divergência de nome
  // (ou corrida entre syncs concorrentes lendo o mesmo snapshot) reacendia o alerta "novo" pra
  // sempre, mesmo o armazém já sendo conhecido. Agora a identidade é (token, Id DAPIC), persistida
  // de forma idempotente e segura sob concorrência (create + trata violação de unicidade).
  // Achado em 2026-11-01: essa correção tinha introduzido 1-2 queries por ARMAZÉM dentro do loop
  // (8-16 round-trips extras pro token cd-atacado a cada ~10min) — uma instabilidade pontual do
  // Neon durante o loop fazia todos os armazéns falharem juntos ("não foi possível confirmar").
  // carregarArmazensConhecidos faz 1 consulta só, antes do loop — o caminho comum (nada novo,
  // nada mudou) fica a 0 queries extras dentro dele.
  const cacheArmazensConhecidos = await carregarArmazensConhecidos(client.label);
  const armazensNovos: { descricao: string; dapicId: number; sells: boolean }[] = [];
  const falhasVerificacaoNovo: { descricao: string; dapicId: number }[] = [];
  const expectedPrimaryCode = PRIMARY_STORE_CODE_BY_CLIENT_LABEL[client.label];

  for (const a of armazenadores) {
    const sellsParaVerificacao = sellsProducts(a.Descricao);
    const verificacao = await verificarArmazemNovo(cacheArmazensConhecidos, client.label, a.Id, a.Descricao, sellsParaVerificacao);
    if (verificacao.ehNovo) {
      armazensNovos.push({ descricao: a.Descricao, dapicId: a.Id, sells: sellsParaVerificacao });
    } else if (verificacao.erro) {
      // Falha de banco que não é "já existe" — nunca afirma "é novo" sem conseguir persistir
      // (isso é exatamente o que causava o alerta repetitivo); só registra pra investigar.
      falhasVerificacaoNovo.push({ descricao: a.Descricao, dapicId: a.Id });
      console.error(`[syncArmazenadores] falha ao verificar armazém ${client.label}/${a.Id} (${a.Descricao}):`, verificacao.erro);
    }
    const existing = await prisma.store.findFirst({
      where: { OR: [{ code: a.Descricao }, { dapicArmazenadorId: a.Id }] },
    });
    const sells = sellsProducts(a.Descricao);
    const group = displayGroupFor(a.Descricao);
    const store = existing
      ? await prisma.store.update({
          // Bug real achado em 2026-09-23: esse update nunca reescrevia "sellsProducts", então um
          // valor errado gravado uma vez (ex: ATACADO com false) ficava preso pra sempre mesmo
          // depois da regra em sellsProducts() já calcular certo — corrigido incluindo o campo
          // aqui, igual o create já fazia.
          where: { id: existing.id },
          data: { dapicArmazenadorId: a.Id, displayGroup: group, sellsProducts: sells },
        })
      : await prisma.store.create({
          data: {
            code: a.Descricao,
            name: a.Descricao === "CD" ? "TVB Site e Atacado" : a.Descricao,
            dapicArmazenadorId: a.Id,
            sellsProducts: sells,
            displayGroup: group,
          },
        });
    storeByDapicId.set(a.Id, store.id);

    // Achado em 2026-10-30, causa raiz do incidente "Conserto": "o primeiro que vende, na ordem
    // que a API devolveu" não é o mesmo que "o CD" — um armazém novo mal-classificado que venha
    // antes do CD na resposta roubava o primaryStoreId silenciosamente. Pros tokens com âncora
    // configurada (PRIMARY_STORE_CODE_BY_CLIENT_LABEL), só o code esperado pode virar primário;
    // os demais tokens mantêm o comportamento antigo (nunca tiveram esse incidente, não vale
    // mudar comportamento sem necessidade).
    if (sells) {
      if (expectedPrimaryCode) {
        if (a.Descricao === expectedPrimaryCode) primaryStoreId = store.id;
      } else if (!primaryStoreId) {
        primaryStoreId = store.id;
      }
    }
    if (a.Descricao === "ATACADO") atacadoStoreId = store.id;
  }

  if (expectedPrimaryCode && !primaryStoreId) {
    // O armazém âncora não veio nesta resposta da API (ou veio com sells=false por algum motivo)
    // — tenta o registro já conhecido no banco antes de desistir, pra não perder sync à toa por
    // uma falha pontual da API em listar tudo.
    const fallback = await prisma.store.findFirst({ where: { code: expectedPrimaryCode } });
    if (fallback) {
      primaryStoreId = fallback.id;
      // .catch() em todo envio de alerta a partir daqui — achado na validação de 2026-10-30:
      // sem isso, uma falha do Telegram (rede, token inválido) propagava daqui pra fora de
      // syncArmazenadores, e por mais que syncOneClient isole a falha (item 4), isso reportaria
      // "falha total" pra loja inteira (estoque/vendas nem tentados) só por causa do ALERTA ter
      // falhado, não do dado. Alerta é melhor-esforço, nunca pode ser mais crítico que o sync.
      await sendTelegramMessage(
        `⚠️ syncArmazenadores (${client.label}): armazém "${expectedPrimaryCode}" não veio na resposta da API — usando registro já conhecido no banco. Verificar DAPIC.`,
        { adminOnly: true }
      ).catch((e) => console.error(`[syncArmazenadores] Telegram falhou (${client.label}):`, e?.message ?? e));
    } else {
      await sendTelegramMessage(
        `🚨 syncArmazenadores (${client.label}): armazém "${expectedPrimaryCode}" não encontrado (nem na API, nem no banco) — vendas/faturas deste token NÃO serão sincronizadas até resolver manualmente.`,
        { adminOnly: true }
      ).catch((e) => console.error(`[syncArmazenadores] Telegram falhou (${client.label}):`, e?.message ?? e));
    }
  }

  if (armazensNovos.length) {
    const linhas = armazensNovos
      .map((n) => `• "${n.descricao}" (Id DAPIC ${n.dapicId}) — classificado como ${n.sells ? "VENDE" : "não vende"} pela regra atual`)
      .join("\n");
    await sendTelegramMessage(
      `🆕 Armazém novo encontrado no DAPIC (token ${client.label}):\n${linhas}\nConfirme a classificação antes de confiar nos números dessa loja/canal.`,
      { adminOnly: true }
    ).catch((e) => console.error(`[syncArmazenadores] Telegram falhou (${client.label}):`, e?.message ?? e));
  }

  if (falhasVerificacaoNovo.length) {
    // Mensagem DELIBERADAMENTE diferente da de "armazém novo" — nunca afirma novidade sem
    // conseguir persistir (ver verificarArmazemNovo). Se isso se repetir toda sync, é sinal de
    // problema de conexão com o Neon, não de armazém novo de verdade.
    const linhas = falhasVerificacaoNovo.map((n) => `• "${n.descricao}" (Id DAPIC ${n.dapicId})`).join("\n");
    await sendTelegramMessage(
      `⚠️ syncArmazenadores (${client.label}): não foi possível confirmar se os armazéns abaixo já são conhecidos (falha de banco, ver logs):\n${linhas}`,
      { adminOnly: true }
    ).catch((e) => console.error(`[syncArmazenadores] Telegram falhou (${client.label}):`, e?.message ?? e));
  }

  return { storeByDapicId, primaryStoreId, atacadoStoreId };
}

export async function syncEstoque(client: DapicClient, storeByDapicId: Map<number, string>) {
  const linhas = await client.fetchEstoqueTodosArmazenadores();
  // Achado na investigação forense de 2026-11-12 (defasagem real de ~3h no estoque de produção):
  // a API do DAPIC responder HTTP 200 com lista vazia (hiccup transitório do lado deles, nunca
  // confirmado estoque genuinamente zerado em TODOS os produtos de uma loja ativa de verdade) não
  // lançava exceção nenhuma aqui. `data` ficava vazio, o upsert era pulado (`if (data.length)`
  // abaixo) e a função devolvia `0` normalmente — syncOneClient tratava isso como sucesso
  // (estoque: 0), e o SyncLog(source="STOCK") do ciclo saía como SUCCESS com finishedAt=agora,
  // fazendo `atualizadoEm` (getLastEstoqueSyncTime) avançar mesmo com o StockSnapshot daquela loja
  // intocado — dado antigo sendo reportado como fresco, sem nenhum aviso em lugar nenhum. Lançar
  // aqui reusa o caminho de falha que JÁ EXISTE (falhaDeLoja em syncOneClient, mesmo tratamento de
  // qualquer outra falha de API) — não inventa retry nem log novo, só impede que "vazio" seja
  // tratado como "sucesso com zero registros".
  if (linhas.length === 0) {
    throw new Error(
      `DAPIC /armazenadores/produtos (${client.label}) devolveu 0 linhas — tratando como falha (estoque de loja ativa nunca é zero de verdade), não como estoque vazio legítimo`
    );
  }
  const data: StockSnapshotRow[] = [];
  for (const l of linhas) {
    const storeId = storeByDapicId.get(l.IdArmazenador);
    if (!storeId) continue;
    // Achado real em 2026-11-24 (pedido do Rodrigo: "não quero que matéria prima tenha no
    // radar"): /armazenadores/produtos devolve, junto com produto acabado de verdade, linhas de
    // insumo de produção (ilhós, zíper, tecido, etiqueta genérica, embalagem, base de camiseta
    // semi-acabada) — essas linhas SEMPRE vêm com Grupo null no DAPIC, aparecem IDENTICAMENTE em
    // TODO armazém (inclusive lojas de venda normais, não um armazém de insumo isolado) e nunca
    // têm estoque real (quantidadeReal sempre 0). Confirmado contra produção: de ~2771 linhas por
    // loja, exatamente as mesmas 60 têm Grupo null — produto acabado de verdade SEMPRE tem Grupo
    // (Camisetas, Calça, Classic Lisa, etc.). Pular aqui, antes de gravar em StockSnapshot/
    // StockSnapshotDiario, é a correção na raiz — resolve em toda tela que lê StockSnapshot
    // (Estoque, Distribuição, Planejamento, Mapa de Compras, Estoque Mínimo Manual) de uma vez,
    // em vez de filtrar em cada UI separadamente.
    if (l.Grupo == null) continue;
    data.push({
      storeId,
      cod: String(l.IdGradeProduto),
      produto: stripReferenciaPrefix(l.Produto),
      grupo: l.Grupo,
      cor: l.Cor ?? null,
      tamanho: l.Tamanho ?? null,
      colecao: l.Colecao ?? null,
      quantidadeDisponivel: l.QuantidadeReal ?? l.Quantidade ?? 0,
      estoqueMinimo: null,
      valorCusto: l.ValorCusto ?? null,
    });
  }
  if (data.length) {
    await upsertStockSnapshots(prisma, data);
    // Histórico diário (StockSnapshotDiario, 2026-11-19) — mesma linha buscada acima, sem chamada
    // extra à API. "diaBrasilia" trunca pra meia-noite de Brasília: o cron roda várias vezes ao
    // dia (vercel.json), então o upsert em storeId+cod+data garante 1 linha por dia só, com o
    // valor da ÚLTIMA sync daquele dia — nunca duplica mesmo rodando de novo no mesmo dia.
    const diaBrasilia = brasiliaDayStart(todayBrasiliaStr(new Date()));
    await upsertStockSnapshotsDiario(prisma, data, diaBrasilia);
  }
  return data.length;
}

// Pro token cd-atacado, vendaspdv só tem devolução de verdade — a venda do canal Site+Atacado
// vem de /faturas (confirmado com Rodrigo em 2026-08-10). As linhas "Venda" que aparecem aqui
// pra esse token são só o lado de troca (pareada com uma devolução), não a venda real — ignora.
//
// Bug real achado em 2026-09-23: pra esse token, tudo (inclusive devolução real de atacado) era
// gravado sempre na loja "site" (storeId/primaryStoreId=CD) — a loja ATACADO só recebia estoque,
// nunca venda/devolução, então produto de atacado aparecia misturado em "TVB Site e Atacado".
// Corrigido: quando `atacadoStoreId` existe (só acontece pro token cd-atacado), cada linha escolhe
// a loja pela tabelaPreco já inferida (mesmo sinal que já era usado só pro filtro de canal B2B/B2C).
// Preço pago que não bate com nenhuma tabela do catálogo (null) é comum em pedido de atacado com
// preço negociado (ver comentário em canalWhere/classifySaleChannel, core.ts). Antes isso ficava
// "perdido" como null e vazava pro filtro de "Tabela varejo" na Visão Geral (saleWhere trata null
// como "passa junto" em qualquer tabela selecionada). Delega pra classifySaleChannel — a MESMA
// função que decide canal em qualquer outro lugar do projeto — em vez de reimplementar a regra
// aqui; só traduz o resultado de volta pro formato de string que o campo tabelaPreco espera. Só
// se aplica quando atacadoStoreId existe (só pro token cd-atacado — física não tem esse canal,
// confirmado com o Rodrigo em 2026-09-30).
function inferTabelaPrecoComFallbackCliente(
  cod: string,
  valorUnitario: number,
  catalog: PriceCatalog,
  clienteNome: string | null,
  b2bClientes: Set<string>
): string | null {
  const inferido = inferTabelaPreco(cod, valorUnitario, catalog);
  if (inferido !== null) return inferido;
  const classificacao = classifySaleChannel(inferido, clienteNome, b2bClientes);
  return classificacao.channel === "B2B" ? "Tabela atacado" : null;
}

export async function syncVendas(
  client: DapicClient,
  storeId: string | null,
  atacadoStoreId: string | null,
  dias: number,
  priceCatalog: PriceCatalog
) {
  if (!storeId) return { vendas: 0, devolucoes: 0, brindes: 0, vendedorCorrigido: [] as VendedorCorrigido[], divergencias: [] as DivergenciaReconciliacao[] };
  const siteStoreId: string = storeId;
  const contaVendaDoPdv = client.label !== "cd-atacado";
  const [b2bClientes, clienteCadastroIndex] = await Promise.all([
    atacadoStoreId ? getB2BClienteNomes() : Promise.resolve(new Set<string>()),
    carregarClienteCadastroIndex(),
  ]);
  const hoje = new Date();
  const inicio = new Date(hoje);
  inicio.setDate(inicio.getDate() - dias);
  const vendasPdv = await client.fetchVendasPdv(toDateStr(inicio), toDateStr(hoje));

  const saleData: Prisma.SaleCreateManyInput[] = [];
  const returnData: Prisma.ReturnCreateManyInput[] = [];
  const giftData: Prisma.GiftCreateManyInput[] = [];

  // atacadoStoreId só vem preenchido pro token cd-atacado — nos outros (loja física), sempre cai
  // em `storeId` (comportamento igual ao de antes).
  function resolveStoreId(tabelaPreco: string | null): string {
    return tabelaPreco === "Tabela atacado" && atacadoStoreId ? atacadoStoreId : siteStoreId;
  }

  // Tabela de preço REAL por venda (ver parseTabelaPrecosLabel, dapic.ts) — 1 chamada extra por
  // venda fechada com item de Venda/Devolução, buscada com concorrência limitada (volume medido em
  // 2026-10-01: no máximo ~30 vendas distintas/loja num dia, então nem um limite baixo vira
  // gargalo de tempo). Pulado pra vendas que só têm Brinde (tabelaPreco não é usado ali).
  // Mitigação (2026-12-09, incidente real): concorrência 8 disparava rajadas de /vendaspdv/{id}
  // quase simultâneas, confirmadas no log recebendo 429 no mesmo milissegundo. Reduzido pra 1
  // (sequencial, com o novo intervalo padrão de mapWithConcurrency) — custo de tempo irrelevante
  // dado o volume baixo (~30/loja), muito menor que os 45-54s perdidos por 429 repetido.
  const vendasComItemRelevante = vendasPdv.filter(
    (v) =>
      v.Status === "Fechada" &&
      v.DataFechamento &&
      v.Produtos.some((item) => (item.Tipo === "Venda" && contaVendaDoPdv) || item.Tipo === "Devolução")
  );
  const tabelaPrecoRealPorVenda = new Map<number, string | null>(
    await mapWithConcurrency(vendasComItemRelevante, 1, async (v) => {
      const detalhe = await client.fetchVendaPdvDetalhe(v.Id).catch(() => null);
      return [v.Id, parseTabelaPrecosLabel(detalhe?.TabelaPrecos)] as const;
    })
  );

  for (const venda of vendasPdv) {
    if (venda.Status !== "Fechada" || !venda.DataFechamento) continue;
    const saleDate = parseDapicDateTime(venda.DataFechamento);

    // Índice determinístico pelo CONTEÚDO dos itens, não pelo item.Id da API (instável — ver
    // stableItemIndexes em dapic.ts). Calculado sobre a venda inteira (Venda+Devolução+Brinde
    // juntos): cada Tipo grava numa tabela diferente, então não colide entre si mesmo
    // compartilhando o índice.
    const itemIndexes = stableItemIndexes(
      venda.Produtos,
      (p) => `${p.IdGradeProduto ?? venda.Codigo}::${p.Quantidade}::${p.ValorLiquido.toFixed(2)}::${p.Tipo}`
    );

    venda.Produtos.forEach((item, pos) => {
      const itemIndex = itemIndexes[pos];
      const cod = item.IdGradeProduto != null ? String(item.IdGradeProduto) : venda.Codigo;
      if (item.Tipo === "Venda" && contaVendaDoPdv) {
        const tabelaPreco =
          tabelaPrecoRealPorVenda.get(venda.Id) ??
          inferTabelaPrecoComFallbackCliente(cod, item.ValorUnitario, priceCatalog, venda.Cliente ?? null, b2bClientes);
        // /vendaspdv nunca expõe identificador de cliente (só o nome em texto livre) — ver
        // cliente-cadastro-link.ts. Resolução aqui só pode chegar em confianca "NOME" (ou null).
        const resolucaoCliente = resolverClienteCadastro({ clienteNome: venda.Cliente ?? null }, clienteCadastroIndex);
        saleData.push({
          storeId: resolveStoreId(tabelaPreco),
          dapicVendaId: venda.Id,
          itemIndex,
          cod,
          produto: item.Produto,
          grupo: item.Grupo ?? "(sem grupo)",
          cor: item.Cor ?? null,
          tamanho: item.Tamanho ?? null,
          marca: item.Marca ?? null,
          colecao: item.Colecao ?? null,
          clienteNome: venda.Cliente ?? null,
          clienteCadastroId: resolucaoCliente?.clienteCadastroId ?? null,
          clienteCadastroMatchConfianca: resolucaoCliente?.confianca ?? null,
          vendedor: venda.Vendedor ?? null,
          cidade: venda.Cidade?.Nome ?? null,
          estado: venda.Cidade?.Estado ?? null,
          quantidade: item.Quantidade,
          valorTotalLiquido: isGarrafaBrinde(item.Produto) ? 0 : item.ValorLiquido,
          tabelaPreco,
          codigo: venda.Codigo ?? null,
          saleDate,
        });
      } else if (item.Tipo === "Devolução") {
        const tabelaPreco =
          tabelaPrecoRealPorVenda.get(venda.Id) ??
          inferTabelaPrecoComFallbackCliente(cod, item.ValorUnitario, priceCatalog, venda.Cliente ?? null, b2bClientes);
        returnData.push({
          storeId: resolveStoreId(tabelaPreco),
          dapicVendaId: venda.Id,
          itemIndex,
          cod,
          produto: item.Produto,
          grupo: item.Grupo ?? "(sem grupo)",
          cor: item.Cor ?? null,
          tamanho: item.Tamanho ?? null,
          marca: item.Marca ?? null,
          colecao: item.Colecao ?? null,
          tabelaPreco,
          quantidade: item.Quantidade,
          valorTotal: item.ValorLiquido,
          returnDate: saleDate,
        });
      } else if (item.Tipo === "Brinde") {
        giftData.push({
          storeId,
          dapicVendaId: venda.Id,
          itemIndex,
          cod,
          produto: item.Produto,
          grupo: item.Grupo ?? "(sem grupo)",
          cor: item.Cor ?? null,
          tamanho: item.Tamanho ?? null,
          marca: item.Marca ?? null,
          colecao: item.Colecao ?? null,
          clienteNome: venda.Cliente ?? null,
          quantidade: item.Quantidade,
          valorTotalLiquido: item.ValorLiquido,
          giftDate: saleDate,
        });
      }
    });
  }

  // Idempotente em cima de (storeId, dapicVendaId, itemIndex) — o cron roda 2x/dia olhando sempre
  // "últimos N dias", então as janelas se sobrepõem. Brinde continua com createMany + skipDuplicates
  // (sem campo conhecido que precise de correção depois). Venda usa upsert em massa que ATUALIZA o
  // "vendedor" no conflito, em vez de só pular — achado em 2026-09-01 (Rodrigo): a loja às vezes
  // bate a venda com um vendedor e corrige quem atendeu de verdade DEPOIS no DAPIC (ex: Ingrid
  // registrou uma venda que era da Thye Mattos, cliente do Alexander); sem atualizar, ficávamos
  // travados no vendedor errado pra sempre depois da 1ª sync daquela venda. Devolução usa o mesmo
  // padrão de upsert pra "colecao" — ver upsertReturnsComColecaoAtualizavel acima (achado 2026-10-01,
  // auditoria de Data Quality).
  const storeIdsPossiveis = atacadoStoreId ? [siteStoreId, atacadoStoreId] : [siteStoreId];
  await resolveStoreIdsEstaveis(prisma.sale, saleData as { dapicVendaId: number; itemIndex: number; storeId: string }[], storeIdsPossiveis);
  await resolveStoreIdsEstaveis(prisma.return, returnData as { dapicVendaId: number; itemIndex: number; storeId: string }[], storeIdsPossiveis);

  const vendedorCorrigido = await upsertSalesComVendedorAtualizavel(saleData);
  await upsertReturnsComColecaoAtualizavel(returnData);
  await upsertGiftsComColecaoAtualizavel(giftData);

  const divergencias = (
    await Promise.all([
      reconciliarLotePersistido(
        "Sale",
        saleData.map((s) => ({ storeId: s.storeId as string, dapicVendaId: s.dapicVendaId as number, itemIndex: s.itemIndex as number, valor: s.valorTotalLiquido as number })),
        (args) =>
          prisma.sale
            .findMany({ ...args, select: { storeId: true, dapicVendaId: true, itemIndex: true, valorTotalLiquido: true } })
            .then((rows) => rows.map((r) => ({ storeId: r.storeId, dapicVendaId: r.dapicVendaId, itemIndex: r.itemIndex, valor: r.valorTotalLiquido })))
      ).catch((e) => { console.error(`[reconciliarLotePersistido] Sale (${client.label}) falhou:`, e?.message ?? e); return null; }),
      reconciliarLotePersistido(
        "Return",
        returnData.map((r) => ({ storeId: r.storeId as string, dapicVendaId: r.dapicVendaId as number, itemIndex: r.itemIndex as number, valor: r.valorTotal as number })),
        (args) =>
          prisma.return
            .findMany({ ...args, select: { storeId: true, dapicVendaId: true, itemIndex: true, valorTotal: true } })
            .then((rows) => rows.map((r) => ({ storeId: r.storeId, dapicVendaId: r.dapicVendaId as number, itemIndex: r.itemIndex as number, valor: r.valorTotal })))
      ).catch((e) => { console.error(`[reconciliarLotePersistido] Return (${client.label}) falhou:`, e?.message ?? e); return null; }),
      reconciliarLotePersistido(
        "Gift",
        giftData.map((g) => ({ storeId: g.storeId as string, dapicVendaId: g.dapicVendaId as number, itemIndex: g.itemIndex as number, valor: g.valorTotalLiquido as number })),
        (args) =>
          prisma.gift
            .findMany({ ...args, select: { storeId: true, dapicVendaId: true, itemIndex: true, valorTotalLiquido: true } })
            .then((rows) => rows.map((r) => ({ storeId: r.storeId, dapicVendaId: r.dapicVendaId, itemIndex: r.itemIndex, valor: r.valorTotalLiquido })))
      ).catch((e) => { console.error(`[reconciliarLotePersistido] Gift (${client.label}) falhou:`, e?.message ?? e); return null; }),
    ])
  ).filter((d): d is DivergenciaReconciliacao => d !== null);

  return { vendas: saleData.length, devolucoes: returnData.length, brindes: giftData.length, vendedorCorrigido, divergencias };
}

// Preserva o storeId já gravado pra um item (dapicVendaId+itemIndex) já visto antes, mesmo que a
// classificação de canal mude numa sync futura (preço reclassificado no catálogo, cliente virando
// B2B confirmado via CNPJ, etc). Sem isso, o storeId calculado por resolveStoreId (derivado e
// portanto mutável) podia divergir entre duas sincronizações do MESMO item — e como a chave de
// idempotência (storeId, dapicVendaId, itemIndex) inclui justamente o storeId, isso não colidia
// com nada: o item era inserido DE NOVO sob o novo storeId, duplicando a venda.
//
// Bug real achado em 2026-10-01: fatura NITHI (Id 11473, 52 itens) e PROS (Id 11472, 44 itens)
// duplicadas exatamente assim — sincronizadas 1ª vez (storeId=CD) antes do commit 87ead95
// (CNPJ passou a contar como sinal de B2B), e de novo (storeId=ATACADO) numa sync horas depois,
// já com o commit no ar e o cliente reclassificado. R$20.076,08 de venda duplicada até ser achado.
//
// Só precisa consultar quando há mais de 1 storeId candidato (atacadoStoreId existe, só pro
// token cd-atacado) — nos outros clientes resolveStoreId sempre devolve o mesmo valor, sem risco.
type EstavelFindMany = (args: {
  where: { storeId: { in: string[] }; dapicVendaId: { in: number[] } };
  select: { dapicVendaId: true; itemIndex: true; storeId: true };
}) => Promise<{ dapicVendaId: number | null; itemIndex: number | null; storeId: string }[]>;

async function resolveStoreIdsEstaveis<T extends { dapicVendaId: number; itemIndex: number; storeId: string }>(
  model: { findMany: EstavelFindMany },
  items: T[],
  storeIdsPossiveis: string[]
): Promise<void> {
  if (items.length === 0 || storeIdsPossiveis.length < 2) return;
  const dapicVendaIds = [...new Set(items.map((i) => i.dapicVendaId))];
  const existentes = await model.findMany({
    where: { storeId: { in: storeIdsPossiveis }, dapicVendaId: { in: dapicVendaIds } },
    select: { dapicVendaId: true, itemIndex: true, storeId: true },
  });
  const storeIdExistente = new Map(existentes.map((e) => [`${e.dapicVendaId}::${e.itemIndex}`, e.storeId]));
  for (const item of items) {
    const existente = storeIdExistente.get(`${item.dapicVendaId}::${item.itemIndex}`);
    if (existente) item.storeId = existente;
  }
}

export type DivergenciaReconciliacao = {
  tabela: "Sale" | "Return" | "Gift";
  faltando: number;
  divergente: number;
  total: number;
  exemplos: string[];
};

// Achado em 2026-10-30: nunca existiu reconciliação origem(DAPIC)×destino(Neon) em lugar nenhum
// do pipeline — checkForDuplicateSales (mais abaixo) só compara duplicata DENTRO do próprio
// banco, nunca contra o que a API realmente devolveu. Reconcilia por LOTE (as chaves que ESTA
// chamada acabou de processar, não a janela inteira — evita misturar com syncs anteriores) logo
// depois do upsert: reconsulta do Neon exatamente essas chaves e compara o valor esperado (já
// computado em memória, sem round-trip extra à API) contra o que foi persistido de verdade.
// "faltando" é sempre bug real (upsert idempotente sempre deveria bater); divergência de valor
// tolera R$0,01 (arredondamento float). Nunca pode ser fatal — é auditoria por cima do sync que
// já rodou com sucesso, não uma segunda chance de gravar.
export async function reconciliarLotePersistido(
  tabela: DivergenciaReconciliacao["tabela"],
  esperado: { storeId: string; dapicVendaId: number; itemIndex: number; valor: number }[],
  buscarPersistido: (args: {
    where: { storeId: { in: string[] }; dapicVendaId: { in: number[] } };
  }) => Promise<{ storeId: string; dapicVendaId: number; itemIndex: number; valor: number }[]>
): Promise<DivergenciaReconciliacao | null> {
  if (esperado.length === 0) return null;
  const chave = (d: { storeId: string; dapicVendaId: number; itemIndex: number }) =>
    `${d.storeId}::${d.dapicVendaId}::${d.itemIndex}`;
  const storeIds = [...new Set(esperado.map((d) => d.storeId))];
  const dapicVendaIds = [...new Set(esperado.map((d) => d.dapicVendaId))];
  const persistidos = await buscarPersistido({ where: { storeId: { in: storeIds }, dapicVendaId: { in: dapicVendaIds } } });
  const persistidoPorChave = new Map(persistidos.map((p) => [chave(p), p.valor]));

  let faltando = 0;
  let divergente = 0;
  const exemplos: string[] = [];
  for (const d of esperado) {
    const real = persistidoPorChave.get(chave(d));
    if (real === undefined) {
      faltando++;
      if (exemplos.length < 5) exemplos.push(`${chave(d)} (faltando)`);
    } else if (Math.abs(real - d.valor) > 0.01) {
      divergente++;
      if (exemplos.length < 5) exemplos.push(`${chave(d)} (esperado ${d.valor}, real ${real})`);
    }
  }
  if (faltando === 0 && divergente === 0) return null;
  return { tabela, faltando, divergente, total: esperado.length, exemplos };
}

type VendedorCorrigido = {
  clienteNome: string | null;
  produto: string;
  saleDate: Date;
  vendedorAntigo: string | null;
  vendedorNovo: string | null;
};

// Achado em produção real (2026-11-28, volume de Black Friday): um único INSERT multi-row vira
// 1 bind variable por campo por linha — o Postgres rejeita acima de 32767 no total ("too many
// bind variables... expected maximum of 32767, received 37212"), e esse erro só aparece quando o
// lote de UM sync fica grande o bastante (aqui, syncFaturas de cd-atacado num dia de pico: 1772
// linhas de Sale × 21 params = 37212). Quebra em lotes bem abaixo do limite, por segurança — 1000
// linhas é o pior caso real (Sale, 21 params/linha) ficando em 21000, com folga enorme sobre
// 32767, e nem de longe o volume de 1 dia (mesmo de pico) excede uns poucos lotes.
const MAX_LINHAS_POR_INSERT_RAW = 1000;

function chunk<T>(items: T[], tamanho: number): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < items.length; i += tamanho) lotes.push(items.slice(i, i + tamanho));
  return lotes;
}

// Upsert em massa: insere venda nova normalmente, e no conflito (venda já sincronizada antes) só
// atualiza o campo "vendedor" — ver comentário acima em syncVendas. Detecta e devolve os casos
// onde o vendedor realmente mudou (não toda venda já existente, só as que tiveram correção de
// verdade), pra entrar no resumo do Telegram.
export async function upsertSalesComVendedorAtualizavel(saleData: Prisma.SaleCreateManyInput[]): Promise<VendedorCorrigido[]> {
  if (saleData.length === 0) return [];
  // storeId não é mais único no lote (cd-atacado agora espalha venda entre loja site e atacado,
  // ver resolveStoreId em syncVendas) — filtrar só pelas lojas que aparecem, senão a busca abaixo
  // ignorava a "vendedor antigo" de metade do lote.
  const storeIds = [...new Set(saleData.map((s) => s.storeId as string))];
  const dapicVendaIds = [...new Set(saleData.map((s) => s.dapicVendaId as number))];

  const existentes = await prisma.sale.findMany({
    where: { storeId: { in: storeIds }, dapicVendaId: { in: dapicVendaIds } },
    select: { dapicVendaId: true, itemIndex: true, vendedor: true },
  });
  const vendedorAntigoPorChave = new Map(existentes.map((e) => [`${e.dapicVendaId}::${e.itemIndex}`, e.vendedor]));

  // Achado em produção (2026-11-08): o Postgres não infere sozinho que o parâmetro bound deste
  // placeholder é do tipo enum "ClienteCadastroMatchConfianca" — sem o cast explícito, toda
  // sincronização de venda NOVA (todas as lojas via syncVendas + cd-atacado via syncFaturas, já
  // que as duas passam por este INSERT) falhava com "column ... is of type
  // ClienteCadastroMatchConfianca but expression is of type text" (código 42804), reportado pelo
  // Rodrigo como "sync de todas as lojas dando errado". Cast explícito resolve pra qualquer valor
  // (incluindo NULL, que o Postgres aceita castado sem problema).
  for (const lote of chunk(saleData, MAX_LINHAS_POR_INSERT_RAW)) {
    const values = lote.map(
      (s) => Prisma.sql`(
        ${randomUUID()}, ${s.storeId}, ${s.cod}, ${s.produto}, ${s.grupo}, ${s.cor ?? null}, ${s.tamanho ?? null},
        ${s.colecao ?? null}, ${s.marca ?? null}, ${s.clienteNome ?? null}, ${s.vendedor ?? null}, ${s.tabelaPreco ?? null},
        ${s.cidade ?? null}, ${s.estado ?? null}, ${s.quantidade}, ${s.valorTotalLiquido}, ${s.saleDate},
        ${s.dapicVendaId}, ${s.itemIndex}, ${s.clienteCadastroId ?? null}, (${s.clienteCadastroMatchConfianca ?? null})::"ClienteCadastroMatchConfianca",
        ${s.dataModificacaoDapic ?? null}
      )`
    );

    await prisma.$executeRaw`
      INSERT INTO "Sale" (
        "id", "storeId", "cod", "produto", "grupo", "cor", "tamanho",
        "colecao", "marca", "clienteNome", "vendedor", "tabelaPreco",
        "cidade", "estado", "quantidade", "valorTotalLiquido", "saleDate",
        "dapicVendaId", "itemIndex", "clienteCadastroId", "clienteCadastroMatchConfianca",
        "dataModificacaoDapic"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("storeId", "dapicVendaId", "itemIndex") DO UPDATE SET
        "vendedor" = EXCLUDED."vendedor",
        -- Recalculado a cada sync a partir do ClienteCadastro atual — nunca pior do que o que já
        -- estava: ou mantém a mesma resolução, ou melhora (ex: ClienteCadastro daquele cliente foi
        -- sincronizado/corrigido depois da 1ª vez que esta venda foi gravada).
        "clienteCadastroId" = EXCLUDED."clienteCadastroId",
        "clienteCadastroMatchConfianca" = EXCLUDED."clienteCadastroMatchConfianca",
        -- Achado em 2026-11-26 (alerta real de reconciliarLotePersistido): valor não era atualizado
        -- em conflito, só gravado na 1ª inserção. Se o DAPIC corrige/edita o valor do item DEPOIS
        -- (ex: desconto aplicado, erro de digitação corrigido na loja) e a venda ainda cai dentro da
        -- janela normal de 1 dia ou da janela de reconciliação por Modificacao, a sync seguinte
        -- recalculava "esperado" certo mas nunca gravava — o banco ficava travado no valor velho pra
        -- sempre, e reconciliarLotePersistido alertava pra sempre, sync após sync, sem nenhuma
        -- correção automática possível. Mesmo princípio já aplicado a "vendedor" acima.
        "valorTotalLiquido" = EXCLUDED."valorTotalLiquido",
        -- Fase 0 de instrumentação (2026-12-11): COALESCE, nunca sobrescreve com null um valor já
        -- válido — mesmo padrão já usado pra "colecao" em Gift/Return (ver essas funções abaixo).
        -- syncVendas (demais lojas, via /vendaspdv) nunca manda este campo — EXCLUDED vem null
        -- nesse caminho, e o COALESCE preserva o que já estava (sempre null, já que nunca foi
        -- setado), sem nenhuma mudança de comportamento pra essas lojas.
        "dataModificacaoDapic" = COALESCE(EXCLUDED."dataModificacaoDapic", "Sale"."dataModificacaoDapic")
    `;
  }

  const corrigidos: VendedorCorrigido[] = [];
  for (const s of saleData) {
    const antigo = vendedorAntigoPorChave.get(`${s.dapicVendaId}::${s.itemIndex}`);
    if (antigo !== undefined && antigo !== null && antigo !== s.vendedor) {
      corrigidos.push({
        clienteNome: s.clienteNome as string | null,
        produto: s.produto as string,
        saleDate: s.saleDate as Date,
        vendedorAntigo: antigo,
        vendedorNovo: s.vendedor as string | null,
      });
    }
  }
  return corrigidos;
}

// Bug real achado em 2026-10-01 (auditoria de Data Quality, pedido do Rodrigo): 98.9% das
// devoluções do banco ficavam com colecao=null, inclusive sincronizadas há poucos dias — não era
// "dado antigo de antes do campo existir" como o comentário antigo deste arquivo assumia. Causa
// raiz: /vendaspdv devolve Colecao preenchida pra linha de Devolução (confirmado reconsultando a
// API ao vivo pros mesmos registros que estavam null no banco — a informação SEMPRE existiu na
// origem), mas createMany+skipDuplicates trata Return como imutável desde a 1ª sincronização —
// se a API devolveu Colecao=null na primeira vez que o sync viu aquela devolução (ex: campo ainda
// não propagado no backend do DAPIC naquele instante), ficava null PRA SEMPRE, mesmo depois da
// API corrigir. Mesmo padrão de upsert já usado pra "vendedor" em Sale (ver função acima) —
// atualiza colecao no conflito, mas só quando o valor novo não é null (nunca regride um dado bom
// pra null se uma sync futura vier com o campo vazio por qualquer motivo transiente).
export async function upsertReturnsComColecaoAtualizavel(returnData: Prisma.ReturnCreateManyInput[]): Promise<void> {
  if (returnData.length === 0) return;
  for (const lote of chunk(returnData, MAX_LINHAS_POR_INSERT_RAW)) {
    const values = lote.map(
      (r) => Prisma.sql`(
        ${randomUUID()}, ${r.storeId}, ${r.cod}, ${r.produto}, ${r.grupo}, ${r.cor ?? null}, ${r.tamanho ?? null},
        ${r.marca ?? null}, ${r.tabelaPreco ?? null}, ${r.colecao ?? null}, ${r.quantidade}, ${r.valorTotal},
        ${r.returnDate}, ${r.dapicVendaId}, ${r.itemIndex}
      )`
    );

    await prisma.$executeRaw`
      INSERT INTO "Return" (
        "id", "storeId", "cod", "produto", "grupo", "cor", "tamanho",
        "marca", "tabelaPreco", "colecao", "quantidade", "valorTotal",
        "returnDate", "dapicVendaId", "itemIndex"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("storeId", "dapicVendaId", "itemIndex") DO UPDATE SET
        "colecao" = COALESCE(EXCLUDED."colecao", "Return"."colecao")
    `;
  }
}

// Achado em 2026-10-30: Gift (nos dois caminhos, vendaspdv e faturas) nunca atualizava em
// conflito (createMany+skipDuplicates puro) — a premissa de "sem campo conhecido que precise de
// correção depois" era suposição, não garantia (o mesmo tipo de suposição já causou o bug de
// Return.colecao acima, corrigido só pra Return na época). Mesmo padrão: só "colecao" é
// atualizável via COALESCE (nunca regride um dado bom pra null), demais campos ficam congelados —
// sem evidência de precisarem de correção, ao contrário de colecao.
export async function upsertGiftsComColecaoAtualizavel(giftData: Prisma.GiftCreateManyInput[]): Promise<void> {
  if (giftData.length === 0) return;
  for (const lote of chunk(giftData, MAX_LINHAS_POR_INSERT_RAW)) {
    const values = lote.map(
      (g) => Prisma.sql`(
        ${randomUUID()}, ${g.storeId}, ${g.cod}, ${g.produto}, ${g.grupo}, ${g.cor ?? null}, ${g.tamanho ?? null},
        ${g.colecao ?? null}, ${g.marca ?? null}, ${g.clienteNome ?? null}, ${g.quantidade}, ${g.valorTotalLiquido},
        ${g.giftDate}, ${g.dapicVendaId}, ${g.itemIndex}, ${g.dataModificacaoDapic ?? null}
      )`
    );

    await prisma.$executeRaw`
      INSERT INTO "Gift" (
        "id", "storeId", "cod", "produto", "grupo", "cor", "tamanho",
        "colecao", "marca", "clienteNome", "quantidade", "valorTotalLiquido",
        "giftDate", "dapicVendaId", "itemIndex", "dataModificacaoDapic"
      )
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("storeId", "dapicVendaId", "itemIndex") DO UPDATE SET
        "colecao" = COALESCE(EXCLUDED."colecao", "Gift"."colecao"),
        -- Fase 0 de instrumentação (2026-12-11) — mesmo padrão de "colecao" acima e de
        -- Sale.dataModificacaoDapic (ver upsertSalesComVendedorAtualizavel).
        "dataModificacaoDapic" = COALESCE(EXCLUDED."dataModificacaoDapic", "Gift"."dataModificacaoDapic")
    `;
  }
}

// Venda de verdade do canal Site+Atacado (só cd-atacado tem acesso a /faturas). Mesma chave de
// idempotência (storeId, dapicVendaId=Id da fatura, itemIndex) — nunca colide com vendaspdv
// porque esse token não grava mais Sale via vendaspdv (ver syncVendas).
//
// Bug real achado em 2026-09-23: toda fatura (site E atacado) caía sempre na loja "site" — ver
// comentário em syncVendas. Mesma correção aqui: fatura com tabelaPreco="Tabela atacado" vai pra
// loja ATACADO.
export async function syncFaturas(
  client: DapicClient,
  storeId: string | null,
  atacadoStoreId: string | null,
  dias: number,
  priceCatalog: PriceCatalog
) {
  if (!storeId || client.label !== "cd-atacado") return { vendas: 0, brindes: 0, divergencias: [] as DivergenciaReconciliacao[] };
  const [b2bClientes, clienteCadastroIndex] = await Promise.all([
    atacadoStoreId ? getB2BClienteNomes() : Promise.resolve(new Set<string>()),
    carregarClienteCadastroIndex(),
  ]);
  const hoje = new Date();
  const inicio = new Date(hoje);
  inicio.setDate(inicio.getDate() - dias);
  // Achado em 2026-11-24 (caso real: pedido Shopify #12191, Felipe Haddad, 2026-11-14): fatura
  // criada no dia D mas que só fecha (Status "Fechado") alguns dias depois (comum sob volume alto,
  // ex. Black Friday) nunca era capturada — o sync normal olha só a janela de 1 dia por
  // DataFechamento, e como não é revisitado, essa venda ficava perdida pra sempre. Mesma classe de
  // bug que já motivou reconciliarCancelamentosFaturas (ver abaixo) para o caso de cancelamento;
  // aqui é o caso de FECHAMENTO atrasado. Busca também por FiltrarPor=Modificacao (fechar a fatura
  // atualiza DataModificacao) numa janela mais larga (Math.max(dias, RECONCILIACAO_DIAS), nunca
  // menor que a janela normal nem que a reconciliação padrão), mescla com a lista normal sem
  // duplicar por Id. upsertSalesComVendedorAtualizavel (abaixo) já é idempotente — reprocessar uma
  // fatura que já foi sincronizada pela janela normal é seguro, nunca duplica.
  const diasModificadas = Math.max(dias, RECONCILIACAO_DIAS);
  const inicioModificadas = new Date(hoje);
  inicioModificadas.setDate(inicioModificadas.getDate() - diasModificadas);
  const [faturasJanela, faturasModificadas] = await Promise.all([
    client.fetchFaturas(toDateStr(inicio), toDateStr(hoje)),
    client.fetchFaturasModificadas(toDateStr(inicioModificadas), toDateStr(hoje)),
  ]);
  const faturasPorId = new Map(faturasJanela.map((f) => [f.Id, f]));
  for (const f of faturasModificadas) {
    if (!faturasPorId.has(f.Id)) faturasPorId.set(f.Id, f);
  }
  const faturas = [...faturasPorId.values()];

  const faturasFechadas = faturas.filter((f) => f.Status === "Fechado" && f.DataFechamento);

  // Fase 0 de instrumentação (ver comentário em parseDataModificacaoDapicSegura acima) — calculado
  // 1x aqui (não mais dentro do loop de baixo) porque a Fase 1 (cache, logo abaixo) precisa do
  // valor ANTES de decidir se busca produtos/detalhe de novo ou reaproveita o que já está gravado.
  const dataModificacaoPorFatura = new Map(
    faturasFechadas.map((f) => [f.Id, parseDataModificacaoDapicSegura(f.DataModificacao, f.Id)])
  );

  // Fase 1 do cache de reconciliação (ver comentário em podeReaproveitarCacheDeFatura acima) —
  // 1 query batched em Sale e 1 em Gift (nunca N+1), pelas MESMAS lojas possíveis que o resto da
  // função usa pra fatura de tabela atacado (storeId ou atacadoStoreId — uma fatura paga em
  // tabela atacado é gravada sob atacadoStoreId, ver resolução de tabelaPreco mais abaixo; sem
  // incluir os dois, essas faturas nunca bateriam no cache e sempre buscariam de novo — não é bug,
  // só perde a otimização pra esse subconjunto).
  const storeIdsPossiveisParaCache = atacadoStoreId ? [storeId, atacadoStoreId] : [storeId];
  const faturaIdsFechadas = faturasFechadas.map((f) => f.Id);
  const [salesCacheRows, giftsCacheRows] =
    faturaIdsFechadas.length === 0
      ? [[], []]
      : await Promise.all([
          prisma.sale.findMany({
            where: { storeId: { in: storeIdsPossiveisParaCache }, dapicVendaId: { in: faturaIdsFechadas } },
            select: { dapicVendaId: true, dataModificacaoDapic: true },
          }),
          prisma.gift.findMany({
            where: { storeId: { in: storeIdsPossiveisParaCache }, dapicVendaId: { in: faturaIdsFechadas } },
            select: { dapicVendaId: true, dataModificacaoDapic: true },
          }),
        ]);
  const cacheDataModificacao = mesclarCacheDataModificacao([...salesCacheRows, ...giftsCacheRows]);

  const faturasParaBuscar: typeof faturasFechadas = [];
  const faturasPuladasViaCache: typeof faturasFechadas = [];
  for (const fatura of faturasFechadas) {
    const dataAtual = dataModificacaoPorFatura.get(fatura.Id) ?? null;
    const dataGravada = cacheDataModificacao.get(fatura.Id);
    if (podeReaproveitarCacheDeFatura(dataGravada, dataAtual)) {
      faturasPuladasViaCache.push(fatura);
    } else {
      faturasParaBuscar.push(fatura);
    }
  }
  // Telemetria da Fase 1 — primeira medição real da taxa de acerto do cache em produção (a Fase 0
  // só instrumentou, nunca deu pra medir "quanto isso economizaria" de verdade, ver
  // project_investigacao_cache_dapic_faturas_fase0_20261211 na memória).
  console.log(
    `[syncFaturas] ${client.label}: ${faturasPuladasViaCache.length} fatura(s) pulada(s) via cache (DataModificacao inalterada), ${faturasParaBuscar.length} buscada(s) de novo (de ${faturasFechadas.length} fechada(s) na janela)`
  );

  // Achado em 2026-11-26 (incidente real: sync preso 15h+, lock reaberto a cada 6min sem nunca
  // completar — timeout de 300s da Vercel). Causa raiz: este loop buscava produtos+detalhe de
  // CADA fatura sequencialmente (2 chamadas de rede, 1 await por vez). Desde o PR #121 (2026-11-24)
  // a janela de busca inclui FiltrarPor=Modificacao numa janela de até RECONCILIACAO_DIAS=7 dias —
  // sob volume de Black Friday sustentado (~150-540 faturas/dia medidas), isso significa centenas a
  // milhares de faturas por chamada de sync, nunca teve concorrência. Mesmo padrão de
  // mapWithConcurrency já usado em syncVendas (ver tabelaPrecoRealPorVenda acima) pra resolver
  // exatamente esse tipo de gargalo — aqui nunca tinha sido aplicado.
  //
  // Só pra faturasParaBuscar (Fase 1, 2026-12-22) — faturasPuladasViaCache já tem dado correto no
  // banco de uma sync anterior, buscar produtos/detalhe de novo seria desperdiçar exatamente as 2
  // chamadas caras que essa fase existe pra evitar.
  const dadosPorFatura = new Map<number, { produtos: Awaited<ReturnType<typeof client.fetchFaturaProdutos>>; detalhe: Awaited<ReturnType<typeof client.fetchFaturaDetalhe>> | null }>();
  // Concorrência 16 (2026-11-26, pós-incidente): 8 ainda deixava a margem curta (~275s de 300s)
  // sob volume pós-Black Friday. O client DAPIC já tem retry/backoff pra 429 (ver
  // waitMsFromDapicError, dapic.ts) — um 429 ocasional sob concorrência maior só atrasa aquela
  // chamada específica, não derruba a sync.
  //
  // Reduzido pra 6 (2026-12-09, incidente real): 16 (e os 8 do syncVendas, ver acima) disparavam
  // rajadas de chamadas de detalhe quase simultâneas, confirmadas no log recebendo 429 no mesmo
  // milissegundo (Retry-After de 45-54s do DAPIC — rate limit estrito, cada 429 custa muito mais
  // que o tempo que a concorrência economiza). Não reduzido pra 1 como em syncVendas de propósito:
  // volume aqui pode ser ordens de magnitude maior (centenas/milhares de faturas/dia, ver achado
  // acima) — 6 é um meio-termo entre não reintroduzir o gargalo de 2026-11-26 (que motivou subir
  // de 8 pra 16) e não martelar o rate limit como 16 fazia. Ajustar de novo com dado real se
  // ainda estourar.
  await mapWithConcurrency(faturasParaBuscar, 6, async (fatura) => {
    const [produtos, detalhe] = await Promise.all([
      client.fetchFaturaProdutos(fatura.Id),
      // Tabela de preço REAL da fatura inteira (ver parseTabelaPrecosLabel, dapic.ts) — se a
      // chamada falhar (raro), cai pro heurístico antigo (inferTabelaPrecoComFallbackCliente) só
      // pra essa fatura, em vez de derrubar a sync inteira.
      client.fetchFaturaDetalhe(fatura.Id).catch(() => null),
    ]);
    dadosPorFatura.set(fatura.Id, { produtos, detalhe });
  });

  const saleData: Prisma.SaleCreateManyInput[] = [];
  const giftData: Prisma.GiftCreateManyInput[] = [];
  for (const fatura of faturasParaBuscar) {
    const saleDate = parseDapicDateTime(fatura.DataFechamento!);
    const { produtos, detalhe } = dadosPorFatura.get(fatura.Id)!;
    const tabelaPrecoReal = parseTabelaPrecosLabel(detalhe?.TabelaPrecos);
    const itemIndexes = stableItemIndexes(
      produtos,
      (p) => `${p.IdGradeProduto}::${p.Quantidade}::${p.Valores.ValorTotal.toFixed(2)}::${p.Tipo}`
    );
    // /faturas EXPÕE IdCliente (achado nesta migration, não capturado antes) — mesmo espaço de Id
    // de /clientes, bate 1:1 com ClienteCadastro.dapicId. Resolução aqui pode chegar em confianca
    // "ID" (sem comparação de nome nenhuma) — ver cliente-cadastro-link.ts.
    const resolucaoCliente = resolverClienteCadastro(
      { dapicIdCliente: fatura.IdCliente ?? null, clienteNome: fatura.Cliente ?? null },
      clienteCadastroIndex
    );
    // Fase 0 de instrumentação (ver comentário em parseDataModificacaoDapicSegura acima) — 1 valor
    // por fatura, igual aos demais campos fatura-level (clienteNome, cidade, estado) já replicados
    // em cada item/linha. Reaproveita o valor já calculado acima (não recalcula — evitaria logar o
    // mesmo aviso 2x pra fatura sem DataModificacao/com valor inválido).
    const dataModificacaoDapic = dataModificacaoPorFatura.get(fatura.Id) ?? null;

    produtos.forEach((item, pos) => {
      const itemIndex = itemIndexes[pos];
      if (item.Tipo === "Brinde") {
        giftData.push({
          storeId,
          dapicVendaId: fatura.Id,
          itemIndex,
          cod: String(item.IdGradeProduto),
          produto: stripReferenciaPrefix(item.Produto),
          grupo: item.Grupo ?? "(sem grupo)",
          cor: item.Cor ?? null,
          tamanho: item.Tamanho ?? null,
          marca: item.Marca ?? null,
          colecao: item.Colecao ?? null,
          clienteNome: fatura.Cliente ?? null,
          quantidade: item.Quantidade,
          valorTotalLiquido: item.Valores.ValorTotal,
          giftDate: saleDate,
          dataModificacaoDapic,
        });
        return;
      }
      if (item.Tipo !== "Venda") return;
      const tabelaPreco =
        tabelaPrecoReal ??
        inferTabelaPrecoComFallbackCliente(
          String(item.IdGradeProduto),
          item.Valores.ValorUnitario,
          priceCatalog,
          fatura.Cliente ?? null,
          b2bClientes
        );
      saleData.push({
        storeId: tabelaPreco === "Tabela atacado" && atacadoStoreId ? atacadoStoreId : storeId,
        dapicVendaId: fatura.Id,
        itemIndex,
        cod: String(item.IdGradeProduto),
        produto: stripReferenciaPrefix(item.Produto),
        grupo: item.Grupo ?? "(sem grupo)",
        cor: item.Cor ?? null,
        tamanho: item.Tamanho ?? null,
        marca: item.Marca ?? null,
        colecao: item.Colecao ?? null,
        clienteNome: fatura.Cliente ?? null,
        clienteCadastroId: resolucaoCliente?.clienteCadastroId ?? null,
        clienteCadastroMatchConfianca: resolucaoCliente?.confianca ?? null,
        cidade: fatura.Cidade ?? null,
        estado: fatura.Estado ?? null,
        quantidade: item.Quantidade,
        // item.Produto ainda tem a referência colada ("XXX - Garrafa...") nesse endpoint — isGarrafaBrinde
        // precisa do nome já stripado (stripReferenciaPrefix), senão o startsWith nunca bate aqui.
        valorTotalLiquido: isGarrafaBrinde(stripReferenciaPrefix(item.Produto)) ? 0 : item.Valores.ValorTotal,
        tabelaPreco,
        codigo: fatura.Codigo ?? null,
        saleDate,
        dataModificacaoDapic,
      });
    });
  }
  await upsertGiftsComColecaoAtualizavel(giftData);

  if (atacadoStoreId) {
    await resolveStoreIdsEstaveis(prisma.sale, saleData as { dapicVendaId: number; itemIndex: number; storeId: string }[], [storeId, atacadoStoreId]);
  }
  // Achado em 2026-10-30: era createMany+skipDuplicates puro — nunca corrigia se o DAPIC mudasse
  // algo depois (ex: reclassificação de tabela de preço). Mesmo padrão de upsert já usado pro
  // canal vendaspdv (ver upsertSalesComVendedorAtualizavel) — fatura não tem vendedor, mas
  // reaproveitar a mesma função evita uma segunda versão só pra "não atualizar nada".
  await upsertSalesComVendedorAtualizavel(saleData);

  const divergencias = (
    await Promise.all([
      reconciliarLotePersistido(
        "Sale",
        saleData.map((s) => ({ storeId: s.storeId as string, dapicVendaId: s.dapicVendaId as number, itemIndex: s.itemIndex as number, valor: s.valorTotalLiquido as number })),
        (args) =>
          prisma.sale
            .findMany({ ...args, select: { storeId: true, dapicVendaId: true, itemIndex: true, valorTotalLiquido: true } })
            .then((rows) => rows.map((r) => ({ storeId: r.storeId, dapicVendaId: r.dapicVendaId, itemIndex: r.itemIndex, valor: r.valorTotalLiquido })))
      ).catch((e) => { console.error(`[reconciliarLotePersistido] Sale/faturas (${client.label}) falhou:`, e?.message ?? e); return null; }),
      reconciliarLotePersistido(
        "Gift",
        giftData.map((g) => ({ storeId: g.storeId as string, dapicVendaId: g.dapicVendaId as number, itemIndex: g.itemIndex as number, valor: g.valorTotalLiquido as number })),
        (args) =>
          prisma.gift
            .findMany({ ...args, select: { storeId: true, dapicVendaId: true, itemIndex: true, valorTotalLiquido: true } })
            .then((rows) => rows.map((r) => ({ storeId: r.storeId, dapicVendaId: r.dapicVendaId, itemIndex: r.itemIndex, valor: r.valorTotalLiquido })))
      ).catch((e) => { console.error(`[reconciliarLotePersistido] Gift/faturas (${client.label}) falhou:`, e?.message ?? e); return null; }),
    ])
  ).filter((d): d is DivergenciaReconciliacao => d !== null);

  return { vendas: saleData.length, brindes: giftData.length, divergencias };
}

// Janela de reconciliação de cancelamento — não é "quantos dias de venda processar" (isso
// continua sendo 1, ver syncOneClient), é "quantos dias pra trás vale a pena reconferir se algo
// que já foi sincronizado mudou de status". 7 dias: folga generosa sobre os casos reais
// observados numa auditoria em 2026-10-01 (cancelamentos aconteceram em até ~2 dias do
// fechamento original) — ver reconciliarCancelamentos abaixo.
const RECONCILIACAO_DIAS = 7;

// Achado em 2026-10-01 (pedido do Rodrigo, auditoria de consistência): o sync normal só processa
// venda com Status "Fechada"/"Fechado" dentro da janela de 1 dia — se o DAPIC cancelar uma venda
// DEPOIS dela já ter sido sincronizada, o sync nunca revisita essa linha (e pior: ao cancelar, a
// API volta DataFechamento pra null, então nem dá pra usar "ainda tem DataFechamento" como pista).
// Medido ao vivo: 12 faturas já canceladas no DAPIC continuavam como Sale válida, R$4.442,30.
//
// Reconciliação: busca de novo, numa janela mais larga (RECONCILIACAO_DIAS), só o que foi
// MODIFICADO (`FiltrarPor: "Modificacao"`, não documentado antes — ver DataModificacao em
// dapic.ts) — pega cancelamento de venda cujo fechamento original já saiu da janela normal de 1
// dia. Só atualiza (nunca insere/deleta): se o item nunca foi "Fechada" pra começo de conversa,
// nunca virou Sale, não tem o que reconciliar. status/canceladaEm usam a MESMA chave de
// idempotência (storeId, dapicVendaId, itemIndex) já usada pelo resto do sync — recalculada com
// stableItemIndexes() igual a inserção original, senão o updateMany nunca acha a linha certa.
// Só marca Cancelada (não tenta reverter um cancelamento de volta pra Fechada automaticamente —
// caso não observado nos dados reais auditados; se acontecer, precisa de correção manual).
export function isStatusCancelada(status: string): boolean {
  return status === "Cancelada" || status === "Cancelado";
}

export async function reconciliarCancelamentosVendas(
  client: DapicClient,
  storeId: string | null,
  atacadoStoreId: string | null,
  // Parametrizável só pro backfill único (scripts/backfill-cancelamentos.ts, histórico completo)
  // — o sync normal sempre usa o default (RECONCILIACAO_DIAS, janela operacional de 7 dias).
  diasAtras = RECONCILIACAO_DIAS
): Promise<{ saleUpdates: number; returnUpdates: number }> {
  if (!storeId) return { saleUpdates: 0, returnUpdates: 0 };
  const storeIdsPossiveis = atacadoStoreId ? [storeId, atacadoStoreId] : [storeId];
  const hoje = new Date();
  const inicio = new Date(hoje);
  inicio.setDate(inicio.getDate() - diasAtras);
  const vendas = await client.fetchVendasPdvModificadas(toDateStr(inicio), toDateStr(hoje));

  let saleUpdates = 0;
  let returnUpdates = 0;
  for (const venda of vendas) {
    if (!isStatusCancelada(venda.Status)) continue;
    const itemIndexes = stableItemIndexes(
      venda.Produtos,
      (p) => `${p.IdGradeProduto ?? venda.Codigo}::${p.Quantidade}::${p.ValorLiquido.toFixed(2)}::${p.Tipo}`
    );
    for (let pos = 0; pos < venda.Produtos.length; pos++) {
      const item = venda.Produtos[pos];
      const itemIndex = itemIndexes[pos];
      if (item.Tipo === "Venda") {
        const r = await prisma.sale.updateMany({
          where: { storeId: { in: storeIdsPossiveis }, dapicVendaId: venda.Id, itemIndex, status: { not: "Cancelada" } },
          data: { status: "Cancelada", canceladaEm: new Date() },
        });
        saleUpdates += r.count;
      } else if (item.Tipo === "Devolução") {
        const r = await prisma.return.updateMany({
          where: { storeId: { in: storeIdsPossiveis }, dapicVendaId: venda.Id, itemIndex, status: { not: "Cancelada" } },
          data: { status: "Cancelada", canceladaEm: new Date() },
        });
        returnUpdates += r.count;
      }
    }
  }
  return { saleUpdates, returnUpdates };
}

// Mesma lógica que reconciliarCancelamentosVendas, mas pro canal Site+Atacado (/faturas) — só
// cd-atacado tem acesso. Faturas não têm Return (devolução desse canal vem só de /vendaspdv, ver
// syncVendas), então só atualiza Sale.
export async function reconciliarCancelamentosFaturas(
  client: DapicClient,
  storeId: string | null,
  atacadoStoreId: string | null,
  diasAtras = RECONCILIACAO_DIAS
): Promise<{ saleUpdates: number }> {
  if (!storeId || client.label !== "cd-atacado") return { saleUpdates: 0 };
  const storeIdsPossiveis = atacadoStoreId ? [storeId, atacadoStoreId] : [storeId];
  const hoje = new Date();
  const inicio = new Date(hoje);
  inicio.setDate(inicio.getDate() - diasAtras);
  const faturas = await client.fetchFaturasModificadas(toDateStr(inicio), toDateStr(hoje));

  let saleUpdates = 0;
  for (const fatura of faturas) {
    if (!isStatusCancelada(fatura.Status)) continue;
    const produtos = await client.fetchFaturaProdutos(fatura.Id);
    const itemIndexes = stableItemIndexes(
      produtos,
      (p) => `${p.IdGradeProduto}::${p.Quantidade}::${p.Valores.ValorTotal.toFixed(2)}::${p.Tipo}`
    );
    for (let pos = 0; pos < produtos.length; pos++) {
      const item = produtos[pos];
      if (item.Tipo !== "Venda") continue;
      const itemIndex = itemIndexes[pos];
      const r = await prisma.sale.updateMany({
        where: { storeId: { in: storeIdsPossiveis }, dapicVendaId: fatura.Id, itemIndex, status: { not: "Cancelada" } },
        data: { status: "Cancelada", canceladaEm: new Date() },
      });
      saleUpdates += r.count;
    }
  }
  return { saleUpdates };
}

// Ordem de produção (token "matriz", separado das 4 lojas físicas — não vende nada, só dá acesso
// a esse endpoint). Volume é pequeno (~2300 linhas, 82 ordens desde 2025-08-22, testado em
// 2026-08-10: não existe nada mais antigo que isso), então busca o histórico completo a cada
// sync em vez de janela — mais simples e garante que status de ordens antigas ainda abertas
// (EmProducao/AguardandoInicio) seja atualizado quando finalizarem, sem depender de acertar o
// campo certo de filtro de data da API.
const ORDENS_PRODUCAO_DATA_INICIAL = "2018-01-01";

// Clientes — 1 token basta (cd-atacado enxerga todos). Range amplo pra pegar cadastros novos
// e atualizar dados (ex: troca de telefone) sem precisar de janela deslizante.
async function syncClientes(client: DapicClient) {
  const DATA_INICIAL = "2020-01-01";
  const dataFinal = toDateStr(new Date());
  const clientesRaw = await client.fetchClientes(DATA_INICIAL, dataFinal);
  // A API às vezes repete o mesmo Id na mesma resposta (achado em 2026-08-28, mesmo padrão já
  // visto em /ordensproducao/produtos) — sem dedupe, "ON CONFLICT DO UPDATE" quebra a sync
  // inteira porque a mesma linha apareceria 2x pra INSERT dentro do mesmo lote.
  const clientes = [...new Map(clientesRaw.map((c) => [c.Id, c])).values()];
  const BATCH = 500;
  let count = 0;
  for (let i = 0; i < clientes.length; i += BATCH) {
    const batch = clientes.slice(i, i + BATCH);
    const values = batch.map(
      (c) => Prisma.sql`(${randomUUID()}, ${c.Id}, ${c.NomeRazaoSocial}, ${c.Telefone ?? null}, ${c.Celular ?? null}, ${c.Email ?? null}, ${c.DataAniversario ? new Date(c.DataAniversario) : null}, ${c.CpfCnpj ?? null}, ${c.Funcionario ?? null})`
    );
    await prisma.$executeRaw`
      INSERT INTO "ClienteCadastro" ("id", "dapicId", "nome", "telefone", "celular", "email", "dataNascimento", "cpfCnpj", "vendedorResponsavel")
      VALUES ${Prisma.join(values)}
      ON CONFLICT ("dapicId") DO UPDATE SET
        "nome"                = EXCLUDED."nome",
        "telefone"            = EXCLUDED."telefone",
        "celular"             = EXCLUDED."celular",
        "email"               = EXCLUDED."email",
        "dataNascimento"      = EXCLUDED."dataNascimento",
        "cpfCnpj"             = EXCLUDED."cpfCnpj",
        "vendedorResponsavel" = EXCLUDED."vendedorResponsavel"
    `;
    count += batch.length;
  }
  return count;
}

export async function syncParcelas(client: DapicClient) {
  // Busca só Status=Aberta desde 2024 — cobre inadimplência ativa sem histórico longo.
  const parcelas = await client.fetchParcelas("2024-01-01", toDateStr(new Date()), "Aberta");

  // Achado na auditoria de integridade do motor de sync de 2026-11-25: syncParcelas é o ÚNICO
  // sync que faz delete+insert completo (truncate-and-reload, ver transação abaixo) — diferente
  // de /armazenadores e /armazenadores/produtos (que já tratam resposta vazia como falha, ver
  // syncArmazenadores/syncEstoque acima), /contas/parcelas nunca teve essa proteção. Se a API
  // devolver HTTP 200 com lista vazia por um hiccup transitório (mesma classe de bug já confirmada
  // em /armazenadores/produtos, PR #81), o deleteMany abaixo rodaria e o createMany não inseriria
  // nada — apagando toda a Inadimplência real em silêncio (Parcela não tem SyncSource próprio,
  // não aparece como FAILED em lugar nenhum). Lança aqui ANTES da transação, pra nunca truncar a
  // tabela a partir de uma resposta suspeita — reusa o mesmo caminho de falha que o resto do sync
  // já usa (o `.catch` em doSync loga o erro e mantém o dado antigo intacto).
  if (parcelas.length === 0) {
    throw new Error(
      `DAPIC /contas/parcelas (${client.label}) devolveu 0 parcelas — tratando como falha (nunca apaga a tabela de Inadimplência a partir de uma resposta vazia suspeita)`
    );
  }

  // Achado em 2026-09-14: a Inadimplência ficou zerada meses porque /contas/parcelas às vezes
  // manda data sem hora ("2025-09-22"), e uma linha assim derrubava o createMany do lote inteiro
  // (500 linhas boas descartadas por 1 ruim) — silencioso, porque Parcela nem tem SyncSource
  // próprio pra aparecer como falha na Visão Geral. parseDapicDateTime já trata data sem hora
  // agora, mas mantém esse filtro como cinto de segurança: pula só a linha realmente inválida
  // (data quebrada de outro jeito) em vez de descartar o lote todo de novo no futuro.
  const rowsValidas = parcelas.filter((p) => {
    const emissao = parseDapicDateTime(p.DataEmissao);
    const vencimento = parseDapicDateTime(p.DataVencimento);
    return !isNaN(emissao.getTime()) && !isNaN(vencimento.getTime());
  });
  if (rowsValidas.length < parcelas.length) {
    console.error(`[syncParcelas] ${parcelas.length - rowsValidas.length} parcela(s) com data inválida, ignoradas.`);
  }

  // Achado em 2026-10-30: delete+insert sem transação deixava uma janela real em que a tabela
  // ficava vazia (entre o deleteMany e o fim do createMany em lote) pra qualquer leitura
  // concorrente da aba Inadimplência, e uma falha no meio de um lote (não só data inválida, que
  // já tem o filtro acima — qualquer erro de conexão/timeout numa página) deixava a tabela
  // truncada/parcial sem nenhum traço (Parcela nem tem SyncSource próprio, ver comentário acima).
  // Envolver tudo numa única transação: MVCC do Postgres garante que leituras concorrentes veem
  // o snapshot ANTERIOR completo até o commit — nunca vazio, nunca parcial. timeout maior que o
  // default (5s) porque o volume de parcelas pode passar disso em vários lotes de 500.
  const BATCH = 500;
  let count = 0;
  await prisma.$transaction(
    async (tx) => {
      await tx.parcela.deleteMany({});
      for (let i = 0; i < rowsValidas.length; i += BATCH) {
        const batch = rowsValidas.slice(i, i + BATCH);
        const r = await tx.parcela.createMany({
          data: batch.map((p) => ({
            idParcela: p.IdParcela,
            idConta: p.IdConta,
            status: p.Status,
            dataEmissao: parseDapicDateTime(p.DataEmissao),
            dataVencimento: parseDapicDateTime(p.DataVencimento),
            conta: p.Conta,
            formaPagamento: p.FormaPagamento,
            pessoa: p.Pessoa,
            numeroParcela: p.Parcela,
            valor: p.Valor,
            valorPago: p.ValorPago,
            valorAberto: p.ValorAberto,
            valorMulta: p.ValorMulta,
            valorJuros: p.ValorJuros,
            nossoNumeroBoleto: p.NossoNumeroBoleto ?? null,
            planoConta: p.PlanoConta ?? null,
          })),
          skipDuplicates: true,
        });
        count += r.count;
      }
    },
    { timeout: 30_000 }
  );
  return count;
}

async function syncOrdensProducao(client: DapicClient | undefined) {
  if (!client) return 0;
  const linhas = await client.fetchOrdensProducaoProdutos(ORDENS_PRODUCAO_DATA_INICIAL, toDateStr(new Date()));
  // O DAPIC retorna múltiplas linhas para o mesmo (IdOrdemProducao, IdGradeProduto) com
  // quantidades parciais — precisamos SOMAR antes de upsertarmos (não sobrescrever).
  const aggregated = new Map<string, ProductionOrderRow>();
  for (const l of linhas.filter((l) => l.IdGradeProduto != null)) {
    const key = `${l.IdOrdemProducao}\x00${l.IdGradeProduto}`;
    const existing = aggregated.get(key);
    if (existing) {
      existing.quantidade += l.Quantidade;
      existing.quantidadeOriginal += l.QuantidadeOriginal;
      // Preferir colecao preenchida se uma das linhas tiver
      if (!existing.colecao && l.Colecao) existing.colecao = l.Colecao;
    } else {
      aggregated.set(key, {
        idOrdemProducao: l.IdOrdemProducao,
        cod: String(l.IdGradeProduto),
        ordemProducao: l.OrdemProducao,
        referencia: l.Referencia,
        produto: l.Produto,
        cor: l.Cor ?? null,
        tamanho: l.Tamanho ?? null,
        grupo: l.Grupo ?? "(sem grupo)",
        marca: l.Marca ?? null,
        colecao: l.Colecao ?? null,
        quantidade: l.Quantidade,
        quantidadeOriginal: l.QuantidadeOriginal,
        status: l.Status,
        dataFinalizacaoProducao: l.DataFinalizacaoProducao ? parseDapicDateTime(l.DataFinalizacaoProducao) : null,
        dataEntradaCelula: l.DataEntradaCelula ? parseDapicDateTime(l.DataEntradaCelula) : null,
      });
    }
  }
  return upsertProductionOrders(prisma, [...aggregated.values()]);
}

function formatProduto(pos: number, p: string, estoque: number, vendido: number) {
  return `${pos}. ${p} (estoque ${estoque}, vendeu ${vendido})`;
}

async function buildResumoMessage(desde: Date, ate: Date) {
  const [incentivar, porLoja] = await Promise.all([
    getTopParaIncentivar(30, 10),
    getTopVendidosPorLoja(desde, ate, 3),
  ]);

  const partes: string[] = [];

  if (incentivar.length) {
    partes.push(
      "\n📦 Top 10 pra incentivar (estoque parado, pouca venda nos últimos 30d):\n" +
        incentivar.map((p, i) => formatProduto(i + 1, p.produto, p.estoque, p.vendido)).join("\n")
    );
  }

  if (porLoja.length) {
    partes.push(
      "\n🏆 Mais vendidos por loja (dia de ontem):\n" +
        porLoja
          .map(
            (l) =>
              `${l.storeName}:\n` +
              l.produtos.map((p, i) => `  ${i + 1}. ${p.produto} (${p.quantidade})`).join("\n")
          )
          .join("\n")
    );
  }

  return partes.join("\n");
}

// Rede de segurança contra o incidente de 2026-09-25 (item.Id da DAPIC não é estável — ver
// stableItemIndexes em dapic.ts — causou ~R$800k em vendas duplicadas ao longo de vários
// reprocessamentos antes de ser achado por acidente). Roda 1x/dia (só na sync das 8h, ver
// checkDuplicates em runSyncLocked) e verifica se duplicata real reapareceu: mesma loja+venda+
// produto+quantidade+valor com mais de 1 linha — não deveria mais acontecer com o índice
// determinístico, mas mais vale checar sozinho do que descobrir de novo só quando o número já
// tiver errado na tela. Silencioso quando não acha nada, pra não virar ruído diário.
//
// Achado em 2026-11-27 (produção real: `/api/sync` — único dos 5 crons com checkDuplicates=true —
// estourou os 300s de maxDuration e a Vercel matou a função antes do Telegram de sucesso):
// `groupBy` sem filtro de data varria a tabela Sale/Return INTEIRA desde o começo do histórico,
// toda vez, e só piora conforme o histórico cresce. O objetivo real é pegar uma REGRESSÃO NOVA no
// índice determinístico (stableItemIndexes) — dado antigo já foi checado limpo em dias anteriores,
// não precisa ser re-escaneado pra sempre. Janela de 30 dias cobre qualquer regressão recente com
// folga (a sync roda diariamente, então uma regressão aparece bem dentro desses 30 dias) sem herdar
// o custo do histórico inteiro. Isso NÃO afeta a segurança do dado em si — doSync() já grava todo
// SyncLog/Sale/Return antes de chegar aqui; o que travava era só a checagem/aviso pós-sync.
const JANELA_CHECAGEM_DUPLICATA_DIAS = 30;

export async function checkForDuplicateSales(): Promise<string | null> {
  const desde = new Date(Date.now() - JANELA_CHECAGEM_DUPLICATA_DIAS * 86_400_000);
  const [saleGroups, returnGroups] = await Promise.all([
    prisma.sale.groupBy({
      by: ["storeId", "dapicVendaId", "cod", "quantidade", "valorTotalLiquido"],
      where: { saleDate: { gte: desde } },
      _count: { _all: true },
    }),
    prisma.return.groupBy({
      by: ["storeId", "dapicVendaId", "cod", "quantidade", "valorTotal"],
      where: { returnDate: { gte: desde } },
      _count: { _all: true },
    }),
  ]);

  const saleDupGroups = saleGroups.filter((g) => g._count._all > 1);
  const returnDupGroups = returnGroups.filter((g) => g._count._all > 1);
  if (saleDupGroups.length === 0 && returnDupGroups.length === 0) return null;

  const saleValorExtra = saleDupGroups.reduce((s, g) => s + g.valorTotalLiquido * (g._count._all - 1), 0);
  const returnValorExtra = returnDupGroups.reduce((s, g) => s + g.valorTotal * (g._count._all - 1), 0);

  const linhas: string[] = [];
  if (saleDupGroups.length) linhas.push(`Vendas: ${saleDupGroups.length} grupo(s) duplicado(s), ~R$ ${saleValorExtra.toFixed(0)} inflado`);
  if (returnDupGroups.length) linhas.push(`Devoluções: ${returnDupGroups.length} grupo(s) duplicado(s), ~R$ ${returnValorExtra.toFixed(0)} inflado`);
  return `⚠️ Duplicata de dado achada na checagem diária:\n${linhas.join("\n")}\nInvestigar antes de confiar nos números.`;
}

// Complemento financeiro ao "Top pra incentivar" (que é só unidades) — pedido do Rodrigo em
// 2026-09-28. Roda 1x/semana (segunda-feira, só na sync das 8h) e reaproveita a mesma regra de
// "Produtos que merecem atenção" da Análises de Promoção (valor de estoque alto + sell-through
// abaixo de 50%), pra destacar QUANTO dinheiro está parado, não só quantas unidades.
async function buildAlertaEstoqueParadoSemanal(): Promise<string | null> {
  const rows = await getPromotionRows({});
  const parados = rows
    .filter((r) => r.valorEstoqueCheio > 0 && r.sellThroughRate !== null && r.sellThroughRate < 50)
    .sort((a, b) => b.valorEstoqueCheio - a.valorEstoqueCheio)
    .slice(0, 10);
  if (parados.length === 0) return null;

  const totalParado = parados.reduce((s, r) => s + r.valorEstoqueCheio, 0);
  const linhas = parados.map(
    (r, i) =>
      `${i + 1}. ${r.produto} — R$ ${r.valorEstoqueCheio.toFixed(0)} parado (sell-through ${r.sellThroughRate?.toFixed(0)}%)`
  );
  return (
    `💰 Estoque parado da semana (top 10 por valor, sell-through < 50%):\n${linhas.join("\n")}\n` +
    `Total desses 10: R$ ${totalParado.toFixed(0)} — ver aba Análises de Promoção pra simular desconto.`
  );
}

type EstagioSync = "armazenadores" | "estoque" | "vendas" | "faturas";

type ResultadoLoja = {
  ok: boolean;
  storeLabel: string;
  primaryStoreId: string | null;
  estoque: number;
  vendas: number;
  devolucoes: number;
  brindes: number;
  vendedorCorrigido: VendedorCorrigido[];
  vendasCanceladas: number;
  devolucoesCanceladas: number;
  divergencias: DivergenciaReconciliacao[];
  falha?: { estagio: EstagioSync; mensagem: string };
};

// Achado em 2026-10-30: antes, se 1 loja falhasse depois de outras já terem tido sucesso, o
// Promise.all inteiro rejeitava e NENHUM SyncLog SUCCESS era gravado — mesmo com o dado das
// lojas boas já commitado no Neon (upsert não é revertido). Isolar a falha por loja aqui permite
// reportar sucesso parcial como sucesso parcial, não como falha total mascarando o que funcionou.
async function falhaDeLoja(
  client: DapicClient,
  storeId: string | null,
  estagio: EstagioSync,
  e: unknown,
  parcial: Partial<ResultadoLoja> = {}
): Promise<ResultadoLoja> {
  const mensagem = e instanceof Error ? e.message : String(e);
  console.error(`[syncOneClient] ${client.label} falhou em "${estagio}":`, mensagem);
  return {
    ok: false,
    storeLabel: client.label,
    primaryStoreId: storeId,
    estoque: 0,
    vendas: 0,
    devolucoes: 0,
    brindes: 0,
    vendedorCorrigido: [],
    vendasCanceladas: 0,
    devolucoesCanceladas: 0,
    divergencias: [],
    falha: { estagio, mensagem },
    ...parcial,
  };
}

// Timeout de segurança (120s) pra tarefa OPCIONAL/não-fatal dentro de doSync (syncOrdensProducao,
// syncClientes, syncParcelas) — achado real em produção, 2026-11-27 (migração de conta Vercel,
// Black Friday): syncClientes(cd-atacado) ficou pendurada tempo suficiente pra consumir os 300s
// inteiros de maxDuration sozinha (fetchClientes busca histórico completo desde 2020, disputando
// rate limit do DAPIC com a sync pesada da PRÓPRIA loja cd-atacado, que usa o mesmo token — ver
// comentário de contenção documentado mais abaixo, achado em 2026-08-12). Sem este limite, uma
// tarefa "não crítica" travada derruba a sync inteira: a função é morta pela Vercel ANTES de
// qualquer prisma.syncLog.create() rodar — ou seja, mesmo quando estoque/vendas já foram gravados
// com sucesso pelas lojas, o SyncLog nunca é escrito e o Telegram de sucesso nunca sai. 120s dá
// folga generosa pro caminho feliz (syncOrdensProducao/syncParcelas historicamente levam
// 10-40s mesmo sob contenção) sem arriscar estourar o orçamento de 300s da função inteira.
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label}: excedeu ${ms}ms, abortado pra não travar a sync inteira`)), ms)),
  ]);
}

// Um "attempt" da sync inteira — devolve o resumo em caso de sucesso, ou lança em caso de erro.
// Separado de runSync() pra permitir tentar de novo (retryBudgetMs) sem duplicar a lógica de
// notificação/log, que só acontece uma vez, no fim, em runSync().
async function doSync(options: { apenasLojasFisicas?: boolean } = {}) {
  const { apenasLojasFisicas = false } = options;
  // Instrumentação de tempo (2026-11-26, pós-incidente de 15h+ travado): se isso voltar a ficar
  // lento, dá pra ver onde via `vercel logs`, sem precisar criar rota de diagnóstico de novo.
  const doSyncInicio = Date.now();
  // "Mais vendidos por loja" olha o dia de ontem inteiro (00h-23h59 Brasília) — não mais
  // últimas 24h corridas nem "desde o último sync" (as duas versões anteriores podiam cair
  // majoritariamente numa janela de madrugada sem movimento das lojas físicas e mostrar só o
  // canal online. Rodrigo pediu "dia de ontem" fixo em 2026-08-12 pra sempre ser um dia
  // completo e comparável).
  const hojeBrasiliaStr = todayBrasiliaStr(new Date());
  const ontem = new Date(`${hojeBrasiliaStr}T00:00:00.000-03:00`);
  ontem.setUTCDate(ontem.getUTCDate() - 1);
  const ontemStr = todayBrasiliaStr(ontem);
  const desde = brasiliaDayStart(ontemStr);
  const ate = brasiliaDayEnd(ontemStr);

  // "matriz" não vende nada (só existe pra dar acesso a /ordensproducao/produtos) — incluir ela
  // no loop de estoque/vendas abaixo duplicaria a busca de estoque das outras lojas (o token da
  // matriz enxerga tudo) e arriscaria timeout de novo à toa. Sincronizada à parte, em paralelo.
  const allClients = createDapicClients();
  // Parte 2026-12-14 (pedido do Rodrigo: cron de 30min só pra lojas físicas, cd-atacado continua
  // nos 5 horários fixos — ver auditoria do sync a cada 30min): cd-atacado consome ~720-783s dos
  // 800s de orçamento MESMO rodando só 5x/dia (reconciliação de faturas de 7 dias fixa, sem
  // cache), então repetir esse custo 48x/dia agravaria o 429 já observado. matriz também fica de
  // fora (só serve pra ordensProducao, não faz parte do escopo "lojas físicas").
  const clients = allClients.filter((c) => c.label !== "matriz" && (!apenasLojasFisicas || c.label !== "cd-atacado"));
  const matrizClient = apenasLojasFisicas ? undefined : allClients.find((c) => c.label === "matriz");

  async function syncOneClient(client: DapicClient): Promise<ResultadoLoja> {
    let primaryStoreId: string | null = null;
    try {
      const armazenadores = await syncArmazenadores(client);
      primaryStoreId = armazenadores.primaryStoreId;
      const { storeByDapicId, atacadoStoreId } = armazenadores;

      let estoque: number;
      let priceCatalog: PriceCatalog;
      try {
        [estoque, priceCatalog] = await Promise.all([
          syncEstoque(client, storeByDapicId),
          fetchPriceCatalogCached(prisma, client),
        ]);
      } catch (e) {
        return falhaDeLoja(client, primaryStoreId, "estoque", e);
      }

      // Janela de 1 dia (24h) — cobre com folga o intervalo entre os 2 syncs diários (12h) e
      // reduz o volume processado (menos chamadas de /faturas, que é 1 por fatura pro
      // Site+Atacado). Se um sync falhar, o self-heal-sync.ts (dispara sozinho se o último
      // SyncLog tiver mais de 5h) cobre o risco de perder dado mais velho que essa janela.
      let vendas;
      try {
        vendas = await syncVendas(client, primaryStoreId, atacadoStoreId, 1, priceCatalog);
      } catch (e) {
        return falhaDeLoja(client, primaryStoreId, "vendas", e, { estoque });
      }

      let faturas;
      try {
        faturas = await syncFaturas(client, primaryStoreId, atacadoStoreId, 1, priceCatalog);
      } catch (e) {
        return falhaDeLoja(client, primaryStoreId, "faturas", e, {
          estoque,
          vendas: vendas.vendas,
          devolucoes: vendas.devolucoes,
          brindes: vendas.brindes,
          vendedorCorrigido: vendas.vendedorCorrigido,
        });
      }

      // Não fatal: reconciliação é uma camada extra de correção, não pode derrubar o sync normal
      // (que já processou vendas/faturas novas com sucesso acima) se a API/rede falhar aqui.
      const canceladas = await Promise.all([
        reconciliarCancelamentosVendas(client, primaryStoreId, atacadoStoreId).catch((e) => {
          console.error(`[reconciliarCancelamentosVendas] ${client.label} falhou:`, e?.message ?? e);
          return { saleUpdates: 0, returnUpdates: 0 };
        }),
        reconciliarCancelamentosFaturas(client, primaryStoreId, atacadoStoreId).catch((e) => {
          console.error(`[reconciliarCancelamentosFaturas] ${client.label} falhou:`, e?.message ?? e);
          return { saleUpdates: 0 };
        }),
      ]);
      return {
        ok: true,
        storeLabel: client.label,
        primaryStoreId,
        estoque,
        vendas: vendas.vendas + faturas.vendas,
        devolucoes: vendas.devolucoes,
        brindes: vendas.brindes + faturas.brindes,
        vendedorCorrigido: vendas.vendedorCorrigido,
        vendasCanceladas: canceladas[0].saleUpdates + canceladas[1].saleUpdates,
        devolucoesCanceladas: canceladas[0].returnUpdates,
        divergencias: [...vendas.divergencias, ...faturas.divergencias],
      };
    } catch (e) {
      return falhaDeLoja(client, primaryStoreId, "armazenadores", e);
    }
  }

  // cd-atacado tinha fase própria sequencial (rodava SEMPRE sozinho, depois das outras 3) porque,
  // na época em que todas rodavam em PARALELO, concorrência entre os 4 tokens causava contenção
  // real do lado do DAPIC (medido em 2026-08-12: ~217s em 2 fases vs ~270-280s com os 4 juntos).
  // Essa razão não existe mais — hoje (2026-12-09) tudo roda sequencial, nunca 2 ao mesmo tempo —
  // então cd-atacado foi dobrado pro MESMO pool com prioridade por desatualização (abaixo), em
  // vez de ter uma fase fixa separada que sempre rodava por último.
  const outrasLojas = clients;
  // Ainda usado abaixo só por syncClientes/syncParcelas (dado de cliente/inadimplência, não
  // estoque/vendas) — essas duas continuam exclusivas do token cd-atacado, fora do pool acima.
  const cdAtacadoClient = clients.find((c) => c.label === "cd-atacado");

  // Escalona o 1º request de cada token — só pesa quando o cache de token (DapicTokenCache) está
  // frio pros 5 de una vez (1ª sync depois do deploy, ou depois de ~24h quando todos os tokens
  // expiram meio juntos), mas garante que os até 5 logins nunca disparem no mesmo segundo, sobrando
  // folga de verdade dentro do rate limit de 5/60s do DAPIC mesmo se outra coisa (self-heal, Force
  // Sync manual) acontecer no mesmo instante.
  //
  // Mitigação (2026-12-08, incidente real): DAPIC começou a devolver 429 em endpoints de DADO
  // (ex: /armazenadores/produtos do Leblon), não só login — persistente mesmo depois dos 5
  // retries com backoff já existentes em .fetch() (~62s de espera total). Com 2s de intervalo, as
  // ~5 lojas ficavam todas paginando dado em paralelo quase ao mesmo tempo, somando pressão real
  // sobre o rate limit do DAPIC pro lado de dados (não só login). Subido pra 8s: reduz quantas
  // lojas ficam buscando página ao mesmo tempo, sem estourar o orçamento de 300s da função (pior
  // caso: +18s pra última de 4 lojas começar, bem menor que o tempo que cada loja já leva
  // paginando). Mitigação de melhor esforço — se o rate limit for mesmo saturação do lado do
  // DAPIC (não da nossa concorrência), isso reduz a pressão mas não garante recuperação total.
  const STAGGER_MS = 8_000;

  // Mitigação (2026-12-09, decisão final do incidente): testamos os dois lados e o paralelo
  // (mesmo com stagger de 8s) perde. Revertido pra paralelo às 14:40 UTC, o cron das 15:00
  // rodou e voltou a bater 429 pesado (Retry-After 34-45s) com leblon/barra/rio-sul batendo
  // /armazenadores/produtos quase juntas — contenção real do lado do DAPIC entre tokens
  // diferentes, não só limite por token. Voltado pra sequencial (1 loja por vez, nunca 2 ao
  // mesmo tempo): o risco já conhecido é leblon+rio-sul sozinhas poderem somar perto dos 300s
  // e barra/cd-atacado não rodarem NESSE ciclo — mas cada syncOneClient já grava
  // StockSnapshot/Sale/Return da própria loja assim que termina (syncEstoque/syncVendas/
  // syncFaturas fazem upsert direto, não esperam o doSync inteiro acabar), então mesmo um
  // corte por timeout no meio preserva o progresso real de quem já rodou — losses parciais,
  // nunca zero-de-tudo como o paralelo acabou de demonstrar. As lojas que não couberem neste
  // ciclo pegam no próximo cron (5x/dia) ou no self-heal.
  //
  // Achado real (2026-12-09, mesmo dia): isso não é justo sozinho — a ordem de outrasLojas é
  // sempre a mesma (vem de DAPIC_CREDENTIALS), então leblon+rio-sul SEMPRE corriam primeiro e
  // SEMPRE consumiam o orçamento, e barra ficava faminta em TODO ciclo (confirmado via
  // StockSnapshotDiario.syncedAt: leblon e rio-sul com dado de hoje, barra ainda com dado de
  // 2026-12-08 depois de várias tentativas). Reordenado por "quem está mais desatualizado
  // primeiro" (usa ArmazemConhecido, já conhecido sem chamada nova à API, pra achar os Store
  // dessa loja e o syncedAt mais recente) — assim a posição que ficou de fora numa tentativa
  // ganha prioridade na próxima, em vez de nunca rodar. Hoisted pra FORA do Promise.all (await
  // direto, não dentro da IIFE das lojas) porque syncClientes/syncParcelas (abaixo) precisam
  // saber se cd-atacado foi escolhido pra rodar ANTES de decidirem se disparam.
  // Assimétrico (2026-12-10, depois do upgrade de maxDuration 300s->800s pro plano Pro):
  // aumentar o cap flat de 2 pra um número maior seria arriscado demais pro caso cd-atacado — foi
  // medido NESTE MESMO DIA, já sob o orçamento novo de 800s, que cd-atacado sozinho levou 723s
  // (~90% do orçamento, bem pior que os ~400-450s que a estimativa de "~3x uma loja pequena"
  // sugeria — a contenção de 429 do DAPIC piorou desde a calibração de 2026-12-09, Retry-After
  // chegando a 54-55s). Não sobra margem segura pra somar mais nada depois dele. Já lojas
  // pequenas continuam na mesma faixa histórica (~130-150s cada, medido 2026-12-09) — pra essas,
  // 3 posições (~450s) cabe com folga generosa (~350s) dentro do novo orçamento. Ver loop abaixo:
  // cd-atacado só é incluído quando é a 1ª posição avaliada (mais desatualizada) e, quando entra,
  // roda sozinho (mesmo comportamento de antes) — o cap maior vale só pra tentativas 100% de
  // lojas pequenas.
  const MAX_POSICOES_SEM_CD_ATACADO = 3;
  const MAX_POSICOES_COM_CD_ATACADO = 2;
  const prioridadeOutrasLojas = await Promise.all(
    outrasLojas.map(async (client) => {
      const armazens = await prisma.armazemConhecido.findMany({
        where: { clientLabel: client.label },
        select: { dapicArmazenadorId: true },
      });
      const storeIds = armazens.length
        ? (
            await prisma.store.findMany({
              where: { dapicArmazenadorId: { in: armazens.map((a) => a.dapicArmazenadorId) } },
              select: { id: true },
            })
          ).map((s) => s.id)
        : [];
      const ultimo = storeIds.length
        ? await prisma.stockSnapshotDiario.findFirst({
            where: { storeId: { in: storeIds } },
            orderBy: { syncedAt: "desc" },
            select: { syncedAt: true },
          })
        : null;
      return { client, ultimoSyncedAt: ultimo?.syncedAt ?? new Date(0) };
    })
  );
  // Achado real seguinte (mesmo dia, mesmo ciclo): a ordenação por justiça não é suficiente
  // sozinha — medido em produção que 2 posições pequenas já somam ~280s (barra 138s + leblon
  // 143s), e com 4 posições no total (3 lojas físicas + cd-atacado, todas ~130-150s cada) a
  // SOMA de qualquer 3 ou 4 delas sempre passa de 300s. Isso significa que o SyncLog agregado
  // (que só é gravado DEPOIS de todas as posições tentadas) NUNCA era alcançado — mesmo com
  // dado real fresco gravado por baixo (upsert direto em syncEstoque/syncVendas/syncFaturas), o
  // status "Último sync" do painel ficava preso pra sempre, porque o código que grava SyncLog
  // nunca rodava antes do timeout matar a function. Limitado (hoje MAX_POSICOES_SEM_CD_ATACADO/
  // MAX_POSICOES_COM_CD_ATACADO, ver abaixo — era um único MAX_POSICOES_POR_TENTATIVA=2 até
  // 2026-12-10) — cabe com folga e garante que o SyncLog seja gravado em TODA tentativa, mesmo
  // que só cubra parte das posições. As que sobrarem ganham prioridade máxima na próxima
  // tentativa; os 5 crons diários (não gated por staleness) mais o self-heal cobrem todas em
  // rotação.
  //
  // Achado real seguinte: cd-atacado não é intercambiável com uma loja pequena pro cap acima —
  // é ~3x maior (~14k linhas de estoque vs ~2-3k, medido desde 2026-08-12) e sozinho não
  // terminou dentro dos 300s numa tentativa real (nenhuma posição completou, nem a 1ª). Pondera
  // cd-atacado como "2 posições" — se ele for o mais desatualizado, roda SOZINHO nessa
  // tentativa; só entra posição extra se o espaço (peso) ainda sobrar depois dele.
  const PESO_POSICAO = (client: DapicClient) => (client.label === "cd-atacado" ? 2 : 1);
  const ordenadasPorPrioridade = prioridadeOutrasLojas
    .sort((a, b) => a.ultimoSyncedAt.getTime() - b.ultimoSyncedAt.getTime())
    .map((p) => p.client);
  const outrasLojasOrdenadas: DapicClient[] = [];
  let pesoAcumulado = 0;
  let cdAtacadoIncluido = false;
  for (const client of ordenadasPorPrioridade) {
    const peso = PESO_POSICAO(client);
    const ehCdAtacado = client.label === "cd-atacado";
    // cd-atacado já na lista OU é a posição avaliada agora: usa o cap conservador (ele nunca
    // soma com mais nada). Só lojas pequenas entre si usam o cap maior.
    const maxEfetivo = cdAtacadoIncluido || ehCdAtacado ? MAX_POSICOES_COM_CD_ATACADO : MAX_POSICOES_SEM_CD_ATACADO;
    if (pesoAcumulado + peso > maxEfetivo) break;
    outrasLojasOrdenadas.push(client);
    pesoAcumulado += peso;
    if (ehCdAtacado) cdAtacadoIncluido = true;
  }
  // cd-atacado sozinho já não termina dentro do orçamento (achado acima) — syncClientes e
  // syncParcelas usam o MESMO token (cliente/inadimplência do site+atacado) e rodavam em
  // paralelo via stagger, competindo pelo mesmo rate limit do DAPIC bem na hora em que
  // cd-atacado mais precisa dele. Pulados nesta tentativa quando cd-atacado está rodando — não
  // são fatais (self-heal/próximo cron cobre), e tiram pressão de cima do token que já está no
  // limite.
  const cdAtacadoRodandoAgora = outrasLojasOrdenadas.some((c) => c.label === "cd-atacado");

  const [results, ordensProducaoResult, totalClientes] = await Promise.all([
    (async () => {
      const outrosResultados: ResultadoLoja[] = [];
      for (const client of outrasLojasOrdenadas) {
        // Orçamento de tempo esgotado (ver setDapicDeadline em dapic.ts, setado por
        // runSyncLocked): não vale a pena começar mais uma loja se já não sobra tempo seguro
        // antes do kill de runtime da Vercel — melhor parar aqui, com o que já rodou gravado
        // (upsert direto, não é revertido) e SyncLog/alerta normais rodando em seguida, do que
        // arriscar o processo inteiro morrer sem escrever nada. A(s) loja(s) que sobrarem pegam
        // prioridade máxima no próximo cron/self-heal, igual já acontece com as que nem entram
        // em outrasLojasOrdenadas por causa do cap de posições.
        const deadline = getDapicDeadline();
        if (deadline !== null && Date.now() > deadline) {
          console.warn(`[doSync] orçamento de tempo esgotado antes de ${client.label} — pulando o resto desta posição`);
          break;
        }
        const t0 = Date.now();
        const r = await syncOneClient(client);
        console.log(`[doSync] loja ${client.label} levou ${Date.now() - t0}ms`);
        outrosResultados.push(r);
      }
      return outrosResultados;
    })(),
    // Não fatal: se o token da matriz ainda não estiver configurado (ex: só em dev, não em
    // produção), syncOrdensProducao devolve 0 sem quebrar o resto da sync. Achado na auditoria de
    // falsos sucessos de 2026-11-12/13: o `.catch` antigo devolvia só `0`, indistinguível de
    // "zero ordens de produção de verdade neste período" — e o SyncLog(source="PRODUCTION") mais
    // abaixo gravava "SUCCESS" incondicionalmente, sem nenhuma checagem de falha (diferente de
    // STOCK/SALES/RETURNS/GIFTS, que checam falhasEstoque/falhasVendas antes de decidir o status).
    // Agora devolve {ok, count} pra distinguir "matriz não configurada ou 0 ordens de verdade"
    // (ok:true, legítimo — zero produção num período é plausível) de "a chamada à API falhou"
    // (ok:false), e o SyncLog usa isso pra não mentir "SUCCESS" quando foi erro.
    sleep(outrasLojas.length * STAGGER_MS)
      .then(() => {
        const t0 = Date.now();
        return withTimeout(syncOrdensProducao(matrizClient), 120_000, "syncOrdensProducao").then((count) => {
          console.log(`[doSync] syncOrdensProducao levou ${Date.now() - t0}ms`);
          return count;
        });
      })
      .then((count) => ({ ok: true as const, count }))
      .catch((e) => {
        console.error("[syncOrdensProducao] falhou:", e?.message ?? e);
        return { ok: false as const, count: 0, mensagem: e instanceof Error ? e.message : String(e) };
      }),
    // Clientes — 1 token basta, não é fatal se falhar. Achado na auditoria de 2026-11-25: este
    // `.catch` não logava nada (diferente do par syncParcelas/syncOrdensProducao, logo abaixo/
    // acima) — uma falha real de ClienteCadastro (rede, token expirado) desaparecia por completo,
    // sem nenhum rastro nem no console. Mesmo nível de visibilidade dos outros dois agora.
    sleep((outrasLojas.length + 1) * STAGGER_MS)
      .then(() => {
        if (!cdAtacadoClient || cdAtacadoRodandoAgora) return Promise.resolve(0);
        const t0 = Date.now();
        return withTimeout(syncClientes(cdAtacadoClient), 120_000, "syncClientes").then((n) => {
          console.log(`[doSync] syncClientes levou ${Date.now() - t0}ms`);
          return n;
        });
      })
      .catch((e) => { console.error("[syncClientes] falhou:", e?.message ?? e); return 0; }),
    // Parcelas em aberto (inadimplência) — não é fatal se falhar. Mesmo client que syncClientes
    // (cd-atacado), então não soma outro slot no escalonamento — o dedup de login concorrente
    // (loginPromise em DapicClient) já evita 2 logins pro mesmo token aqui.
    sleep((outrasLojas.length + 1) * STAGGER_MS)
      .then(() => {
        if (!cdAtacadoClient || cdAtacadoRodandoAgora) return Promise.resolve(0);
        const t0 = Date.now();
        return withTimeout(syncParcelas(cdAtacadoClient), 120_000, "syncParcelas").then((n) => {
          console.log(`[doSync] syncParcelas levou ${Date.now() - t0}ms`);
          return n;
        });
      })
      .catch((e) => { console.error("[syncParcelas] falhou:", e?.message ?? e); return 0; }),
  ]);
  console.log(`[doSync] Promise.all (lojas+producao+clientes+parcelas) levou ${Date.now() - doSyncInicio}ms no total`);

  const totalEstoque = results.reduce((a, r) => a + r.estoque, 0);
  const totalVendas = results.reduce((a, r) => a + r.vendas, 0);
  const totalDevolucoes = results.reduce((a, r) => a + r.devolucoes, 0);
  const totalBrindes = results.reduce((a, r) => a + r.brindes, 0);
  const totalVendasCanceladas = results.reduce((a, r) => a + r.vendasCanceladas, 0);
  const totalDevolucoesCanceladas = results.reduce((a, r) => a + r.devolucoesCanceladas, 0);
  const vendedorCorrigido = results.flatMap((r) => r.vendedorCorrigido);

  // Falha isolada por loja (ver falhaDeLoja) — reportada por fonte, sem mascarar o que as outras
  // lojas sincronizaram com sucesso (que já está commitado no Neon, upsert não é revertido).
  const falhas = results.filter((r) => !r.ok) as (ResultadoLoja & { falha: NonNullable<ResultadoLoja["falha"]> })[];
  const falhasEstoque = falhas.filter((f) => f.falha.estagio === "estoque");
  const falhasVendas = falhas.filter((f) => ["vendas", "faturas", "armazenadores"].includes(f.falha.estagio));
  const mensagemFalhas = (lista: typeof falhas) =>
    lista.map((f) => `${f.storeLabel} (${f.falha.estagio}): ${f.falha.mensagem}`).join(" | ");

  // Reconciliação origem(DAPIC)×destino(Neon) — ver reconciliarLotePersistido. Agrega as
  // divergências de todas as lojas desta rodada e alerta direto (não espera o fim de
  // runSyncLocked) — isso é auditoria independente do sucesso/falha do resto da sync.
  const divergencias = results.flatMap((r) => r.divergencias);
  if (divergencias.length > 0) {
    const linhas = divergencias
      .map((d) => `• ${d.tabela}: ${d.faltando} faltando, ${d.divergente} divergente(s) de ${d.total} esperado(s) — ex: ${d.exemplos.join("; ")}`)
      .join("\n");
    await sendTelegramMessage(
      `🚨 Reconciliação origem×destino achou divergência real neste sync:\n${linhas}\nInvestigar — dado persistido não bate com o que o sync computou.`,
      { adminOnly: true }
    ).catch(() => {});
  }

  // Mantém a "dona" (ClienteVendedorAtribuicao) de cada cliente sempre alinhada com quem vendeu
  // de verdade por último pra ele em cada loja — ver sincronizarAtribuicoesComVendaReal. Não
  // fatal: é uma correção contínua por cima da sync normal, não pode derrubar o sync se falhar.
  try {
    const t0 = Date.now();
    const todasAsLojas = await prisma.store.findMany({ where: { sellsProducts: true } });
    await Promise.all(todasAsLojas.map((s) => sincronizarAtribuicoesComVendaReal(s.id)));
    console.log(`[doSync] sincronizarAtribuicoesComVendaReal (${todasAsLojas.length} loja(s)) levou ${Date.now() - t0}ms`);
  } catch (e) {
    console.error("[sincronizarAtribuicoesComVendaReal] falhou:", (e as Error)?.message ?? e);
  }

  // storeId só faz sentido quando a falha foi de uma única loja — com mais de uma, o registro
  // fica sem loja específica (não dava pra escolher uma só) mas a mensagem lista todas.
  const storeIdUnico = (lista: typeof falhas) => (lista.length === 1 ? lista[0].primaryStoreId : null);

  await prisma.syncLog.create({
    data: {
      source: "STOCK",
      status: falhasEstoque.length ? "FAILED" : "SUCCESS",
      storeId: storeIdUnico(falhasEstoque),
      recordsSynced: totalEstoque,
      message: falhasEstoque.length ? `Falha parcial: ${mensagemFalhas(falhasEstoque)}` : null,
      finishedAt: new Date(),
    },
  });
  await prisma.syncLog.create({
    data: {
      source: "SALES",
      status: falhasVendas.length ? "FAILED" : "SUCCESS",
      storeId: storeIdUnico(falhasVendas),
      recordsSynced: totalVendas,
      message: falhasVendas.length ? `Falha parcial: ${mensagemFalhas(falhasVendas)}` : null,
      finishedAt: new Date(),
    },
  });
  await prisma.syncLog.create({
    data: {
      source: "RETURNS",
      status: falhasVendas.length ? "FAILED" : "SUCCESS",
      storeId: storeIdUnico(falhasVendas),
      recordsSynced: totalDevolucoes,
      message: falhasVendas.length ? `Falha parcial: ${mensagemFalhas(falhasVendas)}` : null,
      finishedAt: new Date(),
    },
  });
  await prisma.syncLog.create({
    data: {
      source: "PRODUCTION",
      status: ordensProducaoResult.ok ? "SUCCESS" : "FAILED",
      recordsSynced: ordensProducaoResult.count,
      message: ordensProducaoResult.ok ? null : `Falha: ${ordensProducaoResult.mensagem}`,
      finishedAt: new Date(),
    },
  });
  await prisma.syncLog.create({
    data: {
      source: "GIFTS",
      status: falhasVendas.length ? "FAILED" : "SUCCESS",
      storeId: storeIdUnico(falhasVendas),
      recordsSynced: totalBrindes,
      message: falhasVendas.length ? `Falha parcial: ${mensagemFalhas(falhasVendas)}` : null,
      finishedAt: new Date(),
    },
  });

  console.log(`[doSync] total levou ${Date.now() - doSyncInicio}ms`);

  return {
    lojas: clients.length,
    estoque: totalEstoque,
    vendas: totalVendas,
    devolucoes: totalDevolucoes,
    ordensProducao: ordensProducaoResult.count,
    brindes: totalBrindes,
    vendasCanceladas: totalVendasCanceladas,
    devolucoesCanceladas: totalDevolucoesCanceladas,
    vendedorCorrigido,
    falhasParciais: falhas.map((f) => `${f.storeLabel} (${f.falha.estagio}): ${f.falha.mensagem}`),
    desde,
    ate,
  };
}

// silent: não manda "✅ atualizado" no sucesso (usado nas syncs extra de 00h/12h — pedido do
// Rodrigo em 2026-08-24, essas são só rede de segurança, não precisa avisar todo mundo). Erro
// sempre avisa, mas só pro admin (TELEGRAM_ADMIN_CHAT_ID) — só o Rodrigo recebe erro, sucesso
// continua indo pra lista inteira (TELEGRAM_CHAT_ID).
// retryBudgetMs: se a 1ª tentativa falhar, tenta de novo até esse tempo total passar (uma sync
// completa já leva ~130-280s sozinha — maxDuration é 300s — então normalmente cabe só mais 1-2
// tentativas, não um número fixo; por isso o retry é por orçamento de tempo, não por contagem).
export const SYNC_LOCK_ID = "sync";
// Era 6min até 2026-12-14 — menor que o runtime real de cd-atacado sozinho (720-783s medido,
// ~12-13min), então uma execução de cd-atacado genuinamente em andamento (não travada, só lenta)
// podia ser tratada como "processo morto" e liberar uma 2ª tentativa concorrente sobre o mesmo
// dado (achado na auditoria pré cron de 30min). Subido pra cobrir o pior caso real com folga.
const SYNC_LOCK_STALE_MIN = 15;
export const RECOVERY_LOCK_ID = "recovery";
const RECOVERY_LOCK_STALE_MIN = 20;
export const CANCELAMENTOS_LOCK_ID = "cancelamentos";
const CANCELAMENTOS_LOCK_STALE_MIN = 3;

// Achado em 2026-10-30: antes, cada um desses 3 locks só protegia contra OUTRA execução DELE
// MESMO ("sync" x "sync", "recovery" x "recovery", "cancelamentos" x "cancelamentos") — "sync" e
// "recovery" podiam rodar ao mesmo tempo sobre a MESMA loja/item sem bloqueio mútuo nenhum. Se
// os dois calculassem um storeId diferente pro mesmo item (ex: catálogo de preço mudou entre as
// duas leituras concorrentes, ver resolveStoreIdsEstaveis), o resultado seria a mesma venda
// duplicada sob dois storeId — o mesmo mecanismo do incidente de R$20k já ocorrido, só que via
// gap de lock em vez de defasagem temporal. Agora os 3 se bloqueiam mutuamente.
const TODOS_OS_LOCKS: { id: string; staleMin: number }[] = [
  { id: SYNC_LOCK_ID, staleMin: SYNC_LOCK_STALE_MIN },
  { id: RECOVERY_LOCK_ID, staleMin: RECOVERY_LOCK_STALE_MIN },
  { id: CANCELAMENTOS_LOCK_ID, staleMin: CANCELAMENTOS_LOCK_STALE_MIN },
];

// Evita 2 sincronizações (de qualquer um dos 3 tipos) rodando ao mesmo tempo sobre o mesmo dado —
// virou risco real depois do agendador externo de 10 em 10 min (2026-09-11), já que uma sync
// completa pode levar até ~4min e meio num dia lento do DAPIC. "Travado" = já tem lock com
// finishedAt nulo E startedAt recente (dentro do staleMin daquele lock); depois disso considera
// stale (processo deve ter morrido sem atualizar finishedAt) e libera sozinho, pra nunca ficar
// preso pra sempre. A checagem+aquisição roda dentro de uma transação com pg_advisory_xact_lock
// (escopo da transação, liberado sozinho no commit/rollback — seguro mesmo com connection pooling
// do Neon) só pra serializar a decisão "posso adquirir?" entre chamadas concorrentes; a transação
// dura só os poucos ms dessa checagem, nunca o sync inteiro.
export async function acquireSyncLock(lockId: string = SYNC_LOCK_ID, staleMin: number = SYNC_LOCK_STALE_MIN): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tvb-sync-lock-coordination'))`;
    const now = new Date();
    const rows = await tx.syncLock.findMany({ where: { id: { in: TODOS_OS_LOCKS.map((l) => l.id) } } });

    for (const outroLock of TODOS_OS_LOCKS) {
      const staleMinDesseLock = outroLock.id === lockId ? staleMin : outroLock.staleMin;
      const row = rows.find((r) => r.id === outroLock.id);
      const staleCutoff = new Date(now.getTime() - staleMinDesseLock * 60_000);
      if (row && row.finishedAt === null && row.startedAt > staleCutoff) {
        return false; // qualquer um dos 3 travado (inclusive o próprio) bloqueia a aquisição
      }
    }

    await tx.syncLock.upsert({
      where: { id: lockId },
      create: { id: lockId, startedAt: now, finishedAt: null },
      update: { startedAt: now, finishedAt: null },
    });
    return true;
  });
}

export async function releaseSyncLock(lockId: string = SYNC_LOCK_ID) {
  await prisma.syncLock.update({ where: { id: lockId }, data: { finishedAt: new Date() } }).catch(() => {});
}

// Recuperação retroativa (2026-10-27): achado real que o botão "Forçar sincronização" nunca
// executava de verdade (fetch de rede pra si mesmo morrendo em silêncio — ver forceSyncAction,
// admin/actions.ts) — gap real de vendas sem chegar no banco entre ~22/10 e 27/10. Em vez de criar
// um mecanismo novo de importação, reaproveita syncVendas/syncFaturas (mesma lógica/idempotência
// da sync normal — upsert por (storeId, dapicVendaId, itemIndex), nunca duplica, preserva
// devolução/cancelamento/vendedor corrigido como já é) só com uma janela (`dias`) maior que o 1
// dia do cron normal. Lock próprio ("recovery", não "sync") pra não brigar com um cron normal
// rodando ao mesmo tempo nem travar os crons enquanto a recuperação roda.
//
// `dias` default=10 é deliberadamente pequeno (margem segura sobre o gap confirmado de ~5-6
// dias, não meses) — syncFaturas processa 1 fatura por vez sem concorrência (fetchFaturaProdutos
// + fetchFaturaDetalhe sequenciais), então uma janela grande arrisca passar dos 300s de
// maxDuration da Vercel. Pode ser chamada de novo com outro valor se precisar cobrir mais tempo —
// idempotente, não duplica mesmo rodando várias vezes sobre a mesma janela.
// Repara o dado já gravado errado pelo bug do armazenador "Conserto" (ver NAO_VENDE em
// armazenadores.ts) — antes do fix, syncArmazenadores() atribuía esse armazém como primaryStoreId
// do token cd-atacado, então toda venda/devolução real do Site desde ~22/10 foi gravada com o
// storeId do "Conserto" em vez do CD. Move cada linha pro storeId correto (CD); se já existir uma
// linha lá com a mesma chave (storeId, dapicVendaId, itemIndex) — sync antiga, de antes do bug —
// a linha do Conserto é um duplicado puro e é descartada (não é perda de dado real, é a MESMA
// venda que já está correta). Roda ANTES do resync normal pra não competir com os dados que o
// resync está prestes a gravar no storeId certo.
async function corrigirStoreIdConserto(): Promise<{ movidas: number; duplicadasDescartadas: number }> {
  const consertoStore = await prisma.store.findFirst({ where: { code: { contains: "Conserto", mode: "insensitive" } } });
  const cdStore = await prisma.store.findFirst({ where: { code: "CD" } });
  if (!consertoStore || !cdStore) return { movidas: 0, duplicadasDescartadas: 0 };

  let movidas = 0;
  let duplicadasDescartadas = 0;
  const consertoStoreId = consertoStore.id;
  const cdStoreId = cdStore.id;

  async function moverLinhas<T extends { id: string }>(
    findMany: (args: { where: { storeId: string }; select: { id: true } }) => Promise<T[]>,
    update: (args: { where: { id: string }; data: { storeId: string } }) => Promise<unknown>,
    del: (args: { where: { id: string } }) => Promise<unknown>
  ) {
    const linhas = await findMany({ where: { storeId: consertoStoreId }, select: { id: true } });
    for (const linha of linhas) {
      try {
        await update({ where: { id: linha.id }, data: { storeId: cdStoreId } });
        movidas++;
      } catch {
        // Conflito de unique (storeId, dapicVendaId, itemIndex) — já existe a linha certa no CD
        // (de antes do bug, ou de uma recuperação anterior). A do Conserto é duplicado puro.
        await del({ where: { id: linha.id } }).catch(() => {});
        duplicadasDescartadas++;
      }
    }
  }

  await moverLinhas(
    (args) => prisma.sale.findMany(args),
    (args) => prisma.sale.update(args),
    (args) => prisma.sale.delete(args)
  );
  await moverLinhas(
    (args) => prisma.return.findMany(args),
    (args) => prisma.return.update(args),
    (args) => prisma.return.delete(args)
  );
  await moverLinhas(
    (args) => prisma.gift.findMany(args),
    (args) => prisma.gift.update(args),
    (args) => prisma.gift.delete(args)
  );

  return { movidas, duplicadasDescartadas };
}

export async function recuperarVendasRecentes(dias: number = 10) {
  if (!(await acquireSyncLock(RECOVERY_LOCK_ID, RECOVERY_LOCK_STALE_MIN))) {
    return { ok: false as const, message: "Já existe uma recuperação em andamento." };
  }

  const inicio = new Date();
  inicio.setDate(inicio.getDate() - dias);
  const janela = { gte: inicio, lte: new Date() };

  async function contarPorLoja() {
    const stores = await prisma.store.findMany({ where: { sellsProducts: true } });
    return Promise.all(
      stores.map(async (s) => {
        const [totalNaJanela, ultima] = await Promise.all([
          prisma.sale.count({ where: { storeId: s.id, saleDate: janela } }),
          prisma.sale.findFirst({ where: { storeId: s.id }, orderBy: { saleDate: "desc" }, select: { saleDate: true } }),
        ]);
        return { loja: s.name, totalNaJanela, ultimaVendaProcessada: ultima?.saleDate ?? null };
      })
    );
  }

  try {
    const correcaoConserto = await corrigirStoreIdConserto();
    const antes = await contarPorLoja();

    const allClients = createDapicClients();
    const clients = allClients.filter((c) => c.label !== "matriz");
    const cdAtacadoClient = clients.find((c) => c.label === "cd-atacado");
    const outrasLojas = clients.filter((c) => c.label !== "cd-atacado");

    const resultadosPorLoja: Record<string, unknown> = {};
    for (const client of [...outrasLojas, ...(cdAtacadoClient ? [cdAtacadoClient] : [])]) {
      const { primaryStoreId, atacadoStoreId } = await syncArmazenadores(client);
      const priceCatalog = await fetchPriceCatalogCached(prisma, client);
      const vendasPdv = await syncVendas(client, primaryStoreId, atacadoStoreId, dias, priceCatalog);
      const faturas =
        client.label === "cd-atacado"
          ? await syncFaturas(client, primaryStoreId, atacadoStoreId, dias, priceCatalog)
          : { vendas: 0, brindes: 0 };
      const diagnostico =
        client.label === "cd-atacado"
          ? {
              primaryStoreId,
              atacadoStoreId,
              porStoreIdNaJanela: await Promise.all(
                [primaryStoreId, atacadoStoreId].filter((id): id is string => !!id).map(async (id) => ({
                  storeId: id,
                  totalNaJanela: await prisma.sale.count({ where: { storeId: id, saleDate: janela } }),
                  maxSaleDate: (await prisma.sale.findFirst({ where: { storeId: id }, orderBy: { saleDate: "desc" }, select: { saleDate: true } }))?.saleDate ?? null,
                }))
              ),
            }
          : undefined;
      resultadosPorLoja[client.label] = {
        vendasPdv: vendasPdv.vendas,
        devolucoes: vendasPdv.devolucoes,
        faturas: faturas.vendas,
        diagnostico,
      };
    }

    const depois = await contarPorLoja();

    const resumo = depois
      .map((d) => {
        const a = antes.find((x) => x.loja === d.loja);
        return `• ${d.loja}: ${a?.totalNaJanela ?? 0} → ${d.totalNaJanela} na janela (última venda: ${d.ultimaVendaProcessada?.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) ?? "nunca"})`;
      })
      .join("\n");
    await sendTelegramMessage(`🔧 Recuperação de vendas (${dias} dias) concluída:\n${resumo}`, { adminOnly: true });

    return { ok: true as const, dias, correcaoConserto, antes, depois, resultadosPorLoja };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await sendTelegramMessage(`⚠️ Recuperação de vendas falhou: ${message}`, { adminOnly: true });
    return { ok: false as const, message };
  } finally {
    await releaseSyncLock(RECOVERY_LOCK_ID);
  }
}

// Etapa 1 do plano de atualização rápida (2026-10-06): cancelamento hoje só chega ao Radar no
// próximo /api/sync-frequent (~10 min, pior caso) porque a reconciliação vive dentro do
// doSync() completo. Esta função chama SOMENTE reconciliarCancelamentosVendas/Faturas pra cada
// cliente DAPIC — nunca syncEstoque/syncVendas/syncFaturas/produção/brindes — pra poder rodar
// bem mais frequente (2-5 min) sem herdar o custo/duração do sync completo. Mesma lógica de
// identificação, status="Cancelada", canceladaEm, idempotência (updateMany com status != já
// idempotente) e janela de segurança (RECONCILIACAO_DIAS) das funções já existentes — nenhuma
// regra nova, só uma orquestração mais magra em volta delas (mesmo par syncArmazenadores +
// reconciliarCancelamentosVendas/Faturas que syncOneClient já chama dentro do doSync()).
// (CANCELAMENTOS_LOCK_ID/STALE_MIN já declarados acima, perto de TODOS_OS_LOCKS.)

export async function runCancelamentosRapidos() {
  if (!(await acquireSyncLock(CANCELAMENTOS_LOCK_ID, CANCELAMENTOS_LOCK_STALE_MIN))) {
    return NextResponse.json({ ok: true, skipped: true, reason: "outra reconciliação de cancelamento já em andamento" });
  }
  try {
    const allClients = createDapicClients();
    const clients = allClients.filter((c) => c.label !== "matriz"); // matriz não vende nada, nunca tem cancelamento

    let saleUpdates = 0;
    let returnUpdates = 0;
    const falhas: string[] = [];

    for (const client of clients) {
      try {
        const { primaryStoreId, atacadoStoreId } = await syncArmazenadores(client);
        const [vendas, faturas] = await Promise.all([
          reconciliarCancelamentosVendas(client, primaryStoreId, atacadoStoreId).catch((e) => {
            console.error(`[runCancelamentosRapidos] reconciliarCancelamentosVendas ${client.label} falhou:`, e?.message ?? e);
            falhas.push(`${client.label} (vendas): ${e?.message ?? e}`);
            return { saleUpdates: 0, returnUpdates: 0 };
          }),
          reconciliarCancelamentosFaturas(client, primaryStoreId, atacadoStoreId).catch((e) => {
            console.error(`[runCancelamentosRapidos] reconciliarCancelamentosFaturas ${client.label} falhou:`, e?.message ?? e);
            falhas.push(`${client.label} (faturas): ${e?.message ?? e}`);
            return { saleUpdates: 0 };
          }),
        ]);
        saleUpdates += vendas.saleUpdates + faturas.saleUpdates;
        returnUpdates += vendas.returnUpdates;
      } catch (e) {
        // syncArmazenadores falhou pra esse cliente — não fatal pros outros clientes.
        console.error(`[runCancelamentosRapidos] syncArmazenadores ${client.label} falhou:`, (e as Error)?.message ?? e);
        falhas.push(`${client.label} (armazenadores): ${(e as Error)?.message ?? e}`);
      }
    }

    // Silencioso em sucesso (igual sync-frequent, pra não gerar aviso no Telegram a cada poucos
    // minutos) — só avisa o admin se algo falhou de verdade.
    if (falhas.length > 0) {
      await sendTelegramMessage(`⚠️ Reconciliação rápida de cancelamento com falhas parciais:\n${falhas.join("\n")}`, { adminOnly: true });
    }

    return NextResponse.json({ ok: true, saleUpdates, returnUpdates, falhas });
  } finally {
    await releaseSyncLock(CANCELAMENTOS_LOCK_ID);
  }
}

// Etapa 2 do plano de atualização rápida (2026-10-06): "Atualizado: HH:mm" no cabeçalho global —
// usado pelo layout.tsx (render inicial) E por /api/sync-status (polling do client), pra não
// duplicar a mesma consulta em dois lugares. Combina as DUAS fontes de atualização real que já
// existem, sem criar nenhuma nova:
// - SyncLog com status "SUCCESS" (gravado só ao FIM do doSync() completo, depois de todo passo
//   ter terminado sem lançar — ver final de doSync() acima) = última sync completa que realmente
//   terminou certo, não só "tentou".
// - SyncLock id="cancelamentos" (finishedAt já é setado em todo fim de runCancelamentosRapidos,
//   sucesso ou com falhas parciais — mesmo nível de confiança que o lock "sync" já tinha antes
//   desta tarefa) = última execução da reconciliação rápida.
// Pega o mais recente dos dois. 2 queries pequenas (1 por chave primária, 1 findFirst numa
// tabela que só cresce ~5 linhas por sync completo) — nada pesado.
// Alerta proativo (2026-11-25, pós-incidente de 24/11: ~39h sem NENHUMA sincronização, os 5
// horários fixos da Vercel não dispararam naquele dia e ninguém ficou sabendo até alguém abrir o
// dashboard dois dias depois — o self-heal corrigiu sozinho, mas em silêncio). O indicador visual
// "Atrasado" no cabeçalho (calcularStatusVisualDapic) exige um humano abrir o painel pra notar;
// este alerta fecha esse ponto cego mandando aviso no Telegram assim que QUALQUER mecanismo
// conseguir rodar de novo (self-heal, cron fixo, cron externo, manual) — não depende de ninguém
// estar olhando a tela.
//
// GAP_ALERTA_CRITICO_HORAS = 10h: bem acima do maior gap NORMAL observado hoje entre os 5
// horários fixos quando o cron externo de 10min está fora do ar (~7,9h, ver auditoria de
// 2026-11-25) — nunca dispara em operação normal (mesmo degradada), só numa falha de verdade tipo
// a de 24/11. Se o cron de 10min externo for restaurado, os gaps normais caem pra ~10-20min e
// esse limiar de 10h continua seguro (nunca mais seria atingido por acaso).
//
// Dispara UMA vez por episódio sem precisar de tabela/estado novo pra dedup: o gap só fica grande
// na PRIMEIRA sincronização depois da falha (a comparação é sempre contra a última SUCCESS
// registrada) — a sincronização seguinte já tem gap pequeno de novo, não repete o alerta.
const GAP_ALERTA_CRITICO_HORAS = 10;

// Incidente real (2026-12-16 a 2026-12-22, 6 dias): o alerta disparou certinho (confirmado pelo
// Rodrigo que recebeu as mensagens), mas o texto genérico ("está há Xh sem sincronização, vale
// checar os logs") lia igual na 1ª hora e no 6º dia — fácil de confundir com uma falha
// passageira de sempre e ir adiando. A partir de GAP_ALERTA_GRAVE_HORAS o texto muda de tom
// (deixa claro que não é transitório, que os retries automáticos não estão se recuperando
// sozinhos) — não resolve a causa raiz de novo (isso é o rate limit da DAPIC/cron, já tratado
// noutro commit), só torna impossível confundir "alerta de rotina" com "isso não vai se
// resolver sozinho, precisa de alguém agir".
const GAP_ALERTA_GRAVE_HORAS = 24;

// Formata o gap em horas ou dias (>=48h vira "X.X dias" — mais legível que "144.0h" numa
// mensagem que já está pedindo atenção urgente).
function formatarGap(gapHoras: number): string {
  return gapHoras >= 48 ? `${(gapHoras / 24).toFixed(1)} dias` : `${gapHoras.toFixed(1)}h`;
}

// Dedup de alerta (2026-11-26, pós-incidente real de 15h+ travado): reaproveita a tabela
// SyncLock (id é string livre, já usada pra "sync"/"recovery"/"cancelamentos") só pra marcar
// "já alertei sobre isso recentemente" — sem precisar de migration nova. Sem isso,
// alertarSeRecuperandoDeGapCritico é chamada a cada reaquisição de lock (início de
// runSyncLocked) — durante um episódio travado, o self-heal readquire o lock a cada ~6-7min
// (SYNC_LOCK_STALE_MIN) e a condição de gap continua verdadeira em TODAS as tentativas, o que
// manda um alerta Telegram novo a cada ~6-7min enquanto alguém tiver o dashboard aberto (só não
// viramos spam no incidente real porque, por sorte, ninguém abriu o dashboard boa parte da
// noite). Isso é um bug pré-existente, não introduzido agora.
async function jaAlertouRecentemente(chave: string, janelaMin: number, agora: Date): Promise<boolean> {
  const row = await prisma.syncLock.findUnique({ where: { id: chave } });
  if (!row) return false;
  return agora.getTime() - row.startedAt.getTime() < janelaMin * 60_000;
}

async function marcarAlertaEnviado(chave: string, agora: Date): Promise<void> {
  await prisma.syncLock.upsert({
    where: { id: chave },
    create: { id: chave, startedAt: agora },
    update: { startedAt: agora },
  });
}

export async function alertarSeRecuperandoDeGapCritico(agora: Date): Promise<void> {
  const ultimoSucesso = await prisma.syncLog.findFirst({
    where: { source: "STOCK", status: "SUCCESS" },
    orderBy: { startedAt: "desc" },
    select: { startedAt: true },
  });
  if (!ultimoSucesso) return; // nunca houve sync bem-sucedida ainda — nada pra comparar
  const gapHoras = (agora.getTime() - ultimoSucesso.startedAt.getTime()) / 3_600_000;
  if (gapHoras <= GAP_ALERTA_CRITICO_HORAS) return;
  const grave = gapHoras > GAP_ALERTA_GRAVE_HORAS;
  // Severo repete a cada 6h (não 1h): no incidente de 6 dias, 1 Telegram por hora por vários dias
  // seguidos é ruído que convida a ignorar/silenciar a conversa — menos mensagens, cada uma mais
  // grave e espaçada, tem mais chance de ser notada de verdade (inclusive em período de férias).
  const janelaDedupMin = grave ? 360 : 60;
  if (await jaAlertouRecentemente("alerta-gap-critico", janelaDedupMin, agora)) return;
  const desdeStr = ultimoSucesso.startedAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
  const gapStr = formatarGap(gapHoras);
  const texto = grave
    ? `🚨🚨 CRÍTICO — Dashboard TVB está há ${gapStr} SEM NENHUMA sincronização bem-sucedida (última: ${desdeStr}). Isso já passou do ponto de "pode ser transitório": os retries automáticos não estão se recuperando sozinhos. Precisa de alguém olhar os logs da Vercel/DAPIC manualmente. Este aviso vai se repetir a cada ~6h enquanto continuar assim.`
    : `🚨 O Dashboard TVB está há ${gapStr} sem nenhuma sincronização bem-sucedida (última: ${desdeStr}). Se isso persistir, pode ser o sync travando — vale checar os logs da Vercel.`;
  await sendTelegramMessage(texto, { adminOnly: true }).catch(() => {});
  await marcarAlertaEnviado("alerta-gap-critico", agora).catch(() => {});
}

// Falha explícita (SyncLog.status="FAILED") hoje só aparecia no badge "falhasConsecutivas" da UI
// — ninguém sabia a menos que abrisse o dashboard. Isso fecha esse ponto cego mandando alerta
// direto, com o mesmo dedup por 60min (1 alerta por fonte com falha, não 1 por tentativa).
export async function alertarSeHouveFalhaRecente(agora: Date): Promise<void> {
  const falhasRecentes = await prisma.syncLog.findMany({
    where: { status: "FAILED", finishedAt: { gt: new Date(agora.getTime() - 60 * 60_000) } },
    orderBy: { finishedAt: "desc" },
  });
  const porFonte = new Map<string, (typeof falhasRecentes)[number]>();
  for (const log of falhasRecentes) {
    if (!porFonte.has(log.source)) porFonte.set(log.source, log);
  }
  for (const [source, log] of porFonte) {
    if (await jaAlertouRecentemente(`alerta-failed-${source}`, 60, agora)) continue;
    await sendTelegramMessage(
      `⚠️ Sincronização de "${source}" falhou: ${log.message ?? "sem detalhe"}`,
      { adminOnly: true }
    ).catch(() => {});
    await marcarAlertaEnviado(`alerta-failed-${source}`, agora).catch(() => {});
  }
}

export async function getLastSyncAt(): Promise<{ at: string | null; source: "full" | "cancelamentos" | null }> {
  const [lastFullSync, cancelamentosLock] = await Promise.all([
    prisma.syncLog.findFirst({ where: { status: "SUCCESS" }, orderBy: { finishedAt: "desc" }, select: { finishedAt: true } }),
    prisma.syncLock.findUnique({ where: { id: CANCELAMENTOS_LOCK_ID }, select: { finishedAt: true } }),
  ]);
  const candidatos: { at: Date; source: "full" | "cancelamentos" }[] = [];
  if (lastFullSync?.finishedAt) candidatos.push({ at: lastFullSync.finishedAt, source: "full" });
  if (cancelamentosLock?.finishedAt) candidatos.push({ at: cancelamentosLock.finishedAt, source: "cancelamentos" });
  if (candidatos.length === 0) return { at: null, source: null };
  candidatos.sort((a, b) => b.at.getTime() - a.at.getTime());
  return { at: candidatos[0].at.toISOString(), source: candidatos[0].source };
}

const DAPIC_SOURCES = ["SALES", "STOCK", "RETURNS", "PRODUCTION", "GIFTS"] as const;
// Fechado na missão Black Friday (2026-11, continuação): até aqui Meta Ads/GA4 não tinham
// SyncSource próprio (enum estendido em prisma/schema.prisma, migration
// 20261105120000_add_meta_ads_ga4_sync_source) — essa lacuna já estava documentada no relatório
// anterior (achado #3). analytics-site/page.tsx agora grava 1 SyncLog por fonte a cada
// carregamento real da aba (depois de getInsightsPorConjunto/getInsightsPorAnuncio resolverem, e
// depois das 10 chamadas de GA4 resolverem) — nunca no fetch de fotos/status de criativo (esse
// continua sem rastreio, é só cache visual). Esta função não escreve em meta-ads.ts/
// google-analytics.ts (owned por outro agente) — só lê o SyncLog que a página grava.
const EXTERNAL_SOURCES = ["META_ADS", "GA4"] as const;

// Resgate da feature "status detalhado no header" (worktree órfão agent-af55e6056fe53e292,
// auditoria 2026-11-14 — nunca chegou a PR, base >60 commits atrás). Até aqui "status" por fonte
// (acima) era só o resultado binário da ÚLTIMA TENTATIVA (SUCCESS/FAILED) e não existia nenhuma
// noção de "atrasado" — uma fonte com a última tentativa SUCCESS às 03:00 de 3 dias atrás (ex:
// cron externo caiu de verdade) aparecia exatamente igual a uma atualizada há 2min. Esta
// classificação resume tudo isso num único status visual pro painel/indicador:
// - "executando": há um SyncLock ativo (não travado — ver emAndamento) cobrindo essa fonte agora.
// - "erro": a ÚLTIMA TENTATIVA (sucesso ou falha) terminou em FAILED.
// - "atrasado": a ÚLTIMA ATUALIZAÇÃO REAL (último SyncLog com status SUCCESS, não a última
//   tentativa) está mais velha que o limiar daquela fonte (ver DAPIC_ATRASADO_MIN abaixo).
// - "sem_dados": nunca houve um SyncLog SUCCESS pra essa fonte.
// - "atualizado": nenhum dos casos acima — última tentativa foi sucesso e está dentro do limiar.
// Prioridade executando > erro > atrasado > atualizado > sem_dados (checada nessa ordem).
export type StatusVisual = "atualizado" | "executando" | "atrasado" | "erro" | "sem_dados";

export type StatusFonteDapic = {
  source: (typeof DAPIC_SOURCES)[number];
  status: "SUCCESS" | "FAILED" | null; // null = essa fonte nunca teve um SyncLog com finishedAt
  finishedAt: string | null; // finishedAt da ÚLTIMA TENTATIVA (sucesso ou falha)
  recordsSynced: number | null; // da ÚLTIMA TENTATIVA
  message: string | null; // da ÚLTIMA TENTATIVA (populado quando FAILED)
  // "Quando o dado realmente mudou", nunca "quando tentamos" — usado tanto pra calcular
  // "atrasado" quanto pra exibir a idade real na UI (ver resgate acima).
  ultimaAtualizacaoReal: string | null;
  // Duração da última execução concluída (sucesso ou falha), em ms — finishedAt - startedAt da
  // mesma linha usada em `status`/`finishedAt` acima. null se a fonte nunca terminou uma execução.
  duracaoMs: number | null;
  // Quantas tentativas FAILED em sequência, contando a partir da mais recente, até achar a
  // última SUCCESS (ou o início do histórico) — pedido explícito (auditoria 2026-11-25, Fase 5):
  // "erro" sozinho não distingue 1 falha isolada (comum, DAPIC instável) de uma sequência real de
  // falhas (sintoma mais sério). 0 quando a última tentativa já foi SUCCESS.
  falhasConsecutivas: number;
  statusVisual: StatusVisual;
};

// Mesmo formato de StatusFonteDapic (status/finishedAt/recordsSynced/message vêm do SyncLog
// gravado por analytics-site/page.tsx) + `ultimaAtualizacaoCache`, que só existe pro Meta Ads
// (updatedAt do PriceCatalogCache de foto/status de criativo, TTL 12h — frescor de CACHE de
// exibição, ortogonal ao sucesso/erro da busca de insight que o SyncLog agora rastreia). GA4 não
// tem cache de dado equivalente, sempre null.
//
// statusVisual aqui NUNCA é "executando" nem "atrasado" — ver calcularStatusVisualExterna abaixo
// pra justificativa (não existe cadência/cron fixa pra essas duas fontes, aplicar um limiar de
// tempo seria inventar um número sem base real). Tipado como StatusVisual (não um subconjunto) só
// pra UI poder tratar as 7 fontes de forma uniforme sem precisar de 2 tipos de status visual.
export type StatusFonteExterna = {
  source: (typeof EXTERNAL_SOURCES)[number];
  status: "SUCCESS" | "FAILED" | null;
  finishedAt: string | null;
  recordsSynced: number | null;
  message: string | null;
  ultimaAtualizacaoCache: string | null;
  ultimaAtualizacaoReal: string | null;
  // Duração quase sempre ~0ms pra estas 2 fontes: analytics-site/page.tsx (fora do escopo desta
  // tarefa) grava o SyncLog sem passar `startedAt` explícito — o default do schema
  // (`@default(now())`) acaba quase igual ao `finishedAt` da mesma escrita. Limitação conhecida,
  // documentada em vez de corrigida (exigiria tocar analytics-site/page.tsx).
  duracaoMs: number | null;
  // Mesmo cálculo de StatusFonteDapic.falhasConsecutivas acima — útil aqui mesmo sem conceito de
  // "atrasado" (ver justificativa de calcularStatusVisualExterna abaixo): distingue 1 tentativa
  // isolada que falhou de uma sequência real de falhas na busca do Meta Ads/GA4.
  falhasConsecutivas: number;
  statusVisual: StatusVisual;
};

export type SyncStatusDetalhado = {
  dapic: StatusFonteDapic[];
  locks: { sync: boolean; cancelamentos: boolean };
  metaAds: StatusFonteExterna;
  ga4: StatusFonteExterna;
};

async function buscarStatusFonte(source: (typeof DAPIC_SOURCES)[number] | (typeof EXTERNAL_SOURCES)[number]) {
  const [ultimo, ultimaSucesso] = await Promise.all([
    prisma.syncLog.findFirst({
      where: { source, finishedAt: { not: null } },
      orderBy: { finishedAt: "desc" },
      select: { status: true, startedAt: true, finishedAt: true, recordsSynced: true, message: true },
    }),
    // Separado da query acima de propósito: "última atualização real" é sempre o último SUCCESS,
    // mesmo que uma tentativa mais recente (e portanto vencedora na query acima) tenha falhado —
    // ver comentário de StatusFonteDapic.ultimaAtualizacaoReal.
    prisma.syncLog.findFirst({
      where: { source, status: "SUCCESS", finishedAt: { not: null } },
      orderBy: { finishedAt: "desc" },
      select: { finishedAt: true },
    }),
  ]);
  const duracaoMs =
    ultimo?.finishedAt && ultimo?.startedAt ? ultimo.finishedAt.getTime() - ultimo.startedAt.getTime() : null;
  // Conta FAILED mais recentes que a última SUCCESS (ou todos, se nunca houve SUCCESS) — é
  // exatamente a sequência de falhas em aberto agora, sem precisar buscar/iterar lista em JS.
  const falhasConsecutivas = await prisma.syncLog.count({
    where: {
      source,
      status: "FAILED",
      finishedAt: ultimaSucesso?.finishedAt ? { gt: ultimaSucesso.finishedAt } : { not: null },
    },
  });
  return {
    status: ultimo?.status ?? null,
    finishedAt: ultimo?.finishedAt ? ultimo.finishedAt.toISOString() : null,
    recordsSynced: ultimo?.recordsSynced ?? null,
    message: ultimo?.message ?? null,
    duracaoMs,
    falhasConsecutivas,
    ultimaAtualizacaoReal: ultimaSucesso?.finishedAt ? ultimaSucesso.finishedAt.toISOString() : null,
  };
}

// Critério de "atrasado" pras 5 fontes DAPIC (documentar o número, não inventar). As 5
// (SALES/STOCK/RETURNS/PRODUCTION/GIFTS) são gravadas JUNTAS em toda execução de doSync() — então
// compartilham a mesma cadência esperada: o agendador externo de 10 em 10min (cron-job.org, ver
// api/sync-frequent/route.ts) OU um dos 5 horários fixos da Vercel (vercel.json). Intervalo
// esperado = 10min (o caminho comum, de longe mais frequente que os horários fixos). "Atrasado" =
// última SUCCESS mais velha que 2x esse intervalo (20min): 1x tolera jitter normal (uma sync
// completa leva algum tempo, perto do fim de um ciclo de 10min) e 1 falha pontual isolada sem
// alarme falso; 2x só dispara quando pelo menos UM ciclo inteiro foi perdido de verdade (ex:
// cron-job.org fora do ar, token DAPIC expirado).
const DAPIC_INTERVALO_ESPERADO_MIN = 10;
const DAPIC_ATRASADO_MULTIPLICADOR = 2;
const DAPIC_ATRASADO_MIN = DAPIC_INTERVALO_ESPERADO_MIN * DAPIC_ATRASADO_MULTIPLICADOR; // 20min

function calcularStatusVisualDapic(args: {
  ultimoStatus: "SUCCESS" | "FAILED" | null;
  ultimaAtualizacaoReal: Date | null;
  executando: boolean;
  agora: Date;
}): StatusVisual {
  if (args.executando) return "executando";
  if (args.ultimoStatus === "FAILED") return "erro";
  if (!args.ultimaAtualizacaoReal) return "sem_dados";
  const idadeMs = args.agora.getTime() - args.ultimaAtualizacaoReal.getTime();
  if (idadeMs > DAPIC_ATRASADO_MIN * 60_000) return "atrasado";
  return "atualizado";
}

// Meta Ads/GA4 não entram no cálculo de "atrasado" acima: o SyncLog delas só é gravado quando um
// humano abre a aba Analytics (ver analytics-site/page.tsx), não por um cron com cadência
// conhecida — não existe "intervalo esperado" real pra comparar contra. Inventar um limiar aqui
// (ex: "atrasado se > 24h") seria exatamente o tipo de número sem justificativa que esta
// classificação pretende evitar: a aba pode legitimamente ficar dias sem ser aberta num período
// de baixo movimento, sem que isso signifique nada quebrado. Por isso o status visual destas 2
// fontes só distingue erro/sem_dados/atualizado — nunca "atrasado" nem "executando" (não há lock
// dedicado).
function calcularStatusVisualExterna(ultimoStatus: "SUCCESS" | "FAILED" | null): StatusVisual {
  if (ultimoStatus === "FAILED") return "erro";
  if (ultimoStatus === null) return "sem_dados";
  return "atualizado";
}

// Etapa 3 do plano de atualização rápida (missão Black Friday, 2026-11): "Atualizado: HH:mm" no
// cabeçalho (getLastSyncAt, acima) só diz UM horário agregado — não distingue "estoque sincronizou
// mas vendas falharam" nem expõe Meta Ads/GA4. Esta função é a base pra uma visão por fonte (DAPIC
// vendas/estoque/devoluções/produção/brindes + Meta Ads/GA4, agora com SyncLog de verdade),
// reaproveitando só o que já existe (SyncLog, SyncLock) — nenhuma tabela nova.
export async function getSyncStatusDetalhado(): Promise<SyncStatusDetalhado> {
  const agora = new Date();
  const dapicBase = await Promise.all(
    DAPIC_SOURCES.map(async (source) => ({ source, ...(await buscarStatusFonte(source)) }))
  );

  const [syncLock, cancelamentosLock, metaAdsStatus, ga4Status, metaAdsCache] = await Promise.all([
    prisma.syncLock.findUnique({ where: { id: SYNC_LOCK_ID }, select: { startedAt: true, finishedAt: true } }),
    prisma.syncLock.findUnique({ where: { id: CANCELAMENTOS_LOCK_ID }, select: { startedAt: true, finishedAt: true } }),
    buscarStatusFonte("META_ADS"),
    buscarStatusFonte("GA4"),
    // Label de cache lido aqui é literal (não importado de meta-ads.ts de propósito — esse arquivo
    // é owned por outro agente nesta missão, não deve ser editado/tocado por esta tarefa). Se o
    // nome do label mudar lá, esse read-only aqui só volta a ficar sempre null — não quebra nada.
    prisma.priceCatalogCache.findFirst({
      where: { clientLabel: { in: ["meta-ads-adsets-raw", "meta-ads-anuncios-raw", "meta-ads-fotos", "meta-ads-fotos-criativo"] } },
      orderBy: { updatedAt: "desc" },
      select: { updatedAt: true },
    }),
  ]);
  const emAndamento = (lock: { startedAt: Date; finishedAt: Date | null } | null, staleMin: number) =>
    !!lock && lock.finishedAt === null && lock.startedAt.getTime() > Date.now() - staleMin * 60_000;

  // O lock "sync" (SYNC_LOCK_ID) cobre doSync() inteiro — as 5 fontes DAPIC são gravadas juntas
  // dentro dele, então "executando" é o mesmo valor pras 5. Reconciliação de cancelamento (lock
  // "cancelamentos") não grava SyncLog por fonte (só atualiza status em Sale/Return direto), então
  // não entra nesse cálculo de "executando".
  const sincronizando = emAndamento(syncLock, SYNC_LOCK_STALE_MIN);

  const dapic: StatusFonteDapic[] = dapicBase.map((d) => ({
    ...d,
    statusVisual: calcularStatusVisualDapic({
      ultimoStatus: d.status,
      ultimaAtualizacaoReal: d.ultimaAtualizacaoReal ? new Date(d.ultimaAtualizacaoReal) : null,
      executando: sincronizando,
      agora,
    }),
  }));

  return {
    dapic,
    locks: {
      sync: sincronizando,
      cancelamentos: emAndamento(cancelamentosLock, CANCELAMENTOS_LOCK_STALE_MIN),
    },
    metaAds: {
      source: "META_ADS",
      ...metaAdsStatus,
      ultimaAtualizacaoCache: metaAdsCache?.updatedAt ? metaAdsCache.updatedAt.toISOString() : null,
      statusVisual: calcularStatusVisualExterna(metaAdsStatus.status),
    },
    ga4: {
      source: "GA4",
      ...ga4Status,
      ultimaAtualizacaoCache: null,
      statusVisual: calcularStatusVisualExterna(ga4Status.status),
    },
  };
}

export async function runSync(options: { silent?: boolean; retryBudgetMs?: number; checkDuplicates?: boolean; apenasLojasFisicas?: boolean } = {}) {
  const { silent = false, retryBudgetMs = 0, checkDuplicates = false, apenasLojasFisicas = false } = options;

  if (!(await acquireSyncLock())) {
    return NextResponse.json({ ok: true, skipped: true, reason: "outra sincronização já em andamento" });
  }

  try {
    return await runSyncLocked(silent, retryBudgetMs, checkDuplicates, apenasLojasFisicas);
  } finally {
    await releaseSyncLock();
  }
}

async function runSyncLocked(silent: boolean, retryBudgetMs: number, checkDuplicates: boolean, apenasLojasFisicas = false) {
  const start = Date.now();
  let lastMessage = "";
  let attempt = 0;

  // Checagem de gap crítico/falha recente ANTES de rodar a sync (ver alertarSeRecuperandoDeGapCritico
  // / alertarSeHouveFalhaRecente) — usa o "agora" de quando este mecanismo conseguiu rodar, não o
  // fim da sync (poderia demorar minutos e distorcer o gap medido). Melhor-esforço: nunca pode
  // impedir a sync real de rodar.
  const agoraAlerta = new Date();
  await alertarSeRecuperandoDeGapCritico(agoraAlerta).catch(() => {});
  await alertarSeHouveFalhaRecente(agoraAlerta).catch(() => {});

  do {
    attempt++;
    try {
      // setDapicDeadline (2026-12-22, pós-incidente de 6 dias travado): dá ao conector DAPIC um
      // prazo-alvo pra desistir de retries de 429/rede ANTES de maxDuration=800s matar a função
      // sem rodar nenhum finally (lock nunca liberado, SyncLog nunca gravado — ver dapic.ts).
      // 650s deixa ~150s de folga pro resto de doSync (sincronizarAtribuicoesComVendaReal +
      // gravação do SyncLog), que não é coberto pelo prazo. Limpo no finally pra não vazar um
      // prazo já vencido pra uma invocação futura reaproveitando a mesma instância (warm start).
      setDapicDeadline(Date.now() + 650_000);
      let result;
      try {
        result = await doSync({ apenasLojasFisicas });
      } finally {
        setDapicDeadline(null);
      }
      const agora = new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
      if (!silent) {
        const tResumo = Date.now();
        const resumo = await buildResumoMessage(result.desde, result.ate).catch(() => "");
        console.log(`[doSync] buildResumoMessage levou ${Date.now() - tResumo}ms`);
        await sendTelegramMessage(`✅ Dashboard TVB atualizado (${agora})\n${resumo}`);
      }
      // Auditoria de vendedor corrigido — pedido do Rodrigo em 2026-09-01: "o ideal é sempre fazer
      // uma auditoria nos dados". Manda MESMO em sync silenciosa (meio-dia/meia-noite), só pro
      // admin — não é o resumo de rotina, é um alerta de dado que mudou (a loja corrigiu o
      // vendedor de uma venda já sincronizada) e merece atenção mesmo fora do horário de sync
      // "com aviso".
      if (result.vendedorCorrigido.length > 0) {
        const linhas = result.vendedorCorrigido
          .map((c) => {
            const data = c.saleDate.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
            return `• ${c.clienteNome ?? "—"} — ${c.produto} (${data}): ${c.vendedorAntigo ?? "—"} → ${c.vendedorNovo ?? "—"}`;
          })
          .join("\n");
        await sendTelegramMessage(
          `🔄 Vendedor corrigido em ${result.vendedorCorrigido.length} venda(s) já sincronizada(s):\n${linhas}`,
          { adminOnly: true }
        );
      }

      // Falha isolada por loja (ver falhaDeLoja/syncOneClient) — a sync como um todo é reportada
      // como sucesso (as outras lojas sincronizaram certo), mas o admin precisa saber que alguma
      // loja específica não atualizou nesta rodada.
      if (result.falhasParciais.length > 0) {
        await sendTelegramMessage(
          `⚠️ Sync concluída com falha parcial em ${result.falhasParciais.length} loja(s):\n${result.falhasParciais.map((f) => `• ${f}`).join("\n")}`,
          { adminOnly: true }
        ).catch(() => {}); // alerta é melhor-esforço — não pode fazer o attempt inteiro ser tratado como falho
      }

      // Checagens periódicas (só na sync das 8h — ver checkDuplicates em /api/sync/route.ts —
      // pra não rodar 3x/dia à toa nem espalhar a lógica de "que dia é hoje" por vários lugares).
      if (checkDuplicates) {
        const tDup = Date.now();
        const alertaDuplicata = await checkForDuplicateSales().catch(() => null);
        console.log(`[doSync] checkForDuplicateSales levou ${Date.now() - tDup}ms`);
        if (alertaDuplicata) await sendTelegramMessage(alertaDuplicata, { adminOnly: true });

        const diaSemanaBrasilia = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "long" }).format(new Date());
        if (diaSemanaBrasilia === "Monday") { // segunda-feira
          const alertaEstoqueParado = await buildAlertaEstoqueParadoSemanal().catch(() => null);
          if (alertaEstoqueParado) await sendTelegramMessage(alertaEstoqueParado, { adminOnly: true });
        }
      }

      return NextResponse.json({ ok: true, ...result, attempt });
    } catch (error) {
      lastMessage = error instanceof Error ? error.message : String(error);
      console.error(`[sync] tentativa ${attempt} falhou:`, lastMessage);
      await prisma.syncLog.create({
        data: { source: "STOCK", status: "FAILED", message: lastMessage, finishedAt: new Date() },
      }).catch(() => {});

      const remaining = retryBudgetMs - (Date.now() - start);
      if (remaining <= 5_000) break; // não sobra tempo útil pra outra tentativa completa

      // Se o erro veio com "DataLiberacao" (rate limit do login do DAPIC), espera até lá em vez
      // de um fixo de 15s — achado em 2026-08-31: 15s é bem menor que o cooldown real do DAPIC
      // (até 60s), então a 1ª falha de rate limit virava uma cadeia de falhas repetidas em vez de
      // se recuperar sozinha (ver mesmo comentário em connectors/dapic.ts). Se o tempo que falta
      // no orçamento nem cobre a espera exigida, desiste agora — tentar de novo cedo demais só
      // repete a mesma falha e queima o resto do orçamento à toa.
      const dapicWaitMs = waitMsFromDapicError(lastMessage);
      if (dapicWaitMs !== null && dapicWaitMs > remaining - 2_000) break;
      await new Promise((r) => setTimeout(r, Math.min(dapicWaitMs ?? 15_000, remaining)));
    }
  } while (Date.now() - start < retryBudgetMs);

  await sendTelegramMessage(
    `⚠️ Falha ao atualizar o Dashboard TVB (${attempt}x tentativas): ${lastMessage}`,
    { adminOnly: true }
  );
  return NextResponse.json({ ok: false, error: lastMessage, attempts: attempt }, { status: 502 });
}

// Vercel Cron chama via GET com "Authorization: Bearer <CRON_SECRET>" automático.
export async function handleSyncGet(request: NextRequest, options?: { silent?: boolean; retryBudgetMs?: number; checkDuplicates?: boolean; apenasLojasFisicas?: boolean }) {
  const auth = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return runSync(options);
}

// Disparo manual (ex: pra testar), com o segredo num header próprio.
export async function handleSyncPost(request: NextRequest, options?: { silent?: boolean; retryBudgetMs?: number; checkDuplicates?: boolean; apenasLojasFisicas?: boolean }) {
  const secret = request.headers.get("x-cron-secret");
  if (!process.env.CRON_SECRET || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return runSync(options);
}

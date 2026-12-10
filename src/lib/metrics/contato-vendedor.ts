import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { todayBrasiliaStr, brasiliaDayStart, brasiliaDayEnd } from "@/lib/filters";
import {
  netByReturns,
  returnWhere,
  saleWhere,
  stockWhere,
  cacheAsync,
  getB2BClienteNomes,
  canalWhere,
  dimensionKey,
  getLastEstoqueSyncTime,
  latestStockSnapshots,
  sortTamanhos,
  groupStoresForFilter,
  resolveLojaNome,
  getStores,
  getAllStores,
  getRawStores,
  getDistinctColecoes,
  getDistinctTamanhos,
  getDistinctGrupos,
  getTamanhosPorGrupo,
  getMarcas,
  getTabelasPreco,
  getLastSyncs,
  Dimension,
  DashboardFilters,
  Canal,
  StoreFilterOption,
  HEAVY_QUERY_CACHE_MS,
} from "./core";
import {
  getKpiSummary,
  getMonthlySnapshotKpi,
  getSalesByDay,
  getSalesByDayPerStore,
  getSalesByDayPerColecao,
  getSalesByDimension,
  getSalesByStore,
  getSalesByGrupoProduto,
  getSalesByGrupoProdutoTamanho,
  getReturnsByGrupoProdutoTamanho,
  getSalesByTamanhoProduto,
  getSalesByProdutoTamanho,
  getReturnsByGrupoProduto,
  getReturnsByTamanhoProduto,
  getReturnsByProdutoTamanho,
  getGiftsByDimension,
  getGiftsByGrupoProduto,
  getReturnsByDimension,
  getReturnsByDay,
  getVendedorRanking,
  getMonthlySalesByStore,
  getDailySalesByProduto,
  getMonthlyReturnsTotal,
  getGiftsByCliente,
  getGiftsByDayByStore,
  getTopParaIncentivar,
  getSiteVarejoCidades,
  getReceitaHistoricaExterna,
  getDistribuicaoPedidos,
  getTopVendidosPorLoja,
  getVendasHojeComComparacao,
  getMaisVendidosSemana,
  getTicketPorFaixaMensal,
  getTamanhoMixMensal,
  DailyProdutoPoint,
  DistribuicaoPedidosItem,
} from "./vendas";
import {
  getTotalStock,
  getStockVsSalesCombinado,
  getStockVsSales,
  searchStockVsSales,
  searchStockVsSalesComTamanhos,
  getReplenishment,
  getReplenishmentPorVendas,
  getStockAging,
  getEstoqueAtual,
  getEstoqueAtualPorGrupoProduto,
  getEstoquePorArmazenador,
  getSugestoesRetiradaEstoque,
  getGradeTamanhoBusca,
  getMapaDeComprasDetalhado,
  setCoberturaMeta,
  getCrescimentoEsperado,
  setCrescimentoEsperado,
  getMinimumRules,
  getStockCoverage,
  StockVsSalesCombinadoRow,
  SugestaoRetirada,
  MesMapaCompras,
  MapaComprasProduto,
  MapaComprasGrupo,
} from "./estoque";
import {
  getSellthroughByColecao,
  getSellthroughColecaoDetalhe,
  getColecoes,
  getColecaoCurvaVida,
  CurvaVidaColecao,
} from "./sellthrough";
import {
  getPrimeiraVendaData,
  getNovosERecorrentesClientes,
  getTopClientes,
  getClienteTopMeses,
  getClientesCrmOverview,
  getClienteSegmentacao,
  getProdutosLiquidosPorClientes,
  getTamanhoEstoqueParaClientes,
  getClientesPrecoBehavior,
  getClientesPorDimensao,
  getCrossSellPorDimensao,
  getProdutosPortaDeEntrada,
  getClienteFicha,
  getAniversariantesDoMes,
  getClienteRetencaoPorMes,
  getClienteRetencaoVarejo,
  getUnidadesDevolvidasPorPedido,
  ClientesCrmOverview,
  ClienteSegmento,
  ClienteSegmentado,
  ClientePrecoBehavior,
  CrossSellResumo,
  CrossSellItem,
  CrossSellResult,
  ProdutoEntradaItem,
  ProdutosEntradaResult,
  ClienteFicha,
} from "./clientes";
import {
  getAtacadoVendas,
  getAtacadoCidades,
  getAtacadoClientes,
  getAtacadoClienteNomes,
  getAtacadoClienteEvolucao,
  AtacadoClienteEvolucaoMes,
  AtacadoClienteEvolucaoProduto,
  AtacadoClienteEvolucao,
} from "./atacado";


export type SugestaoContato = {
  cliente: string;
  telefone: string | null;
  motivo: string;
  detalhe: string;
  produtoFavorito: string | null;
  loja: string | null;
  // Tamanho que o cliente mais compra do produtoFavorito, só preenchido quando ainda tem
  // disponível na loja principal dele agora — ver getTamanhoEstoqueParaClientes.
  tamanhoDisponivel: string | null;
  // Dono persistente do cliente (ver ClienteVendedorAtribuicao) — só preenchido quando dá pra
  // saber a loja exata (filtro de 1 loja só). vendedorOriginal só vem preenchido quando o
  // cliente foi redistribuído (o vendedor que tinha antes ficou inativo) — vira o selo
  // "Ex-cliente de X" na tela.
  vendedorAtual: string | null;
  vendedorOriginal: string | null;
};

// Vendedores ATIVOS de uma loja — pro dropdown de seleção em Sugestão de Contato (só quem ainda
// trabalha lá) e pra validar no backend que o vendedor escolhido pertence àquela loja E está
// ativo. Vendedor é entidade de verdade agora (ver model Vendedor, 2026-09-21) — antes disso
// só existia getVendedores(), que lê direto de Sale.vendedor sem noção de ativo/inativo.
export async function getVendedoresAtivos(storeId: string): Promise<string[]> {
  const rows = await prisma.vendedor.findMany({ where: { storeId, ativo: true }, orderBy: { nome: "asc" } });
  return rows.map((v) => v.nome);
}

// Garante que todo cliente da lista já tenha uma linha em ClienteVendedorAtribuicao pro cliente
// que surgiu DEPOIS do backfill único (scripts/backfill-vendedor-atribuicao.ts, 2026-09-21).
//
// Correção em 2026-10-09 (caso real: cliente comprou atendido pelo Matheus, mas a Sugestão de
// Contato/Follow-up mandava a mensagem em nome do Caio) — essa função ia direto pro round-robin
// pra QUALQUER cliente novo, ignorando que já existia o mesmo sinal de dono que o backfill original
// usa (ClienteCadastro.vendedorResponsavel, senão o vendedor da venda mais recente do cliente
// naquela loja). Resultado: todo cliente cuja 1ª venda aconteceu depois do backfill único recaía em
// round-robin puro, sem nenhuma relação com quem realmente atendeu/vendeu — confirmado em produção
// (achado em 2026-10-09: dezenas de clientes atendidos pelo Matheus apareciam com carteira em outro
// vendedor, só porque a atribuição foi criada por sorteio de rodízio na hora que alguém abriu a
// tela, não na hora da venda). Agora segue a MESMA prioridade documentada no backfill — nenhuma
// regra nova, só aplicada de forma contínua em vez de só uma vez. Só cria pra quem ainda não tem;
// nunca sobrescreve atribuição existente (histórico/carteira já atribuída continua intocado).
async function garantirAtribuicoes(storeId: string, clientesNomes: string[]): Promise<void> {
  const nomeOriginalPorNorm = new Map<string, string>();
  for (const n of clientesNomes) nomeOriginalPorNorm.set(n.trim().toUpperCase(), n);
  const norms = [...nomeOriginalPorNorm.keys()];
  if (norms.length === 0) return;
  const existentes = await prisma.clienteVendedorAtribuicao.findMany({
    where: { storeId, clienteNorm: { in: norms } },
    select: { clienteNorm: true },
  });
  const jaTem = new Set(existentes.map((e) => e.clienteNorm));
  const faltando = norms.filter((n) => !jaTem.has(n));
  if (faltando.length === 0) return;

  const vendedoresAtivos = await prisma.vendedor.findMany({ where: { storeId, ativo: true }, orderBy: { nome: "asc" } });
  if (vendedoresAtivos.length === 0) return; // loja sem nenhum vendedor ativo — não dá pra atribuir
  const vendedorIdPorNome = new Map(vendedoresAtivos.map((v) => [v.nome.trim().toUpperCase(), v.id]));

  const nomesOriginaisFaltando = faltando.map((n) => nomeOriginalPorNorm.get(n)!);
  const [cadastros, vendasRecentes] = await Promise.all([
    prisma.clienteCadastro.findMany({
      where: { nome: { in: nomesOriginaisFaltando } },
      select: { nome: true, vendedorResponsavel: true },
    }),
    prisma.sale.findMany({
      where: { storeId, clienteNome: { in: nomesOriginaisFaltando }, vendedor: { not: null } },
      select: { clienteNome: true, vendedor: true },
      orderBy: { saleDate: "desc" },
    }),
  ]);
  const respPorNorm = new Map(cadastros.map((c) => [c.nome.trim().toUpperCase(), c.vendedorResponsavel]));
  // orderBy saleDate desc + primeira ocorrência por cliente = vendedor da venda mais recente.
  const ultimaVendaPorNorm = new Map<string, string>();
  for (const v of vendasRecentes) {
    const norm = (v.clienteNome as string).trim().toUpperCase();
    if (!ultimaVendaPorNorm.has(norm)) ultimaVendaPorNorm.set(norm, v.vendedor as string);
  }

  let rrIndex = 0;
  const data = faltando.map((clienteNorm) => {
    const respNome = respPorNorm.get(clienteNorm);
    let vendedorAtualId = respNome ? vendedorIdPorNome.get(respNome.trim().toUpperCase()) : undefined;
    if (!vendedorAtualId) {
      const vendaNome = ultimaVendaPorNorm.get(clienteNorm);
      if (vendaNome) vendedorAtualId = vendedorIdPorNome.get(vendaNome.trim().toUpperCase());
    }
    if (!vendedorAtualId) {
      vendedorAtualId = vendedoresAtivos[rrIndex % vendedoresAtivos.length].id;
      rrIndex++;
    }
    return { storeId, clienteNorm, vendedorAtualId };
  });
  await prisma.clienteVendedorAtribuicao.createMany({ data, skipDuplicates: true });
}

// Mantém ClienteVendedorAtribuicao sempre alinhada com quem vendeu por último de verdade pro
// cliente naquela loja — roda pra TODAS as lojas a cada sync (ver sync-runner.ts), não só sob
// demanda na tela. Antes disso, garantirAtribuicoes só criava a atribuição 1x (pela venda mais
// recente NO MOMENTO da criação) e nunca corrigia depois, mesmo quando um vendedor diferente
// passasse a atender o cliente de verdade — auditoria real em 2026-10-15 (pedido do Rodrigo,
// "aparece o mesmo cliente pra vendedor diferente de quem vendeu") achou 3019 de 8287 atribuições
// (36%) divergentes da venda real mais recente. Só ATUALIZA quem já tem atribuição (criação de
// quem ainda não tem continua por garantirAtribuicoes, que roda na tela) — nunca sobrescreve pra
// um vendedor que não está mais ativo nessa loja (então uma venda antiga de alguém que já saiu,
// reprocessada por engano, nunca rouba a carteira de volta pra ele).
//
// Achado em produção real (2026-11-27, mesmo incidente de timeout do /api/sync corrigido em
// checkForDuplicateSales): esta função buscava TODO o histórico de Sale de cada loja, sem filtro
// de data, pra TODAS as lojas a cada sync — custo que só cresce com o tempo. Correção é sempre
// disparada por uma venda NOVA desde a última sync (rodando 5x/dia + self-heal, o intervalo real
// entre syncs é de poucas horas); se a atribuição de um cliente já estava correta numa sync
// anterior e ele não comprou de novo, não há nada a corrigir, então não precisa reler a venda dele
// de novo. Janela de 30 dias dá folga enorme sobre esse intervalo real (mesma janela já usada em
// checkForDuplicateSales) sem herdar o custo do histórico inteiro.
const JANELA_ATRIBUICAO_VENDEDOR_DIAS = 30;

export async function sincronizarAtribuicoesComVendaReal(storeId: string): Promise<number> {
  const vendedoresAtivos = await prisma.vendedor.findMany({ where: { storeId, ativo: true } });
  if (vendedoresAtivos.length === 0) return 0;
  const vendedorIdPorNome = new Map(vendedoresAtivos.map((v) => [v.nome.trim().toUpperCase(), v.id]));

  const desde = new Date(Date.now() - JANELA_ATRIBUICAO_VENDEDOR_DIAS * 86_400_000);
  const vendas = await prisma.sale.findMany({
    where: { storeId, status: { not: "Cancelada" }, clienteNome: { not: null }, vendedor: { not: null }, saleDate: { gte: desde } },
    select: { clienteNome: true, vendedor: true, saleDate: true },
    orderBy: { saleDate: "desc" },
  });
  const ultimaVendaPorNorm = new Map<string, string>();
  for (const v of vendas) {
    const norm = (v.clienteNome as string).trim().toUpperCase();
    if (!ultimaVendaPorNorm.has(norm)) ultimaVendaPorNorm.set(norm, v.vendedor as string);
  }
  if (ultimaVendaPorNorm.size === 0) return 0;

  const atuais = await prisma.clienteVendedorAtribuicao.findMany({
    where: { storeId, clienteNorm: { in: [...ultimaVendaPorNorm.keys()] } },
  });

  // 1 updateMany por vendedor de destino (não 1 update por cliente) — mesmo padrão de
  // desativarVendedorAction: na 1ª rodada depois de deployado, dá pra ter milhares de linhas pra
  // corrigir de uma vez (achado real: 3019 na auditoria de 2026-10-15), e 1 update por linha
  // estourava o tempo da sync (maxDuration 300s) rodando sequencial.
  const idsPorVendedorDestino = new Map<string, string[]>();
  for (const atual of atuais) {
    const vendedorNomeReal = ultimaVendaPorNorm.get(atual.clienteNorm);
    if (!vendedorNomeReal) continue;
    const vendedorIdReal = vendedorIdPorNome.get(vendedorNomeReal.trim().toUpperCase());
    if (!vendedorIdReal || vendedorIdReal === atual.vendedorAtualId) continue;
    const ids = idsPorVendedorDestino.get(vendedorIdReal) ?? [];
    ids.push(atual.id);
    idsPorVendedorDestino.set(vendedorIdReal, ids);
  }
  let atualizados = 0;
  for (const [vendedorIdReal, ids] of idsPorVendedorDestino) {
    const r = await prisma.clienteVendedorAtribuicao.updateMany({
      where: { id: { in: ids } },
      data: { vendedorAtualId: vendedorIdReal },
    });
    atualizados += r.count;
  }
  return atualizados;
}

export type AtribuicaoInfo = { vendedorAtual: string; vendedorOriginal: string | null };

// Cruza uma lista de clientes com quem é o "dono" atual deles numa loja específica — cria
// atribuição pra quem ainda não tinha (garantirAtribuicoes) antes de ler, pra nunca devolver
// vazio à toa. Batch (1 findMany, sem N+1) — chamado com a lista inteira de candidatos do dia,
// nunca 1 por cliente.
// Loja GLOBAL onde o cliente mais compra (empate = compra mais recente) — cruza TODAS as lojas,
// diferente do `lojaPrincipal` de getClienteSegmentacao (que só olha a loja do filtro atual,
// sempre 1 loja só quando vem de login de loja única — por isso não servia pra decidir "em qual
// loja esse cliente pertence de verdade"). Achado real em 2026-10-15 (pedido do Rodrigo): 427
// clientes tinham atribuição em mais de 1 loja ao mesmo tempo (compraram em Leblon e Rio Sul, por
// exemplo) e cada loja mandava mensagem pra ele por conta própria, sem saber da outra. Usado pra
// restringir Sugestão de Contato/Follow-up/Aniversário: o cliente só aparece na loja que é
// realmente a dele, mesmo que tenha comprado alguma vez numa loja diferente.
export async function getLojaPrincipalGlobalPorCliente(clientesNomes: string[]): Promise<Map<string, string>> {
  if (clientesNomes.length === 0) return new Map();
  const rows = await prisma.sale.findMany({
    where: {
      status: { not: "Cancelada" },
      clienteNome: { in: clientesNomes },
      AND: [await canalWhere("b2c")],
    },
    select: { clienteNome: true, quantidade: true, saleDate: true, store: { select: { name: true, code: true, displayGroup: true } } },
  });
  const porCliente = new Map<string, { porLoja: Map<string, number>; ultimaDataPorLoja: Map<string, Date> }>();
  for (const r of rows) {
    const norm = (r.clienteNome as string).trim().toUpperCase();
    // Até 2026-11-17 somava CD+Atacado numa "loja" só via displayGroup — revertido a pedido do
    // Rodrigo (mesma convenção de groupStoresForFilter/core.ts). Precisa bater com o mesmo rótulo
    // usado em lojaAtualDisplay (getSugestoesDeContato/getFollowUpPosCompra), que compara com o
    // resultado desta função.
    const loja = r.store.code === "CD" ? "TVB Site" : r.store.name;
    const cur = porCliente.get(norm) ?? { porLoja: new Map(), ultimaDataPorLoja: new Map() };
    cur.porLoja.set(loja, (cur.porLoja.get(loja) ?? 0) + r.quantidade);
    const last = cur.ultimaDataPorLoja.get(loja);
    if (!last || r.saleDate > last) cur.ultimaDataPorLoja.set(loja, r.saleDate);
    porCliente.set(norm, cur);
  }
  const resultado = new Map<string, string>();
  for (const [norm, c] of porCliente) {
    const ordenado = [...c.porLoja.entries()].sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return (c.ultimaDataPorLoja.get(b[0])?.getTime() ?? 0) - (c.ultimaDataPorLoja.get(a[0])?.getTime() ?? 0);
    });
    if (ordenado[0]) resultado.set(norm, ordenado[0][0]);
  }
  return resultado;
}

export async function getAtribuicoesPorCliente(storeId: string, clientesNomes: string[]): Promise<Map<string, AtribuicaoInfo>> {
  await garantirAtribuicoes(storeId, clientesNomes);
  const norms = [...new Set(clientesNomes.map((n) => n.trim().toUpperCase()))];
  if (norms.length === 0) return new Map();
  const rows = await prisma.clienteVendedorAtribuicao.findMany({
    where: { storeId, clienteNorm: { in: norms } },
    include: { vendedorAtual: true, vendedorOriginal: true },
  });
  return new Map(
    rows.map((r) => [
      r.clienteNorm,
      { vendedorAtual: r.vendedorAtual.nome, vendedorOriginal: r.vendedorOriginal?.nome ?? null },
    ])
  );
}

// "Sugestões de Contato" — reformulado pelo Rodrigo em 2026-08-31 depois da 1ª versão: só B2C
// (isso aqui é atendimento de varejo, não relação com atacadista), mistura uma parte de CADA
// grupo (não deixa só VIP tomar a lista toda, como acontecia antes), mostra o produto favorito do
// cliente, muda todo dia (rotação, não sempre os mesmos), e separa por LOJA principal do cliente
// (não por pessoa — "cada loja tem seu próprio CRM", cada uma cuida dos seus próprios clientes).
//
// 6 grupos, cada um contribuindo até POR_GRUPO_POR_DIA:
// 1) VIP esfriando (70-90 dias sem comprar — ainda dá tempo de reter antes de "em risco" de
//    verdade, limiar já usado em getClienteSegmentacao).
// 2) Recorrente esfriando (mesmo critério).
// 3) Aniversariante do mês.
//
// Rotação diária: cada grupo tem um pool (todo mundo elegível), e a cada dia pega uma "fatia"
// diferente do pool (round-robin pelo dia do ano) — em vez de sempre os mesmos K primeiros, dá
// pra cobrir o pool inteiro ao longo de vários dias e ainda assim mudar toda vez que alguém abre
// a tela no mesmo dia.
const POR_GRUPO_POR_DIA = 6;

function diaDoAno(d: Date): number {
  const start = Date.UTC(d.getUTCFullYear(), 0, 0);
  return Math.floor((d.getTime() - start) / 86400000);
}

function fatiaDoDia<T>(pool: T[], porDia: number, seed: number): T[] {
  if (pool.length === 0) return [];
  const start = (seed * porDia) % pool.length;
  const out: T[] = [];
  for (let i = 0; i < Math.min(porDia, pool.length); i++) out.push(pool[(start + i) % pool.length]);
  return out;
}

const ESFRIANDO_DIAS_MIN = 70;
const ESFRIANDO_DIAS_MAX = 90;

// Cooldown pós-contato — achado pelo Rodrigo em 2026-09-28: mandava mensagem pra um cliente e
// 2-3 dias depois ele voltava a aparecer na lista pra mandar de novo. Causa: a rotação (
// fatiaDoDia) sorteava a fatia do dia só olhando o pool inteiro, sem checar se o cliente já tinha
// ContatoMarcado (tipo "sugestao") recente — o segmento dele (VIP esfriando etc.) não muda de um
// dia pro outro, então bastava o pool ser pequeno pra ele recair na fatia poucos dias depois.
// Cooldown de 30 dias (pedido do Rodrigo em 2026-09-28, depois de já ter subido 7) dá bem mais
// tempo do cliente responder antes de reaparecer. Vale pra qualquer motivo — se já contatei essa
// pessoa esse mês por QUALQUER motivo de sugestão, não preciso ver ela de novo, mesmo que o
// segmento dela tenha mudado nesse meio tempo.
//
// Correção em 2026-10-08 (auditoria pedida pelo Rodrigo): o cooldown só olhava tipo="sugestao",
// ignorando contato tipo="followup" — cliente que recebia um follow-up pós-compra podia reaparecer
// em Sugestão de Contato poucos dias depois, já que o followup não contava pro cooldown de 30 dias.
// A regra pedida é genérica ("qualquer mensagem/contato registrado"), não só "sugestao" — agora
// qualquer linha de ContatoMarcado (sugestao OU followup) dentro da janela bloqueia a sugestão.
const COOLDOWN_CONTATO_DIAS = 30;

export async function getClientesContatadosRecente(): Promise<Set<string>> {
  const cutoff = new Date(Date.now() - COOLDOWN_CONTATO_DIAS * 86400000);
  const rows = await prisma.contatoMarcado.findMany({
    where: { contatadoEm: { gte: cutoff } },
    select: { cliente: true },
  });
  return new Set(rows.map((r) => r.cliente.trim().toUpperCase()));
}

// vendedor opcional (2026-09-21, reescrito): NÃO filtra mais direto em Sale.vendedor (isso
// prendia o cliente pra sempre a quem baixou a última venda, sem jeito de redistribuir quando
// alguém sai da empresa). A geração dos 6 pools continua idêntica (segmentação/aniversariantes
// SEM filtro de vendedor, mesma lógica de sempre) — o filtro por vendedor agora é uma camada
// por cima, cruzando o resultado final com ClienteVendedorAtribuicao (dono persistente,
// redistribuível). Só é possível quando dá pra saber a loja exata (filters.storeIds com 1 loja
// só — é sempre o caso quando vem de um login de loja única, que é o único jeito de chegar
// nessa tela com um vendedor selecionado).
export async function getSugestoesDeContato(filters: DashboardFilters, vendedor?: string | null): Promise<SugestaoContato[]> {
  const storeIdUnico = filters.storeIds?.length === 1 ? filters.storeIds[0] : null;
  const mesAtual = new Date().getUTCMonth() + 1;
  const [segmentacao, aniversariantes, contatadosRecente] = await Promise.all([
    getClienteSegmentacao(filters, "b2c"),
    getAniversariantesDoMes(filters, null, mesAtual, "b2c"),
    getClientesContatadosRecente(),
  ]);
  const naoContatadoRecente = (nome: string) => !contatadosRecente.has(nome.trim().toUpperCase());

  // Só quem tem telefone no cadastro — sem isso não dá pra chamar no WhatsApp, não faz sentido
  // ocupar uma vaga do dia com alguém incontatável. Pedido do Rodrigo em 2026-08-31.
  const vipPool = segmentacao
    .filter((s) => s.segmento === "vip" && s.telefone && s.recenciaDias >= ESFRIANDO_DIAS_MIN && s.recenciaDias <= ESFRIANDO_DIAS_MAX && naoContatadoRecente(s.cliente))
    .sort((a, b) => a.cliente.localeCompare(b.cliente));
  const recorrentePool = segmentacao
    .filter((s) => s.segmento === "recorrente" && s.telefone && s.recenciaDias >= ESFRIANDO_DIAS_MIN && s.recenciaDias <= ESFRIANDO_DIAS_MAX && naoContatadoRecente(s.cliente))
    .sort((a, b) => a.cliente.localeCompare(b.cliente));
  // 3 grupos a mais, pedido do Rodrigo em 2026-08-31 — esses já são "frios" pela própria definição
  // do segmento (em_risco/inativo já passaram do limiar de recência, ocasional nunca teve um 2º
  // pedido), então não precisam da janela extra de "esfriando" que VIP/Recorrente usam.
  const emRiscoPool = segmentacao
    .filter((s) => s.segmento === "em_risco" && s.telefone && naoContatadoRecente(s.cliente))
    .sort((a, b) => a.cliente.localeCompare(b.cliente));
  const ocasionalPool = segmentacao
    .filter((s) => s.segmento === "ocasional" && s.telefone && naoContatadoRecente(s.cliente))
    .sort((a, b) => a.cliente.localeCompare(b.cliente));
  const inativoPool = segmentacao
    .filter((s) => s.segmento === "inativo" && s.telefone && naoContatadoRecente(s.cliente))
    .sort((a, b) => a.cliente.localeCompare(b.cliente));
  // Só o dia exato do aniversário — pedido do Rodrigo em 2026-08-31 (diferente da Visão Geral,
  // que mostra o mês inteiro de propósito, pra planejamento; aqui é "ligar hoje", só faz sentido
  // no dia certo).
  const hojeDia = new Date().getUTCDate();
  const aniversarioPool = aniversariantes
    .filter((a) => (a.telefone ?? a.celular) && a.dataNascimento.getUTCDate() === hojeDia && naoContatadoRecente(a.nome))
    .sort((a, b) => a.nome.localeCompare(b.nome));

  // Loja principal de qualquer cliente (mesmo os que só apareceram via aniversariante, que vem
  // do ClienteCadastro sem essa info) — resolve pela Segmentação completa, que já cobre todo
  // mundo com compra registrada.
  const lojaPorNorm = new Map(segmentacao.map((s) => [s.cliente.trim().toUpperCase(), s.lojaPrincipal]));

  const seed = diaDoAno(new Date());
  const selecionados: Omit<SugestaoContato, "produtoFavorito" | "tamanhoDisponivel" | "vendedorAtual" | "vendedorOriginal">[] = [];
  for (const s of fatiaDoDia(vipPool, POR_GRUPO_POR_DIA, seed)) {
    selecionados.push({ cliente: s.cliente, telefone: s.telefone, motivo: "VIP esfriando", detalhe: `${s.recenciaDias} dias sem comprar`, loja: s.lojaPrincipal });
  }
  for (const s of fatiaDoDia(recorrentePool, POR_GRUPO_POR_DIA, seed)) {
    selecionados.push({ cliente: s.cliente, telefone: s.telefone, motivo: "Recorrente esfriando", detalhe: `${s.recenciaDias} dias sem comprar`, loja: s.lojaPrincipal });
  }
  for (const s of fatiaDoDia(emRiscoPool, POR_GRUPO_POR_DIA, seed)) {
    selecionados.push({ cliente: s.cliente, telefone: s.telefone, motivo: "Em risco", detalhe: `${s.recenciaDias} dias sem comprar`, loja: s.lojaPrincipal });
  }
  for (const s of fatiaDoDia(ocasionalPool, POR_GRUPO_POR_DIA, seed)) {
    selecionados.push({ cliente: s.cliente, telefone: s.telefone, motivo: "Comprou só 1 vez", detalhe: `há ${s.recenciaDias} dias`, loja: s.lojaPrincipal });
  }
  for (const s of fatiaDoDia(inativoPool, POR_GRUPO_POR_DIA, seed)) {
    selecionados.push({ cliente: s.cliente, telefone: s.telefone, motivo: "Inativo", detalhe: `${s.recenciaDias} dias sem comprar`, loja: s.lojaPrincipal });
  }
  for (const a of fatiaDoDia(aniversarioPool, POR_GRUPO_POR_DIA, seed)) {
    selecionados.push({
      cliente: a.nome,
      telefone: a.telefone ?? a.celular,
      motivo: "Aniversário",
      detalhe: `Dia ${a.dataNascimento.getUTCDate().toString().padStart(2, "0")}`,
      loja: lojaPorNorm.get(a.nome.trim().toUpperCase()) ?? null,
    });
  }

  // Produto favorito — em lote (1 query pros clientes do dia, nunca 1 por linha).
  const produtosPorCliente = await getProdutosLiquidosPorClientes(filters, selecionados.map((s) => s.cliente));

  const comProdutoFavorito = selecionados.map((s) => ({
    ...s,
    produtoFavorito: produtosPorCliente.get(s.cliente.trim().toUpperCase())?.[0]?.produto ?? null,
  }));

  // Tamanho + disponibilidade em estoque — também em lote, só pra quem tem produto favorito.
  const tamanhoEstoquePorCliente = await getTamanhoEstoqueParaClientes(
    comProdutoFavorito
      .filter((s): s is typeof s & { produtoFavorito: string } => s.produtoFavorito !== null)
      .map((s) => ({ cliente: s.cliente, produto: s.produtoFavorito, loja: s.loja }))
  );

  const comTamanho = comProdutoFavorito.map((s) => {
    const info = tamanhoEstoquePorCliente.get(s.cliente.trim().toUpperCase());
    return { ...s, tamanhoDisponivel: info?.disponivel ? info.tamanho : null };
  });

  // Sem loja única definida (visão de admin/gestão com mais de 1 loja, ou nenhuma), não dá pra
  // saber em qual loja procurar a atribuição — comportamento igual a antes do vendedor existir.
  if (!storeIdUnico) {
    return comTamanho.map((s) => ({ ...s, vendedorAtual: null, vendedorOriginal: null }));
  }

  // Só a loja que é de verdade a principal do cliente (globalmente, não só nesse filtro) — ver
  // getLojaPrincipalGlobalPorCliente. Sem isso, cliente que comprou em 2 lojas físicas aparecia
  // pra vendedores das duas ao mesmo tempo (pedido do Rodrigo em 2026-10-15). Sem sinal nenhum de
  // venda em loja física (ex: aniversariante achado só pelo cadastro) mantém, não derruba à toa.
  const nomeLojaAtual = (await getRawStores()).find((st) => st.id === storeIdUnico);
  // Mesma convenção de getLojaPrincipalGlobalPorCliente acima (código "CD" vira "TVB Site",
  // nunca displayGroup) — as duas comparam o mesmo rótulo, precisam estar sempre em sincronia.
  const lojaAtualDisplay = nomeLojaAtual ? (nomeLojaAtual.code === "CD" ? "TVB Site" : nomeLojaAtual.name) : null;
  const lojaGlobalPorCliente = lojaAtualDisplay
    ? await getLojaPrincipalGlobalPorCliente(comTamanho.map((s) => s.cliente))
    : new Map<string, string>();
  const soDaLojaPrincipal = comTamanho.filter((s) => {
    const lojaGlobal = lojaGlobalPorCliente.get(s.cliente.trim().toUpperCase());
    return !lojaGlobal || lojaGlobal === lojaAtualDisplay;
  });

  const atribuicoes = await getAtribuicoesPorCliente(storeIdUnico, soDaLojaPrincipal.map((s) => s.cliente));
  const comVendedor = soDaLojaPrincipal.map((s) => {
    const info = atribuicoes.get(s.cliente.trim().toUpperCase());
    return { ...s, vendedorAtual: info?.vendedorAtual ?? null, vendedorOriginal: info?.vendedorOriginal ?? null };
  });
  return vendedor ? comVendedor.filter((s) => s.vendedorAtual === vendedor) : comVendedor;
}

export type FollowUpPosCompra = {
  cliente: string;
  telefone: string | null;
  produtos: string[];
  diasAtras: number;
  loja: string | null;
  // Venda mais recente do cliente na janela — usado pra buscar o número da nota/cupom fiscal
  // ao vivo no DAPIC (ver getNumeroNotaFiscal em connectors/nota-fiscal.ts), sob demanda, não
  // gravado no banco.
  storeId: string;
  dapicVendaId: number;
  // Código HUMANO dessa venda específica (Sale.codigo) — pedido do Rodrigo em 2026-09-21, pro
  // template de follow-up mostrar o código real da venda que gerou aquele follow-up (nunca a
  // última venda do cliente em geral). Null pra vendas sincronizadas antes desse campo existir.
  codigo: string | null;
  vendedorAtual: string | null;
  vendedorOriginal: string | null;
};

// Follow-up pós-compra — pedido do Rodrigo em 2026-08-31: clientes que compraram há 7-10 dias,
// pra perguntar se gostou/conseguiu aproveitar o produto. Só B2C (mesma lógica da aba inteira).
// Não precisa de rotação artificial — a janela de 7-10 dias já muda sozinha todo dia conforme o
// tempo passa (quem cai nela hoje sai amanhã).
const FOLLOWUP_DIAS_MIN = 7;
const FOLLOWUP_DIAS_MAX = 10;

// vendedor opcional (2026-09-21, reescrito) — mesmo motivo/padrão de getSugestoesDeContato: não
// filtra mais direto em Sale.vendedor, cruza com ClienteVendedorAtribuicao depois.
export async function getFollowUpPosCompra(filters: DashboardFilters, vendedor?: string | null): Promise<FollowUpPosCompra[]> {
  const storeIdUnico = filters.storeIds?.length === 1 ? filters.storeIds[0] : null;
  const hoje = new Date();
  const inicio = new Date(hoje.getTime() - FOLLOWUP_DIAS_MAX * 86400000);
  const fim = new Date(hoje.getTime() - FOLLOWUP_DIAS_MIN * 86400000);
  // Fix 2026-12-08: `AND: [await canalWhere("b2c")]` literal abaixo sobrescrevia (não fundia) o
  // AND de marca/tabela que vem do spread de saleWhere() — mesma chave "AND" escrita 2x no mesmo
  // objeto, a última vence (regra do JS). Captura sw.AND antes e funde os dois arrays.
  const sw = saleWhere({ ...filters, from: inicio, to: fim });
  const where: Prisma.SaleWhereInput = {
    ...sw,
    clienteNome: { not: null },
    AND: [...((sw.AND as Prisma.SaleWhereInput[]) ?? []), await canalWhere("b2c")],
  };
  const rows = await prisma.sale.findMany({
    where,
    select: {
      clienteNome: true,
      saleDate: true,
      produto: true,
      storeId: true,
      dapicVendaId: true,
      codigo: true,
      quantidade: true,
      store: { select: { name: true, code: true, displayGroup: true } },
    },
  });
  if (rows.length === 0) return [];

  // Pedido 100% devolvido não deve gerar follow-up pra um produto que o cliente não tem mais —
  // achado da auditoria de hoje (2026-12-08): getFollowUpPosCompra nunca consultava Return,
  // diferente das 3 funções já corrigidas em clientes.ts em 2026-11-26 (commit c49bfe84). Mesmo
  // padrão: agrega unidades brutas por PEDIDO (storeId::dapicVendaId, não por cliente — um
  // cliente pode ter 2 pedidos na janela e só 1 devolvido), reusa getUnidadesDevolvidasPorPedido
  // (exportada de clientes.ts pra não duplicar a lógica, inclusive a exclusão de CD/Atacado por
  // falta de chave Sale<->Return confiável) e descarta aqui, ANTES do agrupamento por cliente
  // abaixo, só as linhas cujo pedido ficou com unidades líquidas <= 0. Devolução parcial continua
  // gerando follow-up normalmente (sem regressão).
  const unidadesBrutasPorPedido = new Map<string, number>();
  for (const r of rows) {
    const pedidoKey = `${r.storeId}::${r.dapicVendaId}`;
    unidadesBrutasPorPedido.set(pedidoKey, (unidadesBrutasPorPedido.get(pedidoKey) ?? 0) + r.quantidade);
  }
  const storeIdsPedidos = [...new Set(rows.map((r) => r.storeId))];
  const dapicVendaIdsPedidos = [...new Set(rows.map((r) => r.dapicVendaId))];
  const devolvidoUnidadesPorPedido = await getUnidadesDevolvidasPorPedido(storeIdsPedidos, dapicVendaIdsPedidos);
  const rowsValidos = rows.filter((r) => {
    const pedidoKey = `${r.storeId}::${r.dapicVendaId}`;
    const liquido = (unidadesBrutasPorPedido.get(pedidoKey) ?? 0) - (devolvidoUnidadesPorPedido.get(pedidoKey) ?? 0);
    return liquido > 0;
  });
  if (rowsValidos.length === 0) return [];

  const porCliente = new Map<
    string,
    { nome: string; produtos: Set<string>; data: Date; loja: string; storeId: string; dapicVendaId: number; codigo: string | null }
  >();
  for (const r of rowsValidos) {
    const nome = r.clienteNome as string;
    const norm = nome.trim().toUpperCase();
    // Até 2026-11-17 somava CD+Atacado numa "loja" só via displayGroup — revertido a pedido do
    // Rodrigo, mesma convenção usada no resto deste arquivo.
    const loja = r.store.code === "CD" ? "TVB Site" : r.store.name;
    const cur =
      porCliente.get(norm) ??
      { nome, produtos: new Set<string>(), data: r.saleDate, loja, storeId: r.storeId, dapicVendaId: r.dapicVendaId, codigo: r.codigo };
    cur.produtos.add(r.produto);
    // Loja/venda da compra mais recente dentro da janela — se comprou em 2 lojas na mesma
    // janela (raro), fica a da compra mais nova (é dessa venda que sai o número da nota e o
    // código exibido — sempre da venda específica que originou o follow-up, nunca de outra).
    if (r.saleDate > cur.data) { cur.data = r.saleDate; cur.loja = loja; cur.storeId = r.storeId; cur.dapicVendaId = r.dapicVendaId; cur.codigo = r.codigo; }
    porCliente.set(norm, cur);
  }

  const nomes = [...porCliente.values()].map((c) => c.nome);
  const [cadastros, jaMarcados] = await Promise.all([
    prisma.clienteCadastro.findMany({ where: { nome: { in: nomes } } }),
    // Pendente = ainda não marcado como tratado (2026-10-02, pedido do Rodrigo: clicar em
    // Follow-up deve tirar o item da lista de pendências de verdade, não só mostrar um ✓ e
    // deixar a linha pra sempre — diferente de Sugestões, que continua com o comportamento
    // antigo). "chave" é storeId+dapicVendaId da venda específica que gerou aquele follow-up (ver
    // c.storeId/c.dapicVendaId abaixo), então marcar 1 follow-up nunca esconde outro follow-up
    // pendente do mesmo cliente (venda diferente = chave diferente). Correção 2026-12-07 (achado
    // da auditoria "evolução completa"): antes a chave era só dapicVendaId, que só é único JUNTO
    // com storeId (@@unique([storeId, dapicVendaId, itemIndex]) em Sale) — confirmado com dado
    // real do dev: 4 colisões reais de dapicVendaId entre lojas diferentes do mesmo cliente.
    prisma.contatoMarcado.findMany({ where: { tipo: "followup", cliente: { in: nomes } }, select: { cliente: true, chave: true } }),
  ]);
  const cadastroByNome = new Map(cadastros.map((c) => [c.nome, c]));
  const chavesMarcadas = new Set(jaMarcados.map((m) => `${m.cliente}\x00${m.chave}`));

  const now = new Date();
  // Checa os dois formatos de chave: o novo (`storeId::dapicVendaId`, corrigido 2026-12-07) E o
  // antigo (`dapicVendaId` sozinho) — sem isso, todo ContatoMarcado gravado ANTES deste fix
  // reapareceria como pendente depois do deploy (chave antiga nunca bate com o formato novo).
  // Compatibilidade retroativa só de leitura: nada é regravado, nenhuma linha antiga é tocada.
  const jaFoiMarcado = (c: { nome: string; storeId: string; dapicVendaId: number }) =>
    chavesMarcadas.has(`${c.nome}\x00${c.dapicVendaId}`) || chavesMarcadas.has(`${c.nome}\x00${c.storeId}::${c.dapicVendaId}`);
  const base = [...porCliente.values()]
    .filter((c) => !jaFoiMarcado(c))
    .map((c) => {
      const cad = cadastroByNome.get(c.nome);
      return {
        cliente: c.nome,
        telefone: cad?.telefone ?? cad?.celular ?? null,
        produtos: [...c.produtos],
        diasAtras: Math.floor((now.getTime() - c.data.getTime()) / 86400000),
        loja: c.loja,
        storeId: c.storeId,
        dapicVendaId: c.dapicVendaId,
        codigo: c.codigo,
      };
    })
    // Sem telefone não dá pra chamar no WhatsApp — mesmo critério de getSugestoesDeContato.
    .filter((f) => f.telefone !== null)
    .sort((a, b) => a.diasAtras - b.diasAtras);

  if (!storeIdUnico) {
    return base.map((f) => ({ ...f, vendedorAtual: null, vendedorOriginal: null }));
  }

  // Mesma regra de getSugestoesDeContato: só a loja que é de verdade a principal do cliente,
  // mesmo que ESSA compra específica (a que gerou o follow-up) tenha acontecido numa loja
  // diferente — pedido explícito do Rodrigo em 2026-10-15 ("mesmo tendo venda registrada" ali
  // não conta, só a loja principal manda follow-up).
  const nomeLojaAtual = (await getRawStores()).find((st) => st.id === storeIdUnico);
  // Mesma convenção de getLojaPrincipalGlobalPorCliente acima (código "CD" vira "TVB Site",
  // nunca displayGroup) — as duas comparam o mesmo rótulo, precisam estar sempre em sincronia.
  const lojaAtualDisplay = nomeLojaAtual ? (nomeLojaAtual.code === "CD" ? "TVB Site" : nomeLojaAtual.name) : null;
  const lojaGlobalPorCliente = lojaAtualDisplay
    ? await getLojaPrincipalGlobalPorCliente(base.map((f) => f.cliente))
    : new Map<string, string>();
  const soDaLojaPrincipal = base.filter((f) => {
    const lojaGlobal = lojaGlobalPorCliente.get(f.cliente.trim().toUpperCase());
    return !lojaGlobal || lojaGlobal === lojaAtualDisplay;
  });

  const atribuicoes = await getAtribuicoesPorCliente(storeIdUnico, soDaLojaPrincipal.map((f) => f.cliente));
  const comVendedor = soDaLojaPrincipal.map((f) => {
    const info = atribuicoes.get(f.cliente.trim().toUpperCase());
    return { ...f, vendedorAtual: info?.vendedorAtual ?? null, vendedorOriginal: info?.vendedorOriginal ?? null };
  });
  return vendedor ? comVendedor.filter((f) => f.vendedorAtual === vendedor) : comVendedor;
}

export type ContatoRealizado = {
  cliente: string;
  tipo: "sugestao" | "followup";
  chave: string;
  contatadoPor: string;
  contatadoEm: Date;
};

export type ContatoPorVendedor = { vendedor: string; sugestoes: number; followUps: number; total: number };

// "Contatos por Vendedor" — ranking de quem marcou mais contatos na aba Sugestões de Contato
// (ver ContatoMarcado no schema e contato-whatsapp-link.tsx), pedido do Rodrigo em 2026-09-09
// logo depois de pedir o check em si ("como cada login tá se saindo nas mensagens"). Marcação é
// só "clicou no link do WhatsApp", não confirmação de entrega de verdade.
//
// allowedStoreIds = getStoreRestriction(user) de quem tá vendo essa tela. Achado pelo Rodrigo em
// 2026-09-22: login de loja única (ex: Leblon) via contato de TODAS as lojas aqui, porque essa
// função nunca filtrava por loja. Só filtra quando é loja única de verdade (allowedStoreIds.length
// === 1, mesmo sinal usado em resolverContatadoPor/getVendedoresAtivos) — login multi-loja
// (admin/gestão/atendimento) continua vendo tudo, igual sempre viu. Registro sem storeId
// (contato marcado por login multi-loja, ou registro antigo de antes dessa coluna existir) não
// aparece pra visão de loja única, já que não dá pra confirmar de qual loja é.
export async function getContatosPorVendedor(from: Date, to: Date, allowedStoreIds?: string[]): Promise<{ ranking: ContatoPorVendedor[]; itens: ContatoRealizado[] }> {
  const storeIdLojaUnica = allowedStoreIds?.length === 1 ? allowedStoreIds[0] : null;
  const rows = await prisma.contatoMarcado.findMany({
    where: {
      contatadoEm: { gte: from, lte: to },
      ...(storeIdLojaUnica ? { storeId: storeIdLojaUnica } : {}),
    },
    orderBy: { contatadoEm: "desc" },
  });

  const porVendedor = new Map<string, ContatoPorVendedor>();
  for (const r of rows) {
    const cur = porVendedor.get(r.contatadoPor) ?? { vendedor: r.contatadoPor, sugestoes: 0, followUps: 0, total: 0 };
    if (r.tipo === "sugestao") cur.sugestoes += 1;
    else cur.followUps += 1;
    cur.total += 1;
    porVendedor.set(r.contatadoPor, cur);
  }

  return {
    ranking: [...porVendedor.values()].sort((a, b) => b.total - a.total),
    itens: rows.map((r) => ({
      cliente: r.cliente,
      tipo: r.tipo as "sugestao" | "followup",
      chave: r.chave,
      contatadoPor: r.contatadoPor,
      contatadoEm: r.contatadoEm,
    })),
  };
}

export async function getVendedores(allowedStoreIds?: string[]): Promise<string[]> {
  const rows = await prisma.sale.findMany({
    distinct: ["vendedor"],
    select: { vendedor: true },
    where: { vendedor: { not: null }, ...(allowedStoreIds !== undefined ? { storeId: { in: allowedStoreIds } } : {}) },
  });
  return rows.map((r) => r.vendedor as string).sort();
}

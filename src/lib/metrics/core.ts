import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { todayBrasiliaStr, brasiliaDayStart, brasiliaDayEnd } from "@/lib/filters";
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
  getVendedoresAtivos,
  getSugestoesDeContato,
  getFollowUpPosCompra,
  getContatosPorVendedor,
  getVendedores,
  SugestaoContato,
  AtribuicaoInfo,
  FollowUpPosCompra,
  ContatoRealizado,
  ContatoPorVendedor,
} from "./contato-vendedor";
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


export type Dimension = "grupo" | "produto" | "tamanho" | "colecao";

// Desconta devolução de linhas de venda já agrupadas por chave (produto/grupo/tamanho) — vira
// líquida. Usado onde o Rodrigo pediu explicitamente pra não mostrar bruta (Estoque × Vendas,
// Top mais/menos vendidos, em 2026-08-24). Some é feita fora daqui (getReturnsByDimension /
// getReturnsByGrupoProduto), essa função só junta e subtrai pela mesma chave.
export function netByReturns<T extends { key: string; unitsSold: number; revenue: number }>(
  sold: T[],
  returned: { key: string; unitsReturned: number; value: number }[]
): T[] {
  const retByKey = new Map(returned.map((r) => [r.key, r]));
  return sold.map((s) => {
    const r = retByKey.get(s.key);
    return {
      ...s,
      unitsSold: s.unitsSold - (r?.unitsReturned ?? 0),
      revenue: s.revenue - (r?.value ?? 0),
    };
  });
}

// Ordena o ranking "Top Mais Vendidos" pelo critério certo pro rótulo exibido: receita líquida
// quando o usuário vê financeiro ("por receita líquida"), unidades líquidas quando não vê ("por
// unidades líquidas"). Bug real corrigido em 2026-11-26 (auditoria Pesquisa/Marketing): a página
// sempre ordenava por receita e só trocava o texto do título conforme showFinancials — contas
// sem canSeeFinancials (lojas físicas: leblon@, barra@, riosul@, atendimento@) viam um Top 10
// que dizia "por unidades líquidas" mas na prática era o Top 10 por receita.
export function sortTopVendidosPorCriterio<T extends { unitsSold: number; revenue: number }>(
  rows: T[],
  porReceita: boolean
): T[] {
  return [...rows].sort((a, b) => (porReceita ? b.revenue - a.revenue : b.unitsSold - a.unitsSold));
}

export type DashboardFilters = {
  storeIds?: string[];
  marcas?: string[];
  tabelasPreco?: string[];
  from: Date;
  to: Date;
  // Restringe a grupos específicos — usado pra aplicar a regra de permissão do VENDEDOR
  // (só vê grupos prioritários) em qualquer dimensão, não só quando agrupando por grupo.
  grupoIn?: string[];
  // Restringe a tamanhos específicos — filtro de Tamanho na aba Estoque x Vendas (pedido do
  // Rodrigo em 2026-09-01, mesma UX do filtro de Grupo).
  tamanhoIn?: string[];
  // Restringe a coleções específicas — filtro básico de Coleção. Return só passou a gravar
  // colecao em 2026-09-14 — returnWhere() trata null como "passa" pra não sumir com o histórico
  // antigo de devolução (ver comentário lá).
  colecaoIn?: string[];
};

export function returnWhere(filters: DashboardFilters): Prisma.ReturnWhereInput {
  // marca e tabelaPreco ainda não estão populados nos registros históricos de devolução
  // (backfill pendente) — filtrar por esses campos zeraria todas as devoluções. Por ora
  // só filtramos por loja, período e grupo (que já existiam antes).
  // colecao começou a ser gravada em 2026-09-14 (achado do Rodrigo: devolução de outra coleção
  // estava sendo descontada do líquido da coleção filtrada) — devoluções sincronizadas antes
  // disso ficam com colecao=null pra sempre, então o filtro passa null também (senão o histórico
  // inteiro de devolução sumiria assim que alguém filtrasse por coleção).
  return {
    // Venda cancelada não é devolução válida — regra única de "status válido", ver saleWhere
    // logo abaixo (mesmo motivo, mesma regra, duas tabelas).
    status: { not: "Cancelada" },
    returnDate: { gte: filters.from, lte: filters.to },
    ...(filters.storeIds !== undefined ? { storeId: { in: filters.storeIds } } : {}),
    ...(filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {}),
    ...(filters.tamanhoIn ? { tamanho: { in: filters.tamanhoIn } } : {}),
    ...(filters.colecaoIn ? { OR: [{ colecao: { in: filters.colecaoIn } }, { colecao: null }] } : {}),
  };
}

// Regra central de "venda válida" (2026-10-01, auditoria de consistência pedida pelo Rodrigo):
// venda cancelada no DAPIC depois de fechada (ver reconciliarCancelamentosVendas, sync-runner.ts)
// continua existindo no banco (preserva histórico/auditoria), mas nunca deve contar em nenhuma
// métrica. Centralizado AQUI — qualquer nova métrica que filtra Sale deve usar saleWhere(filters)
// em vez de reimplementar um `where` próprio, senão essa exclusão não se aplica e a venda
// cancelada volta a vazar pro número. Não existe hoje nenhum consumidor que precise ver vendas
// canceladas separadamente — se surgir, deve pedir isso explicitamente (ex: um 2º where com
// status:"Cancelada"), não reverter essa regra.
export function saleWhere(filters: DashboardFilters): Prisma.SaleWhereInput {
  // marca e tabelaPreco: cada um precisa incluir null (= registro sem o campo inferido) junto
  // com os valores permitidos — null não é "marca/tabela proibida", é só dado que ainda não foi
  // preenchido (sync grava `item.Marca ?? null`). Isso já valia pra tabelaPreco desde sempre;
  // marca NUNCA tinha ganhado o mesmo tratamento (achado em 2026-11-14: Return nunca filtra por
  // marca/tabelaPreco — comentário em returnWhere() — então toda venda com marca=null sumia do
  // lado Sale enquanto a devolução correspondente continuava contando inteira no lado Return,
  // produzindo líquido negativo sem nenhum dado corrompido). Cada condição vira um elemento do
  // array AND (em vez de um `OR` solto no objeto) justamente pra não colidir uma com a outra —
  // dois `OR` soltos no mesmo objeto por spread se sobrescreveriam (só o último sobreviveria).
  const orConditions: Prisma.SaleWhereInput[] = [];
  if (filters.marcas !== undefined) orConditions.push({ OR: [{ marca: { in: filters.marcas } }, { marca: null }] });
  if (filters.tabelasPreco !== undefined) {
    orConditions.push({ OR: [{ tabelaPreco: { in: filters.tabelasPreco } }, { tabelaPreco: null }] });
  }

  return {
    status: { not: "Cancelada" },
    saleDate: { gte: filters.from, lte: filters.to },
    ...(filters.storeIds !== undefined ? { storeId: { in: filters.storeIds } } : {}),
    ...(filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {}),
    ...(filters.tamanhoIn ? { tamanho: { in: filters.tamanhoIn } } : {}),
    ...(filters.colecaoIn ? { colecao: { in: filters.colecaoIn } } : {}),
    ...(orConditions.length ? { AND: orConditions } : {}),
  };
}

export function stockWhere(
  filters: Pick<DashboardFilters, "storeIds" | "grupoIn" | "tamanhoIn" | "colecaoIn">
): Prisma.StockSnapshotWhereInput {
  return {
    // "(sem grupo)" é o que o sync grava quando o DAPIC não manda Grupo pra aquela linha —
    // na prática é sempre matéria-prima/insumo (etiqueta, zíper, tecido em rolo), nunca produto
    // de verdade à venda. Rodrigo pediu pra tirar do dashboard inteiro.
    grupo: { not: "(sem grupo)" },
    ...(filters.storeIds !== undefined ? { storeId: { in: filters.storeIds } } : {}),
    ...(filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {}),
    ...(filters.tamanhoIn ? { tamanho: { in: filters.tamanhoIn } } : {}),
    ...(filters.colecaoIn ? { colecao: { in: filters.colecaoIn } } : {}),
  };
}

export type Canal = "todos" | "b2b" | "b2c";

// B2B = Tabela atacado. Não existe um campo "canal" de verdade no DAPIC — tabelaPreco (inferida
// batendo o preço pago contra o catálogo, ver connectors/tabela-preco.ts) é o proxy mais próximo
// disponível, e por venda individual isso ainda vale (decisão do Rodrigo em 2026-08-21).
//
// MAS por CLIENTE a regra é outra desde 2026-09-01: cliente atacado de verdade costuma negociar
// preço próprio, então boa parte (às vezes toda) da venda dele nem bate com a tabela cadastrada e
// cai em tabelaPreco=null — que por padrão contaria como B2C, fazendo um cliente 100% atacado
// (achado real: GUARDERIA SURF CLUB LTDA) aparecer sempre como varejo. Por isso, pra filtrar por
// CLIENTE (Segmentação, Ficha, Sugestões de Contato etc — qualquer coisa agrupada por
// clienteNome), um cliente que já teve QUALQUER venda batendo exato com "Tabela atacado" alguma
// vez conta como B2B pra todo o histórico dele, inclusive as vendas com tabelaPreco null. Venda
// sem clienteNome (balcão/anônima) não tem como saber o cliente, então continua pela regra antiga
// (só a própria tabelaPreco da linha).
let b2bClientesCache: { set: Set<string>; expiresAt: number } | null = null;
const B2B_CLIENTES_CACHE_MS = 5 * 60 * 1000;

// Cache genérico com TTL, mesmo espírito do b2bClientesCache acima — achado em 2026-09-10:
// getClienteSegmentacao/getAniversariantesDoMes escaneiam o histórico de Sale inteiro (dezenas de
// milhares de linhas, sem índice pra isso) toda vez que são chamadas, o que deixava a aba
// Sugestões de Contato (que chama as duas) perto de 40s pra carregar. Nenhuma das duas precisa
// ser "ao vivo" (segmentação/aniversário não mudam minuto a minuto) — cacheia por instância de
// servidor (não sobrevive entre invocações serverless frias, mas ajuda muito em picos de uso).
const genericCache = new Map<string, { value: unknown; expiresAt: number }>();
export async function cacheAsync<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = genericCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value as T;
  const value = await fn();
  genericCache.set(key, { value, expiresAt: Date.now() + ttlMs });
  return value;
}
export const HEAVY_QUERY_CACHE_MS = 15 * 60 * 1000;

// Listas de opção dos dropdowns do FilterBar (lojas/marcas/tabela de preço/coleção) — mudam só
// quando o sync roda (cadastro de loja/coleção nova), nunca "ao vivo" durante a navegação. Antes
// eram uma query Prisma nova em TODA page.tsx que usa FilterBar (achado na auditoria de
// performance de 2026-10-05: até 27 das 40 páginas do Radar refazendo a mesma consulta). TTL
// curto (bem mais curto que HEAVY_QUERY_CACHE_MS) só pra cobrir o intervalo entre syncs sem
// segurar dado errado por muito tempo se algo mudar fora do sync (ex: admin cadastra loja nova).
export const FILTER_LIST_CACHE_MS = 5 * 60 * 1000;

export async function getB2BClienteNomes(): Promise<Set<string>> {
  if (b2bClientesCache && b2bClientesCache.expiresAt > Date.now()) return b2bClientesCache.set;
  const rows = await prisma.sale.findMany({
    where: { tabelaPreco: "Tabela atacado", clienteNome: { not: null } },
    select: { clienteNome: true },
    distinct: ["clienteNome"],
  });
  const set = new Set(rows.map((r) => r.clienteNome as string));

  // Achado real em 2026-09-30: NITHI COMERCIO DE ROUPAS LTDA e PROS COMERCIO DE ROUPAS LTDA (155
  // peças juntas) nunca tiveram UMA venda sequer batendo exato com "Tabela atacado" (sempre preço
  // negociado fora da tolerância de R$1) — ficavam de fora do set acima e vazavam como varejo em
  // qualquer tela que filtra por Tabela de Preço. CNPJ (pessoa jurídica, campo cpfCnpj em
  // ClienteCadastro) é sinal direto de revendedor/atacado, independente de já ter batido preço
  // alguma vez. Join por nome normalizado (ClienteCadastro é sincronizado de /clientes, um
  // endpoint diferente de /vendaspdv e /faturas, então a grafia pode variar) mas devolve o
  // clienteNome CRU do próprio Sale — mantém o set 100% consistente com o que os ~10 lugares que
  // consomem essa função já esperam (match exato contra Sale.clienteNome).
  const cnpjRows = await prisma.$queryRaw<{ nome: string }[]>`
    SELECT DISTINCT s."clienteNome" AS nome
    FROM "Sale" s
    JOIN "ClienteCadastro" c ON UPPER(TRIM(c.nome)) = UPPER(TRIM(s."clienteNome"))
    WHERE s."clienteNome" IS NOT NULL
      AND c."cpfCnpj" IS NOT NULL
      AND length(regexp_replace(c."cpfCnpj", '[^0-9]', '', 'g')) = 14
  `;
  for (const r of cnpjRows) set.add(r.nome);

  b2bClientesCache = { set, expiresAt: Date.now() + B2B_CLIENTES_CACHE_MS };
  return set;
}

export type ChannelSource = "TABELA_PRECO" | "HISTORICO_CLIENTE" | "DESCONHECIDO";
export type ChannelClassification =
  | { channel: "B2B"; source: "TABELA_PRECO" | "HISTORICO_CLIENTE" }
  | { channel: "B2C"; source: "TABELA_PRECO" }
  | { channel: "DESCONHECIDO"; source: "DESCONHECIDO" };

// Função única de classificação de canal — hierarquia de confiança (do mais confiável pro menos):
//   1. tabelaPreco da própria venda (inferida batendo preço pago x catálogo, ver
//      connectors/tabela-preco.ts) — se bateu com "Tabela atacado", é B2B; se bateu com qualquer
//      outra tabela real (varejo, promoção, etc), é B2C. Fonte mais confiável porque é específica
//      DESSA venda, não um histórico do cliente que pode ter mudado de comportamento.
//   2. Histórico do cliente (getB2BClienteNomes — já inclui tanto "já comprou batendo exato com
//      Tabela atacado alguma vez" quanto "é CNPJ/pessoa jurídica cadastrada") — só entra quando a
//      venda em si não tem tabelaPreco (preço negociado que não bateu com nenhuma tabela do
//      catálogo, comum em pedido de atacado). Nunca sobrescreve uma tabelaPreco explícita.
//   3. DESCONHECIDO — sem tabelaPreco e cliente sem nenhum sinal de B2B. Era silenciosamente
//      tratado como B2C em todo filtro existente (canalWhere/saleWhere) — ver comentário em
//      canalWhere sobre por quê (histórico grande demais de dado null pra reclassificar tudo como
//      "desconhecido" sem quebrar métrica já validada). Esta função EXPÕE esse terceiro estado
//      (pedido do Rodrigo em 2026-10-01: não mascarar "sem dado" como B2C) — usada por
//      getDataQualitySummary() e por quem precisa saber a origem da classificação, não só o
//      canal. Único lugar que decide essa regra — qualquer nova tela/métrica de canal deve
//      chamar esta função (ou canalWhere, pro caso de filtro em SQL) em vez de reimplementar o
//      if/else.
export function classifySaleChannel(
  tabelaPreco: string | null,
  clienteNome: string | null,
  b2bClientes: Set<string>
): ChannelClassification {
  if (tabelaPreco === "Tabela atacado") return { channel: "B2B", source: "TABELA_PRECO" };
  if (tabelaPreco !== null) return { channel: "B2C", source: "TABELA_PRECO" };
  if (clienteNome && b2bClientes.has(clienteNome)) return { channel: "B2B", source: "HISTORICO_CLIENTE" };
  return { channel: "DESCONHECIDO", source: "DESCONHECIDO" };
}

export async function canalWhere(canal: Canal): Promise<Prisma.SaleWhereInput> {
  if (canal === "todos") return {};
  const b2bClientes = [...(await getB2BClienteNomes())];
  if (canal === "b2b") {
    // Cliente já classificado como atacado (getB2BClienteNomes) só entra como fallback quando
    // ESSA venda específica não tem tabelaPreco inferida (null) — preço negociado que não bate com
    // nenhuma tabela do catálogo (achado real: Guarderia, 2026-09-01). Nunca sobrescreve uma venda
    // já classificada com confiança como outra tabela (ex: "Tabela varejo") — um cliente atacado
    // também pode comprar no varejo, e essa venda específica não devia virar atacado só pelo
    // histórico do cliente. Validado em 2026-09-25 contra o Excel real do Rodrigo: pura +
    // excedente-null bate 98.3% com a receita real de "Tabela atacado" (vs 76.7% só com pura).
    return {
      OR: [
        { tabelaPreco: "Tabela atacado" },
        { AND: [{ tabelaPreco: null }, { clienteNome: { in: b2bClientes } }] },
      ],
    };
  }
  // "not: X" no Prisma exclui null (vira "<>" puro no SQL) — precisa do OR explícito com null,
  // senão toda venda sem tabelaPreco inferida (boa parte da base) sumia do B2C. Achado testando
  // contra dado real: sem isso, b2b + b2c não batia com "todos" (2731 vs 1667 unidades).
  //
  // Nota (2026-10-01): isso é o pushdown SQL da MESMA regra de classifySaleChannel (acima), com
  // uma diferença deliberada — aqui, DESCONHECIDO (sem tabelaPreco, cliente sem histórico de B2B)
  // cai dentro de "b2c" por compatibilidade com toda métrica já validada que usa canal="b2c". Pra
  // enxergar DESCONHECIDO separado de B2C de verdade, use classifySaleChannel() linha a linha ou
  // getDataQualitySummary().vendasSemClassificacao.
  return {
    AND: [
      { OR: [{ tabelaPreco: { not: "Tabela atacado" } }, { tabelaPreco: null }] },
      // Espelha a regra do b2b acima: só exclui do B2C por causa do cliente quando a venda não tem
      // tabelaPreco própria (null) — venda com tabelaPreco explícita não-atacado (ex: varejo) fica
      // em B2C mesmo vindo de um cliente que também compra atacado.
      { OR: [{ tabelaPreco: { not: null } }, { clienteNome: null }, { clienteNome: { notIn: b2bClientes } }] },
    ],
  };
}

export function dimensionKey(dimension: Dimension, row: { grupo?: string; produto?: string; tamanho?: string | null; colecao?: string | null }) {
  const v = dimension === "grupo" ? row.grupo : dimension === "produto" ? row.produto : dimension === "tamanho" ? row.tamanho : row.colecao;
  return v && v.trim() ? v : "—";
}

// Última sync de estoque concluída com sucesso — pras integrações externas (MCP/GPT) saberem a
// defasagem real do dado, já que o sync roda ~5x/dia (crons em vercel.json), não em tempo real.
export async function getLastEstoqueSyncTime(): Promise<string | null> {
  const last = await prisma.syncLog.findFirst({
    where: { source: "STOCK", status: "SUCCESS" },
    orderBy: { finishedAt: "desc" },
  });
  return last?.finishedAt ? last.finishedAt.toISOString() : null;
}

// StockSnapshot tem 1 linha por storeId+cod (upsert no sync mantém sempre atualizada, ver
// upsertStockSnapshots) — não tem mais duplicata histórica pra dedupar aqui.
export async function latestStockSnapshots(filters: Pick<DashboardFilters, "storeIds" | "grupoIn" | "tamanhoIn" | "colecaoIn">) {
  return prisma.stockSnapshot.findMany({
    where: stockWhere(filters),
    select: {
      storeId: true,
      cod: true,
      grupo: true,
      produto: true,
      tamanho: true,
      colecao: true,
      quantidadeDisponivel: true,
      estoqueMinimo: true,
      valorCusto: true,
    },
  });
}

export function sortTamanhos(tamanhos: string[]) {
  return tamanhos.sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
    return a.localeCompare(b);
  });
}

export type StoreFilterOption = { id: string; name: string };

// Até 2026-11-16, juntava lojas com o mesmo displayGroup (CD + ATACADO) numa única opção de
// filtro. Revertido a pedido explícito do Rodrigo (2026-11-17): ele quer escolher Site e Atacado
// separadamente no filtro, pra sempre saber qual dos dois está vendo — cada Store vira sua
// própria opção, sem agrupar por displayGroup nunca mais aqui. displayGroup continua existindo no
// schema e sendo usado por `getPosicoesEstoque`/Distribuição de Estoque, que trata CD/Site como
// 1 posição só por decisão de produto deliberada e SEPARADA desta mudança (não afetada aqui).
// Store.name do CD é literalmente "TVB Site e Atacado" (mesmo texto do displayGroup) — confuso
// agora que aparece como opção própria, soando como se cobrisse os dois; por isso o rótulo vira
// "TVB Site" só pra essa opção (code "CD"), sem tocar no dado real no banco.
export function groupStoresForFilter(
  stores: { id: string; name: string; code: string; displayGroup: string | null }[]
): StoreFilterOption[] {
  return stores
    .map((s) => ({ id: s.id, name: s.code === "CD" ? "TVB Site" : s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Resolve um nome de loja/filial em texto livre (ex: "Rio Sul", "site e atacado") pro(s)
// storeId(s) correspondente(s) — usado pelas integrações externas (MCP do Claude, Actions do
// ChatGPT) pra permitir quebrar consulta por filial sem o chamador precisar saber o id interno.
// undefined = não filtrou (nome vazio/não informado); null = nome dado não bateu com loja
// nenhuma (chamador deve avisar e sugerir os nomes válidos, não seguir sem filtro).
export async function resolveLojaNome(loja: string | undefined | null): Promise<string[] | null | undefined> {
  if (!loja || !loja.trim()) return undefined;
  const stores = await getStores();
  const alvo = loja.trim().toLowerCase();
  const match = stores.find((s) => s.name.toLowerCase().includes(alvo));
  if (!match) return null;
  return match.id.split("|");
}

// allowedStoreIds: restrição por usuário (ver getStoreRestriction) — quando presente, nem
// aparece como opção pra escolher, não é só um filtro que já vem pré-marcado.
export async function getStores(allowedStoreIds?: string[]): Promise<StoreFilterOption[]> {
  return cacheAsync(`filtro-stores:${JSON.stringify(allowedStoreIds ?? null)}`, FILTER_LIST_CACHE_MS, async () => {
    const stores = await prisma.store.findMany({
      where: { sellsProducts: true, ...(allowedStoreIds ? { id: { in: allowedStoreIds } } : {}) },
      orderBy: { name: "asc" },
    });
    return groupStoresForFilter(stores);
  });
}

// Todos os armazenadores, incluindo os que não são loja de venda (Defeito, Bonificação,
// Lixeira, Marketing/Produção) — usado no filtro da aba Estoque Atual.
export async function getAllStores(allowedStoreIds?: string[]): Promise<StoreFilterOption[]> {
  return cacheAsync(`filtro-all-stores:${JSON.stringify(allowedStoreIds ?? null)}`, FILTER_LIST_CACHE_MS, async () => {
    const stores = await prisma.store.findMany({
      where: allowedStoreIds ? { id: { in: allowedStoreIds } } : undefined,
      orderBy: { name: "asc" },
    });
    return groupStoresForFilter(stores);
  });
}

// Lojas "cruas" (sem agrupar CD+ATACADO) — usado na tela de estoque mínimo, onde a regra
// precisa mirar o armazenador de verdade, não a opção agrupada do filtro.
export async function getRawStores() {
  return prisma.store.findMany({ orderBy: { name: "asc" } });
}

// ---------------------------------------------------------------------------
// POSIÇÕES DE ESTOQUE REAIS (loja de varejo vs. CD/Site) — fonte única
// ---------------------------------------------------------------------------
// Criado em 2026-11-11 pra generalizar a allowlist hardcoded CODES_LOJAS_VAREJO que vivia dentro
// de distribuicao-estoque.ts ("Leblon", "Rio Sul", "Barra"), sem herdar o bug que ela existia pra
// contornar: `sellsProducts: true` NÃO significa "é loja de verdade" — o banco real tem
// "Uniformes", "Matérias-primas" e "Produtos acabados" com sellsProducts=true só porque o nome
// deles não bate com o regex NAO_VENDE de armazenadores.ts (ver comentário lá; mesma classe de bug
// do primaryStoreId do "Conserto").
//
// A regra aqui NÃO é um regex de nome (seria o mesmo tipo de armadilha, só com outra lista de
// palavras). É um AND de três sinais, sendo o segundo o que realmente decide:
//   1. sellsProducts = true  (exclui Defeito/Lixeira/Bonificação/Matriz/Conserto/Extraviados);
//   2. tem venda REAL registrada (Sale) — checagem de DADO, não de nome. Validado no banco de dev
//      em 2026-11-11: os 3 armazéns-impostores (Uniformes, Matérias-primas, Produtos acabados)
//      têm ZERO linha em Sale, enquanto as 3 lojas reais têm 2.4k–19k. Loja de varejo é uma
//      posição que VENDE; armazém de insumo nunca vende, por definição.
//   3. não faz parte do displayGroup do CD/Site (essa é uma posição própria, ver abaixo).
// O regex de nome continua existindo só como rede extra (NAO_E_POSICAO_COMERCIAL) pro caso de um
// armazém de insumo aparecer com alguma venda lançada por engano — nunca como critério principal.
//
// Limitação consciente: loja de varejo RECÉM-ABERTA, ainda sem nenhuma venda, não aparece aqui
// (fica em `ignoradas`, que a tela expõe em vez de esconder). Preferimos isso a voltar ao
// comportamento antigo, em que um armazém de aviamento virava "loja" silenciosamente.
export const CD_SITE_DISPLAY_GROUP = "TVB Site e Atacado";

const NAO_E_POSICAO_COMERCIAL = /mat[ée]ria|insumo|aviamento|produtos?\s*acabados?|uniforme|amostra|mostru[áa]rio/i;

export type PosicaoEstoque = {
  // Chave estável da POSIÇÃO (não do Store): pro CD/Site são 2 storeIds (CD + ATACADO) juntos,
  // porque é uma posição de estoque única (ver displayGroup em schema.prisma / groupStoresForFilter).
  // Formato "id1|id2", mesma convenção já usada por groupStoresForFilter/parseFilters.
  posicaoId: string;
  storeIds: string[];
  nome: string;
  tipo: "loja" | "cd_site";
  // Só pro CD/Site: o storeId do armazenador "CD" especificamente, que é onde a sync grava a
  // venda do SITE (ecommerce). ATACADO (o outro store do mesmo displayGroup) recebe a venda de
  // FATURA (B2B). O ESTOQUE é uma posição só (decisão de produto: não duplicar CD/Site), mas o
  // sinal de "potencial de venda online" precisa ser só do site — somar atacado aqui faria um
  // produto de revenda parecer que tem demanda de ecommerce. Ver sync-runner.ts/getSiteAtacadoStoreIds.
  storeIdEcommerce?: string;
};

export type PosicoesEstoque = {
  lojas: PosicaoEstoque[];
  cdSite: PosicaoEstoque | null;
  // Armazéns com sellsProducts=true que foram DESCARTADOS como posição comercial, com o motivo —
  // existe pra tela poder dizer "ignorei X porque nunca vendeu" em vez de simplesmente omitir.
  ignoradas: { nome: string; motivo: string }[];
};

const VENDA_RECENTE_DIAS = 365;

// Fonte única de "quais posições de estoque entram numa comparação comercial". Usada pela
// inteligência de distribuição (lojas + CD/Site); qualquer tela nova que precise de "as lojas de
// verdade" deve chamar isto em vez de filtrar por sellsProducts.
export async function getPosicoesEstoque(allowedStoreIds?: string[]): Promise<PosicoesEstoque> {
  const stores = await prisma.store.findMany({
    where: { sellsProducts: true, ...(allowedStoreIds && allowedStoreIds.length > 0 ? { id: { in: allowedStoreIds } } : {}) },
    orderBy: { name: "asc" },
  });

  const desde = new Date(Date.now() - VENDA_RECENTE_DIAS * 86_400_000);
  const comVenda = await prisma.sale.groupBy({
    by: ["storeId"],
    where: { status: { not: "Cancelada" }, storeId: { in: stores.map((s) => s.id) }, saleDate: { gte: desde } },
    _count: { _all: true },
  });
  const vendeuPorStore = new Map(comVenda.map((v) => [v.storeId, v._count._all]));

  const lojas: PosicaoEstoque[] = [];
  const ignoradas: { nome: string; motivo: string }[] = [];
  const cdSiteStores: typeof stores = [];

  for (const s of stores) {
    if (s.displayGroup === CD_SITE_DISPLAY_GROUP) {
      cdSiteStores.push(s);
      continue;
    }
    if (NAO_E_POSICAO_COMERCIAL.test(s.name) || NAO_E_POSICAO_COMERCIAL.test(s.code)) {
      ignoradas.push({ nome: s.name, motivo: "armazém de insumo/uniforme, não é posição de venda" });
      continue;
    }
    if (!vendeuPorStore.has(s.id)) {
      ignoradas.push({ nome: s.name, motivo: `nenhuma venda nos últimos ${VENDA_RECENTE_DIAS} dias` });
      continue;
    }
    lojas.push({ posicaoId: s.id, storeIds: [s.id], nome: s.name, tipo: "loja" });
  }

  const cdSite: PosicaoEstoque | null =
    cdSiteStores.length > 0
      ? {
          posicaoId: cdSiteStores
            .map((s) => s.id)
            .sort()
            .join("|"),
          storeIds: cdSiteStores.map((s) => s.id),
          nome: CD_SITE_DISPLAY_GROUP,
          tipo: "cd_site",
          storeIdEcommerce: cdSiteStores.find((s) => s.code === "CD")?.id,
        }
      : null;

  return { lojas, cdSite, ignoradas };
}

// Açúcar pra quem só quer as lojas de varejo reais (sem o CD/Site) — ex: telas que comparam
// loja-com-loja. Mesmo critério de getPosicoesEstoque, uma fonte só.
export async function getLojasVarejoReais(allowedStoreIds?: string[]): Promise<PosicaoEstoque[]> {
  return (await getPosicoesEstoque(allowedStoreIds)).lojas;
}

// IDs dos 2 armazenadores por trás de "TVB Site e Atacado" (CD + ATACADO) — usado em toda função
// que precisa achar venda de atacado (canalWhere("b2b")) por baixo do token cd-atacado. Achado
// em 2026-09-23: até então venda/devolução de atacado (faturas) e venda de site ficavam TODAS
// gravadas na loja CD; corrigido a sync pra separar por loja de verdade (ver sync-runner.ts). As
// funções de Atacado (getAtacadoVendas etc) e getClienteRetencaoPorMes ficaram hardcoded só em
// "storeId: cdStore.id" de uma época em que isso bastava — agora precisam olhar as 2 lojas juntas
// (a definição de "é atacado" continua sendo canalWhere("b2b"), não a loja em si — a loja só
// limita o universo de busca pro canal que pode ter atacado).
export async function getSiteAtacadoStoreIds(): Promise<string[]> {
  const stores = await prisma.store.findMany({ where: { code: { in: ["CD", "ATACADO"] } } });
  return stores.map((s) => s.id);
}

// Listas completas (não filtradas entre si) pra montar os dropdowns da tela de Estoque Mínimo —
// Rodrigo quer preencher via Tab, então nenhum campo pode ficar vazio/desabilitado esperando
// outro ser escolhido primeiro.
export async function getDistinctColecoes() {
  return cacheAsync("filtro-colecoes", FILTER_LIST_CACHE_MS, async () => {
    const rows = await prisma.stockSnapshot.findMany({
      distinct: ["colecao"],
      select: { colecao: true },
      where: { colecao: { not: null } },
    });
    return rows.map((r) => r.colecao as string).sort();
  });
}

// Filtro de Tamanho na aba Estoque x Vendas — pedido do Rodrigo em 2026-09-01.
export async function getDistinctTamanhos() {
  const rows = await prisma.stockSnapshot.findMany({
    distinct: ["tamanho"],
    select: { tamanho: true },
    where: { tamanho: { not: null } },
  });
  return sortTamanhos(rows.map((r) => r.tamanho as string));
}

export async function getDistinctGrupos() {
  const rows = await prisma.stockSnapshot.findMany({
    distinct: ["grupo"],
    select: { grupo: true },
    where: { grupo: { not: "(sem grupo)" } },
  });
  return rows.map((r) => r.grupo).sort();
}

// Tamanhos que cada grupo realmente tem (camisa não tem 42, Classic não tem G/UNICO, etc) —
// usado pra filtrar o dropdown de Tamanho conforme o Grupo escolhido, na tela de Estoque Mínimo.
export async function getTamanhosPorGrupo() {
  const rows = await prisma.stockSnapshot.findMany({
    distinct: ["grupo", "tamanho"],
    select: { grupo: true, tamanho: true },
    where: { tamanho: { not: null }, grupo: { not: "(sem grupo)" } },
  });
  const map = new Map<string, string[]>();
  for (const r of rows) {
    const list = map.get(r.grupo) ?? [];
    list.push(r.tamanho as string);
    map.set(r.grupo, list);
  }
  for (const list of map.values()) list.sort();
  return Object.fromEntries(map);
}

// allowedMarcas: restrição por usuário (ver getMarcaRestriction em lib/permissions.ts) —
// mesmo padrão de getStores(allowedStoreIds), trava de verdade (nem aparece como opção).
export async function getMarcas(allowedMarcas?: string[]) {
  return cacheAsync(`filtro-marcas:${JSON.stringify(allowedMarcas ?? null)}`, FILTER_LIST_CACHE_MS, async () => {
    const rows = await prisma.sale.findMany({
      distinct: ["marca"],
      select: { marca: true },
      where: { marca: { not: null, ...(allowedMarcas ? { in: allowedMarcas } : {}) } },
    });
    return rows.map((r) => r.marca as string).sort();
  });
}

export async function getTabelasPreco(allowedTabelasPreco?: string[]) {
  return cacheAsync(`filtro-tabelas-preco:${JSON.stringify(allowedTabelasPreco ?? null)}`, FILTER_LIST_CACHE_MS, async () => {
    const rows = await prisma.sale.findMany({
      distinct: ["tabelaPreco"],
      select: { tabelaPreco: true },
      where: { tabelaPreco: { not: null, ...(allowedTabelasPreco ? { in: allowedTabelasPreco } : {}) } },
    });
    return rows.map((r) => r.tabelaPreco as string).sort();
  });
}

// Uma linha por fonte (Estoque, Vendas, Devoluções, Produção, Brinde), sempre a mais recente
// dela — antes pegava só as últimas 4 linhas no total, e como cada sync grava 5 linhas quase
// juntas, sempre cortava uma fonte fora (Estoque, por ser a primeira gravada no lote).
export async function getLastSyncs() {
  return prisma.syncLog.findMany({
    orderBy: { startedAt: "desc" },
    distinct: ["source"],
  });
}

export type ResumoFonteSync = {
  source: string;
  totalTentativas: number;
  totalFalhas: number;
  taxaSucessoPct: number | null;
  duracaoMediaMs: number | null;
};

export type HistoricoSync = {
  diasJanela: number;
  porFonte: ResumoFonteSync[];
  falhasRecentes: { source: string; startedAt: Date; finishedAt: Date | null; message: string | null }[];
  // Total real de falhas na janela, ANTES do .slice(0, 50) de falhasRecentes — achado da auditoria
  // "evolução completa" (2026-12): sem isso, uma fonte com mais de 50 falhas na janela mostrava o
  // badge "50" sem indicar que o total real era maior (truncamento sem aviso, contra o princípio
  // "nunca escondido sem avisar" desta sessão). totalFalhasNaJanela > falhasRecentes.length é o
  // sinal de truncamento pra UI.
  totalFalhasNaJanela: number;
};

// Tela própria de histórico de sync (missão "evolução completa do Radar", Pilar I, item #7 da
// matriz de priorização) — a Visão Geral/sync-status-indicator.tsx só mostram a ÚLTIMA tentativa
// de cada fonte (getLastSyncs acima); isso aqui agrega uma JANELA de dias, pra enxergar tendência
// (fonte que falha direto vs. falha isolada) sem precisar abrir o banco. Puramente leitura de
// SyncLog já existente — nenhuma tabela nova, nenhum cálculo de sync-runner.ts duplicado aqui.
export async function getHistoricoSync(diasJanela = 14): Promise<HistoricoSync> {
  const desde = new Date(Date.now() - diasJanela * 86_400_000);
  const logs = await prisma.syncLog.findMany({
    where: { startedAt: { gte: desde } },
    select: { source: true, status: true, startedAt: true, finishedAt: true, message: true },
    orderBy: { startedAt: "desc" },
  });

  const porFonteMap = new Map<string, { tentativas: number; falhas: number; duracoes: number[] }>();
  for (const log of logs) {
    const acc = porFonteMap.get(log.source) ?? { tentativas: 0, falhas: 0, duracoes: [] };
    acc.tentativas += 1;
    if (log.status === "FAILED") acc.falhas += 1;
    // Math.max(0, ...): achado real (2026-12) — tentativas que falham em poucos ms (ex: erro de
    // validação antes de qualquer operação real) às vezes têm finishedAt uns ms ANTES de
    // startedAt (artefato de como sync-runner.ts captura os 2 timestamps no caminho de falha
    // rápida, fora do escopo desta tela) — sem o clamp, a duração média ficava negativa, o que
    // não existe de verdade (duração nunca é negativa, só muito próxima de 0).
    if (log.finishedAt) acc.duracoes.push(Math.max(0, log.finishedAt.getTime() - log.startedAt.getTime()));
    porFonteMap.set(log.source, acc);
  }

  const porFonte: ResumoFonteSync[] = [...porFonteMap.entries()]
    .map(([source, acc]) => ({
      source,
      totalTentativas: acc.tentativas,
      totalFalhas: acc.falhas,
      taxaSucessoPct: acc.tentativas > 0 ? ((acc.tentativas - acc.falhas) / acc.tentativas) * 100 : null,
      duracaoMediaMs: acc.duracoes.length > 0 ? acc.duracoes.reduce((s, d) => s + d, 0) / acc.duracoes.length : null,
    }))
    .sort((a, b) => b.totalFalhas - a.totalFalhas);

  const todasFalhas = logs.filter((l) => l.status === "FAILED");
  const falhasRecentes = todasFalhas
    .slice(0, 50)
    .map((l) => ({ source: l.source, startedAt: l.startedAt, finishedAt: l.finishedAt, message: l.message }));

  return { diasJanela, porFonte, falhasRecentes, totalFalhasNaJanela: todasFalhas.length };
}

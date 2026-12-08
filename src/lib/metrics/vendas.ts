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
import { getCmvPorGrupo } from "./custo";


export async function getKpiSummary(filters: DashboardFilters) {
  const [salesAgg, stockAgg, returnsAgg] = await Promise.all([
    prisma.sale.aggregate({
      where: saleWhere(filters),
      _sum: { quantidade: true, valorTotalLiquido: true },
    }),
    prisma.stockSnapshot.aggregate({
      where: stockWhere(filters),
      _sum: { quantidadeDisponivel: true },
    }),
    prisma.return.aggregate({
      where: returnWhere(filters),
      _sum: { quantidade: true, valorTotal: true },
    }),
  ]);

  return {
    unitsSold: salesAgg._sum.quantidade ?? 0,
    revenue: salesAgg._sum.valorTotalLiquido ?? 0,
    currentStock: stockAgg._sum.quantidadeDisponivel ?? 0,
    unitsReturned: returnsAgg._sum.quantidade ?? 0,
    valueReturned: returnsAgg._sum.valorTotal ?? 0,
  };
}

// KPIs pra Lâmina Mensal: além de unidades/receita, conta pedidos distintos (pra ticket
// médio = receita líquida / nº de pedidos, não / peças) e separa por canal B2B/B2C.
// Devolução é sempre B2C (confirmado pelo Rodrigo em 2026-08-21, não precisa segmentar por
// tabelaPreco) — então em "todos" e "b2c" o valor devolvido do período inteiro é aplicado
// normalmente; em "b2b" não há devolução nenhuma (líquida = bruta).
export async function getMonthlySnapshotKpi(filters: DashboardFilters, canal: Canal = "todos") {
  const where: Prisma.SaleWhereInput = { AND: [saleWhere(filters), await canalWhere(canal)] };
  const [salesAgg, orderRows, returnsAgg] = await Promise.all([
    prisma.sale.aggregate({ where, _sum: { quantidade: true, valorTotalLiquido: true } }),
    prisma.sale.groupBy({ by: ["storeId", "dapicVendaId"], where }),
    canal === "b2b"
      ? Promise.resolve({ _sum: { quantidade: 0, valorTotal: 0 } })
      : prisma.return.aggregate({ where: returnWhere(filters), _sum: { quantidade: true, valorTotal: true } }),
  ]);

  return {
    unitsBruta: salesAgg._sum.quantidade ?? 0,
    revenueBruta: salesAgg._sum.valorTotalLiquido ?? 0,
    orderCount: orderRows.length,
    unitsReturned: returnsAgg._sum.quantidade ?? 0,
    valueReturned: returnsAgg._sum.valorTotal ?? 0,
  };
}

// Vendas agrupadas por dia (horário de Brasília) dentro do período filtrado — usado pro
// gráfico de tendência da Visão Geral. Agrupar por dia em SQL é mais simples que em JS aqui
// porque saleDate é timestamp; usa AT TIME ZONE pra não cair no dia errado perto da meia-noite
// (mesmo cuidado de fuso já documentado em filters.ts).
// Líquido de devolução (desconta por dia) desde 2026-09-09 — era a única exceção bruta que
// sobrava no dashboard (Rodrigo achou receita de ontem do Barra "errada": R$2200 aqui vs
// R$1853 líquido, diferença batendo exato com 1 devolução do dia). getSalesByDayPerStore já
// era líquido, esse aqui tinha ficado pra trás.
export async function getSalesByDay(filters: DashboardFilters) {
  const [salesRows, returnRows] = await Promise.all([
    prisma.$queryRaw<{ day: Date; units: bigint; revenue: number }[]>`
      SELECT
        (("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS day,
        SUM("quantidade") AS units,
        SUM("valorTotalLiquido") AS revenue
      FROM "Sale"
      WHERE "status" != 'Cancelada'
        AND "saleDate" >= ${filters.from}
        AND "saleDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
        ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
      GROUP BY day
      ORDER BY day ASC
    `,
    // Return não tem marca/tabelaPreco populado de forma confiável (mesma limitação de
    // returnWhere() no resto do dashboard) — desconta por loja/grupo/data/coleção (coleção com
    // passthrough de null, mesmo motivo do returnWhere()).
    prisma.$queryRaw<{ day: Date; units: bigint; value: number }[]>`
      SELECT
        (("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS day,
        SUM("quantidade") AS units,
        SUM("valorTotal") AS value
      FROM "Return"
      WHERE "status" != 'Cancelada'
        AND "returnDate" >= ${filters.from}
        AND "returnDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND ("colecao" = ANY(${filters.colecaoIn}) OR "colecao" IS NULL)` : Prisma.empty}
      GROUP BY day
      ORDER BY day ASC
    `,
  ]);

  // O SQL acima já resolveu o dia certo em horário de Brasília e devolveu como DATE — o driver
  // do Postgres traz DATE como Date em meia-noite UTC. Reformatar essa data usando timeZone
  // America/Sao_Paulo aqui jogaria pro dia anterior (meia-noite UTC = 21h do dia anterior em
  // Brasília), o mesmo tipo de bug de fuso já visto nesse projeto — por isso lê direto em UTC.
  const byDay = new Map<string, { unitsSold: number; revenue: number }>();
  for (const r of salesRows) {
    const day = new Date(r.day).toISOString().slice(0, 10);
    byDay.set(day, { unitsSold: Number(r.units), revenue: Number(r.revenue) });
  }
  for (const r of returnRows) {
    const day = new Date(r.day).toISOString().slice(0, 10);
    const cur = byDay.get(day) ?? { unitsSold: 0, revenue: 0 };
    cur.unitsSold -= Number(r.units);
    cur.revenue -= Number(r.value);
    byDay.set(day, cur);
  }

  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, v]) => ({ day, ...v }));
}

// Mesma ideia de getSalesByDay, mas quebrado por loja — pro gráfico de comparação de lojas
// da Visão Geral. Agrupa por displayGroup (ex: ATACADO + Site viram uma série só "TVB Site e
// Atacado"), igual o filtro de loja já faz, senão a mesma operação apareceria duplicada.
// Líquido (desconta devolução por dia+loja) — pedido do Rodrigo em 2026-08-31, achou que o
// "Comparativo entre lojas" da Visão Geral estava bruto (estava mesmo — só somava Sale.quantidade
// sem descontar Return, diferente do resto do dashboard que já é líquido em todo lugar).
// "marca" precisa incluir null do lado Sale (ver comentário em saleWhere(), core.ts) — achado em
// 2026-11-14: Rodrigo viu Barra/Leblon/Rio Sul negativas em 10/11; causa era venda com marca=null
// sumindo do lado Sale (sem esse OR) enquanto a devolução (nunca filtrada por marca) continuava
// inteira. Esta função não usa saleWhere() (é $queryRaw puro), por isso repete o OR aqui também.
export async function getSalesByDayPerStore(filters: DashboardFilters) {
  const [salesRows, returnRows] = await Promise.all([
    prisma.$queryRaw<{ day: Date; storeId: string; units: bigint }[]>`
      SELECT
        (("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS day,
        "storeId",
        SUM("quantidade") AS units
      FROM "Sale"
      WHERE "status" != 'Cancelada'
        AND "saleDate" >= ${filters.from}
        AND "saleDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
        ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
      GROUP BY day, "storeId"
      ORDER BY day ASC
    `,
    // Return não tem marca/tabelaPreco populado de forma confiável (mesmo motivo/limitação já
    // documentada em returnWhere()) — filtra por loja/grupo/data/coleção (coleção com passthrough
    // de null, mesmo motivo do returnWhere()).
    prisma.$queryRaw<{ day: Date; storeId: string; units: bigint }[]>`
      SELECT
        (("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS day,
        "storeId",
        SUM("quantidade") AS units
      FROM "Return"
      WHERE "status" != 'Cancelada'
        AND "returnDate" >= ${filters.from}
        AND "returnDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND ("colecao" = ANY(${filters.colecaoIn}) OR "colecao" IS NULL)` : Prisma.empty}
      GROUP BY day, "storeId"
      ORDER BY day ASC
    `,
  ]);

  // Até 2026-11-17 somava CD+Atacado numa série só via displayGroup — revertido a pedido do
  // Rodrigo (2026-11-17), mesma convenção de groupStoresForFilter/core.ts.
  const stores = await prisma.store.findMany({ where: { sellsProducts: true } });
  const seriesNameByStoreId = new Map(stores.map((s) => [s.id, s.code === "CD" ? "TVB Site" : s.name]));

  const byDay = new Map<string, Record<string, number>>();
  const seriesNames = new Set<string>();
  for (const r of salesRows) {
    const seriesName = seriesNameByStoreId.get(r.storeId);
    if (!seriesName) continue; // loja que não vende (armazém/CD) não deveria ter Sale, ignora por segurança
    const day = new Date(r.day).toISOString().slice(0, 10);
    seriesNames.add(seriesName);
    const dayRow = byDay.get(day) ?? {};
    dayRow[seriesName] = (dayRow[seriesName] ?? 0) + Number(r.units);
    byDay.set(day, dayRow);
  }
  for (const r of returnRows) {
    const seriesName = seriesNameByStoreId.get(r.storeId);
    if (!seriesName) continue;
    const day = new Date(r.day).toISOString().slice(0, 10);
    const dayRow = byDay.get(day) ?? {};
    dayRow[seriesName] = (dayRow[seriesName] ?? 0) - Number(r.units);
    byDay.set(day, dayRow);
  }

  const series = [...seriesNames].sort();
  const data = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, values]) => ({ day, ...values }));

  return { data, series };
}

// "Hora de compra por loja" — pedido do Rodrigo em 2026-10-15, mesmo gráfico de linha de
// getSalesByDayPerStore (StoreCompareChart), só que o eixo X é hora do dia (0h-23h, somada o
// período inteiro do filtro) em vez de dia a dia — pra ver se uma loja vende mais de manhã e
// outra de tarde, por exemplo. Respeita os mesmos filtros da tela (inclusive grupo/família, se
// escolhido). Bruto (sem desconto de devolução): "a que hora a pessoa compra" é sobre o momento
// da venda em si, devolução não tem uma "hora de compra" própria pra descontar daqui.
export async function getSalesByHourPerStore(filters: DashboardFilters) {
  const salesRows = await prisma.$queryRaw<{ hora: number; storeId: string; units: bigint }[]>`
    SELECT
      EXTRACT(HOUR FROM (("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo'))::int AS hora,
      "storeId",
      SUM("quantidade") AS units
    FROM "Sale"
    WHERE "status" != 'Cancelada'
      AND "saleDate" >= ${filters.from}
      AND "saleDate" <= ${filters.to}
      ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
      ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
      ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
      ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
      ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
    GROUP BY hora, "storeId"
    ORDER BY hora ASC
  `;

  // Até 2026-11-17 somava CD+Atacado numa série só via displayGroup — revertido a pedido do
  // Rodrigo (2026-11-17), mesma convenção de groupStoresForFilter/core.ts.
  const stores = await prisma.store.findMany({ where: { sellsProducts: true } });
  const seriesNameByStoreId = new Map(stores.map((s) => [s.id, s.code === "CD" ? "TVB Site" : s.name]));

  const byHora = new Map<number, Record<string, number>>();
  const seriesNames = new Set<string>();
  for (const r of salesRows) {
    const seriesName = seriesNameByStoreId.get(r.storeId);
    if (!seriesName) continue;
    seriesNames.add(seriesName);
    const horaRow = byHora.get(r.hora) ?? {};
    horaRow[seriesName] = (horaRow[seriesName] ?? 0) + Number(r.units);
    byHora.set(r.hora, horaRow);
  }

  const series = [...seriesNames].sort();
  // Sempre as 24 horas, mesmo sem venda numa hora específica (ex: loja fechada de madrugada) —
  // diferente de getSalesByDayPerStore (que só tem os dias que de fato existem no período), aqui
  // o eixo é fixo (0h-23h) pra sempre mostrar o dia completo, não só as horas com dado.
  const data = Array.from({ length: 24 }, (_, hora) => ({ hora: String(hora), ...(byHora.get(hora) ?? {}) }));

  return { data, series };
}

// Mesma ideia de getSalesByDayPerStore, mas quebrado por coleção em vez de loja — pedido do
// Rodrigo em 2026-09-14: o comparativo de coleção virar linha do tempo (StoreCompareChart), não
// só um ranking de barra do total do período. Líquido (desconta devolução por dia+coleção).
export async function getSalesByDayPerColecao(filters: DashboardFilters) {
  const [salesRows, returnRows] = await Promise.all([
    prisma.$queryRaw<{ day: Date; colecao: string | null; units: bigint }[]>`
      SELECT
        (("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS day,
        "colecao",
        SUM("quantidade") AS units
      FROM "Sale"
      WHERE "status" != 'Cancelada'
        AND "saleDate" >= ${filters.from}
        AND "saleDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
        ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
      GROUP BY day, "colecao"
      ORDER BY day ASC
    `,
    prisma.$queryRaw<{ day: Date; colecao: string | null; units: bigint }[]>`
      SELECT
        (("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS day,
        "colecao",
        SUM("quantidade") AS units
      FROM "Return"
      WHERE "status" != 'Cancelada'
        AND "returnDate" >= ${filters.from}
        AND "returnDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND ("colecao" = ANY(${filters.colecaoIn}) OR "colecao" IS NULL)` : Prisma.empty}
      GROUP BY day, "colecao"
      ORDER BY day ASC
    `,
  ]);

  const byDay = new Map<string, Record<string, number>>();
  const seriesNames = new Set<string>();
  for (const r of salesRows) {
    const seriesName = r.colecao?.trim() || "(sem coleção)";
    const day = new Date(r.day).toISOString().slice(0, 10);
    seriesNames.add(seriesName);
    const dayRow = byDay.get(day) ?? {};
    dayRow[seriesName] = (dayRow[seriesName] ?? 0) + Number(r.units);
    byDay.set(day, dayRow);
  }
  for (const r of returnRows) {
    const seriesName = r.colecao?.trim() || "(sem coleção)";
    const day = new Date(r.day).toISOString().slice(0, 10);
    const dayRow = byDay.get(day) ?? {};
    dayRow[seriesName] = (dayRow[seriesName] ?? 0) - Number(r.units);
    byDay.set(day, dayRow);
  }

  const series = [...seriesNames].sort();
  const data = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, values]) => ({ day, ...values }));

  return { data, series };
}

async function groupSalesByDimension(dimension: Dimension, where: Prisma.SaleWhereInput) {
  switch (dimension) {
    case "grupo":
      return prisma.sale.groupBy({ by: ["grupo"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "produto":
      return prisma.sale.groupBy({ by: ["produto"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "tamanho":
      return prisma.sale.groupBy({ by: ["tamanho"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "colecao":
      return prisma.sale.groupBy({ by: ["colecao"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
  }
}

export async function getSalesByDimension(filters: DashboardFilters, dimension: Dimension = "grupo", canal: Canal = "todos") {
  const where: Prisma.SaleWhereInput = canal === "todos" ? saleWhere(filters) : { AND: [saleWhere(filters), await canalWhere(canal)] };
  const rows = await groupSalesByDimension(dimension, where);
  return rows
    .map((r) => ({
      key: dimensionKey(dimension, r),
      unitsSold: r._sum.quantidade ?? 0,
      revenue: r._sum.valorTotalLiquido ?? 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);
}

async function groupSalesByStoreAndDimension(dimension: Dimension, where: Prisma.SaleWhereInput) {
  switch (dimension) {
    case "grupo":
      return prisma.sale.groupBy({ by: ["storeId", "grupo"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "produto":
      return prisma.sale.groupBy({ by: ["storeId", "produto"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "tamanho":
      return prisma.sale.groupBy({ by: ["storeId", "tamanho"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "colecao":
      return prisma.sale.groupBy({ by: ["storeId", "colecao"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
  }
}

// Vendas quebradas por loja (1 linha por loja, não uma dimensão de produto) — pedido pras
// integrações externas (MCP/GPT), que só tinham "loja" como filtro (1 de cada vez), sem jeito de
// pedir a quebra por todas as lojas numa resposta só. "dimension" opcional cruza loja × grupo/
// produto/tamanho/colecao (2026-09-09, mesmo pedido: "só total por loja, sem cruzar com produto").
// "pedidos" conta pedido distinto (storeId+dapicVendaId), igual getTopClientes — não é linha de
// item, pra ticketMedio não inflar em pedido com vários produtos.
export async function getSalesByStore(filters: DashboardFilters, canal: Canal = "todos", dimension?: Dimension) {
  const where: Prisma.SaleWhereInput = canal === "todos" ? saleWhere(filters) : { AND: [saleWhere(filters), await canalWhere(canal)] };

  const [stores, pedidosRows] = await Promise.all([
    prisma.store.findMany({ where: { sellsProducts: true } }),
    prisma.sale.groupBy({ by: ["storeId", "dapicVendaId"], where }),
  ]);
  // Até 2026-11-17 somava CD+Atacado numa "loja" só via displayGroup — revertido a pedido do
  // Rodrigo (2026-11-17), mesma convenção de groupStoresForFilter/core.ts.
  const nameById = new Map(stores.map((s) => [s.id, s.code === "CD" ? "TVB Site" : s.name]));

  const pedidosByNome = new Map<string, Set<string>>();
  for (const p of pedidosRows) {
    const nome = nameById.get(p.storeId) ?? p.storeId;
    const set = pedidosByNome.get(nome) ?? new Set<string>();
    set.add(`${p.storeId}::${p.dapicVendaId}`);
    pedidosByNome.set(nome, set);
  }

  if (dimension) {
    const rows = await groupSalesByStoreAndDimension(dimension, where);
    const byNome = new Map<string, { key: string; unidades: number; receita: number }[]>();
    for (const r of rows) {
      const nome = nameById.get(r.storeId) ?? r.storeId;
      const key = dimensionKey(dimension, r as Parameters<typeof dimensionKey>[1]);
      const arr = byNome.get(nome) ?? [];
      arr.push({ key, unidades: r._sum.quantidade ?? 0, receita: r._sum.valorTotalLiquido ?? 0 });
      byNome.set(nome, arr);
    }
    return [...byNome.entries()]
      .map(([loja, itens]) => ({
        loja,
        pedidos: pedidosByNome.get(loja)?.size ?? 0,
        itens: itens.sort((a, b) => b.receita - a.receita),
      }))
      .sort(
        (a, b) => b.itens.reduce((s, i) => s + i.receita, 0) - a.itens.reduce((s, i) => s + i.receita, 0)
      );
  }

  const rows = await prisma.sale.groupBy({ by: ["storeId"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
  const merged = new Map<string, { loja: string; unidades: number; receita: number }>();
  for (const r of rows) {
    const nome = nameById.get(r.storeId) ?? r.storeId;
    const cur = merged.get(nome) ?? { loja: nome, unidades: 0, receita: 0 };
    cur.unidades += r._sum.quantidade ?? 0;
    cur.receita += r._sum.valorTotalLiquido ?? 0;
    merged.set(nome, cur);
  }
  return [...merged.values()]
    .map((m) => {
      const pedidos = pedidosByNome.get(m.loja)?.size ?? 0;
      return { ...m, pedidos, ticketMedio: pedidos > 0 ? m.receita / pedidos : 0 };
    })
    .sort((a, b) => b.receita - a.receita);
}

// Vendas por produto, com o grupo de cada um junto — usado pra "abrir" um grupo na aba Vendas
// e ver os produtos dele, sem precisar de uma chamada nova por grupo clicado.
export async function getSalesByGrupoProduto(filters: DashboardFilters) {
  const rows = await prisma.sale.groupBy({
    by: ["grupo", "produto"],
    where: saleWhere(filters),
    _sum: { quantidade: true, valorTotalLiquido: true },
  });
  return rows
    .map((r) => ({
      grupo: r.grupo,
      produto: r.produto,
      // Chave de IDENTIDADE composta grupo+produto — nome de produto não é único entre grupos
      // (ex.: "Clássico" existe em Camisetas e em Shorts). Bug real achado em auditoria
      // 2026-11-25: usar só `r.produto` como `key` fazia qualquer consumidor que indexasse por
      // essa chave (netByReturns em core.ts, os Maps de estoque/tamanho em Top 10 Mais/Menos
      // Vendidos) misturar receita/estoque/devolução de produtos de grupos diferentes que só
      // coincidem no nome. `produto` continua exposto separado, só pra exibição.
      key: `${r.grupo}::${r.produto}`,
      unitsSold: r._sum.quantidade ?? 0,
      revenue: r._sum.valorTotalLiquido ?? 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);
}

// Vendas por tamanho dentro de cada grupo+produto — 3º nível: grupo → produto → tamanho
export async function getSalesByGrupoProdutoTamanho(filters: DashboardFilters) {
  const rows = await prisma.sale.groupBy({
    by: ["grupo", "produto", "tamanho"],
    where: saleWhere(filters),
    _sum: { quantidade: true, valorTotalLiquido: true },
  });
  return rows.map((r) => ({
    grupo: r.grupo,
    produto: r.produto,
    key: r.tamanho ?? "—",
    unitsSold: r._sum.quantidade ?? 0,
    revenue: r._sum.valorTotalLiquido ?? 0,
  }));
}

// Devoluções por tamanho dentro de cada grupo+produto — 3º nível
export async function getReturnsByGrupoProdutoTamanho(filters: DashboardFilters) {
  const rows = await prisma.return.groupBy({
    by: ["grupo", "produto", "tamanho"],
    where: returnWhere(filters),
    _sum: { quantidade: true, valorTotal: true },
  });
  return rows.map((r) => ({
    grupo: r.grupo,
    produto: r.produto,
    key: r.tamanho ?? "—",
    unitsReturned: r._sum.quantidade ?? 0,
    value: r._sum.valorTotal ?? 0,
  }));
}

// Vendas por produto dentro de cada tamanho — expandir tamanho → produtos
export async function getSalesByTamanhoProduto(filters: DashboardFilters) {
  const rows = await prisma.sale.groupBy({
    by: ["tamanho", "produto"],
    where: saleWhere(filters),
    _sum: { quantidade: true, valorTotalLiquido: true },
  });
  return rows
    .map((r) => ({
      grupo: r.tamanho ?? "—",
      key: r.produto,
      unitsSold: r._sum.quantidade ?? 0,
      revenue: r._sum.valorTotalLiquido ?? 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);
}

// Vendas por tamanho dentro de cada produto — expandir produto → tamanhos
export async function getSalesByProdutoTamanho(filters: DashboardFilters) {
  const rows = await prisma.sale.groupBy({
    by: ["produto", "tamanho"],
    where: saleWhere(filters),
    _sum: { quantidade: true, valorTotalLiquido: true },
  });
  return rows
    .map((r) => ({
      grupo: r.produto,
      key: r.tamanho ?? "—",
      unitsSold: r._sum.quantidade ?? 0,
      revenue: r._sum.valorTotalLiquido ?? 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);
}

// Devoluções por produto dentro de cada grupo — expandir grupo → produtos
export async function getReturnsByGrupoProduto(filters: DashboardFilters) {
  const rows = await prisma.return.groupBy({
    by: ["grupo", "produto"],
    where: returnWhere(filters),
    _sum: { quantidade: true, valorTotal: true },
  });
  return rows
    .map((r) => ({
      grupo: r.grupo,
      produto: r.produto,
      // Mesma correção de key composta de getSalesByGrupoProduto (ver comentário lá) — precisa
      // casar exatamente com o `key` de getSalesByGrupoProduto pra netByReturns (core.ts) netar
      // a devolução do produto certo, não de qualquer produto com o mesmo nome em outro grupo.
      key: `${r.grupo}::${r.produto}`,
      unitsReturned: r._sum.quantidade ?? 0,
      value: r._sum.valorTotal ?? 0,
    }))
    .sort((a, b) => b.unitsReturned - a.unitsReturned);
}

// Devoluções por produto dentro de cada tamanho — expandir tamanho → produtos
export async function getReturnsByTamanhoProduto(filters: DashboardFilters) {
  const rows = await prisma.return.groupBy({
    by: ["tamanho", "produto"],
    where: returnWhere(filters),
    _sum: { quantidade: true, valorTotal: true },
  });
  return rows
    .map((r) => ({
      grupo: r.tamanho ?? "—",
      key: r.produto,
      unitsReturned: r._sum.quantidade ?? 0,
      value: r._sum.valorTotal ?? 0,
    }))
    .sort((a, b) => b.unitsReturned - a.unitsReturned);
}

// Devoluções por tamanho dentro de cada produto — expandir produto → tamanhos
export async function getReturnsByProdutoTamanho(filters: DashboardFilters) {
  const rows = await prisma.return.groupBy({
    by: ["produto", "tamanho"],
    where: returnWhere(filters),
    _sum: { quantidade: true, valorTotal: true },
  });
  return rows
    .map((r) => ({
      grupo: r.produto,
      key: r.tamanho ?? "—",
      unitsReturned: r._sum.quantidade ?? 0,
      value: r._sum.valorTotal ?? 0,
    }))
    .sort((a, b) => b.unitsReturned - a.unitsReturned);
}

function giftWhere(filters: DashboardFilters): Prisma.GiftWhereInput {
  return {
    giftDate: { gte: filters.from, lte: filters.to },
    ...(filters.storeIds !== undefined ? { storeId: { in: filters.storeIds } } : {}),
    // Correção 2026-12-07 (varredura sistemática pelo padrão descoberto na auditoria "evolução
    // completa"): marca estrita, sem o OR-com-null que saleWhere() exige.
    ...(filters.marcas !== undefined ? { OR: [{ marca: { in: filters.marcas } }, { marca: null }] } : {}),
    ...(filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {}),
  };
}

async function groupGiftsByDimension(dimension: Dimension, where: Prisma.GiftWhereInput) {
  switch (dimension) {
    case "grupo":
      return prisma.gift.groupBy({ by: ["grupo"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "produto":
      return prisma.gift.groupBy({ by: ["produto"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "tamanho":
      return prisma.gift.groupBy({ by: ["tamanho"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
    case "colecao":
      return prisma.gift.groupBy({ by: ["colecao"], where, _sum: { quantidade: true, valorTotalLiquido: true } });
  }
}

export async function getGiftsByDimension(filters: DashboardFilters, dimension: Dimension = "grupo") {
  const rows = await groupGiftsByDimension(dimension, giftWhere(filters));
  return rows
    .map((r) => ({
      key: dimensionKey(dimension, r),
      unitsSold: r._sum.quantidade ?? 0,
      revenue: r._sum.valorTotalLiquido ?? 0,
    }))
    .sort((a, b) => b.unitsSold - a.unitsSold);
}

// Mesmo padrão de getSalesByGrupoProduto — usado pra "abrir" um grupo na aba Brinde.
export async function getGiftsByGrupoProduto(filters: DashboardFilters) {
  const rows = await prisma.gift.groupBy({
    by: ["grupo", "produto"],
    where: giftWhere(filters),
    _sum: { quantidade: true, valorTotalLiquido: true },
  });
  return rows
    .map((r) => ({
      grupo: r.grupo,
      key: r.produto,
      unitsSold: r._sum.quantidade ?? 0,
      revenue: r._sum.valorTotalLiquido ?? 0,
    }))
    .sort((a, b) => b.unitsSold - a.unitsSold);
}

async function groupReturnsByDimension(dimension: Dimension, where: Prisma.ReturnWhereInput) {
  switch (dimension) {
    case "grupo":
      return prisma.return.groupBy({ by: ["grupo"], where, _sum: { quantidade: true, valorTotal: true } });
    case "produto":
      return prisma.return.groupBy({ by: ["produto"], where, _sum: { quantidade: true, valorTotal: true } });
    case "tamanho":
      return prisma.return.groupBy({ by: ["tamanho"], where, _sum: { quantidade: true, valorTotal: true } });
    case "colecao":
      // Return não tem campo colecao — retorna vazio para evitar erro de tipo.
      return [] as Awaited<ReturnType<typeof prisma.return.groupBy>>;
  }
}

export async function getReturnsByDimension(filters: DashboardFilters, dimension: Dimension = "grupo") {
  const rows = await groupReturnsByDimension(dimension, returnWhere(filters));
  return rows
    .map((r) => ({
      key: dimensionKey(dimension, r as Parameters<typeof dimensionKey>[1]),
      unitsReturned: (r._sum?.quantidade ?? 0),
      value: (r._sum?.valorTotal ?? 0),
    }))
    .sort((a, b) => b.unitsReturned - a.unitsReturned);
}

export type VariacaoGrupoStatus = "normal" | "novo" | "sem_base";
export type VariacaoGrupoRow = {
  grupo: string;
  receitaAtual: number;
  receitaAnterior: number;
  unidadesAtual: number;
  unidadesAnterior: number;
  variacaoAbsoluta: number;
  variacaoPercentual: number | null;
  status: VariacaoGrupoStatus;
  margemAtual: number | null;
  margemAnterior: number | null;
};

// Variação de receita líquida por grupo de produto vs o período IMEDIATAMENTE anterior de duração
// igual — gráfico divergente da Visão Geral (pedido do Rodrigo em 2026-10-13). Receita líquida =
// MESMA definição já usada em outras telas (netByReturns: bruta - devolução pela mesma chave, ver
// core.ts) — nunca uma fórmula nova. Período anterior: [from - duração, from - 1ms], não-sobreposto
// com o período atual. Respeita TODOS os filtros já aplicados (loja/marca/tabela/grupo — inclusive
// a restrição de grupo por permissão de vendedor, carregada em ambos os períodos).
//
// "Sem base": o período anterior cai (parcial ou totalmente) ANTES da venda mais antiga da base —
// não dá pra confiar na comparação pra NENHUM grupo nesse caso (não é "grupo não vendeu", é "não
// temos esse histórico"). "Novo": o período anterior TEM histórico confiável, mas esse grupo
// específico teve receita líquida anterior = 0 (grupo realmente não existia/não vendeu naquela
// janela). Em ambos os casos não calcula percentual (divisão por zero ou comparação não confiável)
// — nunca inventa um número.
//
// margemAtual/margemAnterior: null quando a receita do período é <= 0 (CMV% sobre receita negativa
// ou zero não tem leitura útil) — calculado com o mesmo CMV estimado por SKU já usado no resto do
// Radar (getCmvPorGrupo, custo.ts), mesma limitação documentada lá (custo ATUAL aplicado a vendas
// de qualquer data do período, nunca custo histórico real).
export async function getVariacaoReceitaLiquidaPorGrupo(filters: DashboardFilters): Promise<VariacaoGrupoRow[]> {
  const duracaoMs = filters.to.getTime() - filters.from.getTime();
  const prevTo = new Date(filters.from.getTime() - 1);
  const prevFrom = new Date(prevTo.getTime() - duracaoMs);
  const filtrosAnterior: DashboardFilters = { ...filters, from: prevFrom, to: prevTo };

  const [vendidoAtual, devolvidoAtual, cmvAtual, vendidoAnterior, devolvidoAnterior, cmvAnterior, primeiraVendaAgg] = await Promise.all([
    getSalesByDimension(filters, "grupo"),
    getReturnsByDimension(filters, "grupo"),
    getCmvPorGrupo(filters),
    getSalesByDimension(filtrosAnterior, "grupo"),
    getReturnsByDimension(filtrosAnterior, "grupo"),
    getCmvPorGrupo(filtrosAnterior),
    prisma.sale.aggregate({ where: { status: { not: "Cancelada" } }, _min: { saleDate: true } }),
  ]);

  const liquidoAtual = netByReturns(vendidoAtual, devolvidoAtual);
  const liquidoAnterior = netByReturns(vendidoAnterior, devolvidoAnterior);
  const cmvAtualPorGrupo = new Map(cmvAtual.map((c) => [c.key, c.cmv]));
  const cmvAnteriorPorGrupo = new Map(cmvAnterior.map((c) => [c.key, c.cmv]));

  const primeiraVenda = primeiraVendaAgg._min.saleDate;
  const temBaseComparavel = primeiraVenda !== null && prevFrom >= primeiraVenda;

  const porGrupo = new Map<string, { atual: number; anterior: number; unidAtual: number; unidAnterior: number }>();
  for (const r of liquidoAtual) {
    const cur = porGrupo.get(r.key) ?? { atual: 0, anterior: 0, unidAtual: 0, unidAnterior: 0 };
    cur.atual += r.revenue;
    cur.unidAtual += r.unitsSold;
    porGrupo.set(r.key, cur);
  }
  for (const r of liquidoAnterior) {
    const cur = porGrupo.get(r.key) ?? { atual: 0, anterior: 0, unidAtual: 0, unidAnterior: 0 };
    cur.anterior += r.revenue;
    cur.unidAnterior += r.unitsSold;
    porGrupo.set(r.key, cur);
  }

  const rows: VariacaoGrupoRow[] = [...porGrupo.entries()].map(([grupo, v]) => {
    const variacaoAbsoluta = v.atual - v.anterior;
    let status: VariacaoGrupoStatus = "normal";
    let variacaoPercentual: number | null = null;
    if (!temBaseComparavel) {
      status = "sem_base";
    } else if (v.anterior === 0) {
      status = "novo";
    } else {
      variacaoPercentual = (variacaoAbsoluta / Math.abs(v.anterior)) * 100;
    }
    const cmvA = cmvAtualPorGrupo.get(grupo);
    const cmvP = cmvAnteriorPorGrupo.get(grupo);
    return {
      grupo: grupo || "—",
      receitaAtual: v.atual,
      receitaAnterior: v.anterior,
      unidadesAtual: v.unidAtual,
      unidadesAnterior: v.unidAnterior,
      variacaoAbsoluta,
      variacaoPercentual,
      status,
      margemAtual: v.atual > 0 && cmvA !== undefined ? ((v.atual - cmvA) / v.atual) * 100 : null,
      margemAnterior: v.anterior > 0 && cmvP !== undefined ? ((v.anterior - cmvP) / v.anterior) * 100 : null,
    };
  });

  // Maior crescimento -> maior queda. "Novo" (sem percentual, mas claramente um crescimento do
  // zero) ordena como se fosse o topo; "Sem base" (não dá pra afirmar nada) vai pro fim.
  return rows.sort((a, b) => {
    const chaveA = a.status === "sem_base" ? -Infinity : a.variacaoPercentual ?? Infinity;
    const chaveB = b.status === "sem_base" ? -Infinity : b.variacaoPercentual ?? Infinity;
    return chaveB - chaveA;
  });
}

// Devoluções agrupadas por dia — usado no gráfico de tendência de devoluções na aba Vendas.
export async function getReturnsByDay(filters: DashboardFilters) {
  const rows = await prisma.$queryRaw<{ day: Date; units: bigint; value: number }[]>`
    SELECT
      (("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS day,
      SUM("quantidade") AS units,
      SUM("valorTotal") AS value
    FROM "Return"
    WHERE "status" != 'Cancelada'
      AND "returnDate" >= ${filters.from}
      AND "returnDate" <= ${filters.to}
      ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
      ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
    GROUP BY day
    ORDER BY day ASC
  `;
  return rows.map((r) => ({
    day: new Date(r.day).toISOString().slice(0, 10),
    unitsReturned: Number(r.units),
    value: Number(r.value),
  }));
}

// Devoluções não têm vendedor no schema, mas dapicVendaId é o mesmo id da venda original —
// junta de volta com Sale (storeId+dapicVendaId) pra descobrir de qual vendedor foi cada
// devolução. Chave storeId::vendedor porque o mesmo vendedor pode aparecer em mais de uma loja.
//
// Gap de dado real (auditoria "melhora tudo", 2026-12): ~9,4% das devoluções com dapicVendaId não
// têm NENHUMA Sale correspondente por storeId+dapicVendaId (devolução órfã — sync incompleto de
// histórico, não bug de cálculo). Essas caem no `if (!vendedor) continue` abaixo e nunca são
// descontadas de nenhum vendedor — o TOTAL da empresa continua certo (desconta direto via
// saleWhere/returnWhere), mas o ranking por vendedor fica levemente otimista nesse recorte.
// `orfaos` devolve esse gap pra UI avisar, em vez de apresentar o ranking como 100% completo
// (pedido de governança de dados: nunca esconder falha de correspondência como se fosse sucesso).
async function getDevolvidoPorVendedor(
  filters: Pick<DashboardFilters, "storeIds" | "grupoIn" | "from" | "to">
): Promise<{ porVendedor: Map<string, { valor: number; unidades: number }>; orfaos: { valor: number; unidades: number } }> {
  const returns = await prisma.return.findMany({
    where: { ...returnWhere(filters), dapicVendaId: { not: null } },
    select: { storeId: true, dapicVendaId: true, valorTotal: true, quantidade: true },
  });
  const vazio = { porVendedor: new Map<string, { valor: number; unidades: number }>(), orfaos: { valor: 0, unidades: 0 } };
  if (returns.length === 0) return vazio;

  const dapicVendaIds = [...new Set(returns.map((r) => r.dapicVendaId as number))];
  const storeIds = [...new Set(returns.map((r) => r.storeId))];
  const sales = await prisma.sale.findMany({
    where: { storeId: { in: storeIds }, dapicVendaId: { in: dapicVendaIds }, vendedor: { not: null } },
    select: { storeId: true, dapicVendaId: true, vendedor: true },
  });
  const vendedorByVenda = new Map(sales.map((s) => [`${s.storeId}::${s.dapicVendaId}`, s.vendedor as string]));

  const porVendedor = new Map<string, { valor: number; unidades: number }>();
  const orfaos = { valor: 0, unidades: 0 };
  for (const r of returns) {
    const vendedor = vendedorByVenda.get(`${r.storeId}::${r.dapicVendaId}`);
    if (!vendedor) {
      orfaos.valor += r.valorTotal;
      orfaos.unidades += r.quantidade;
      continue;
    }
    const key = `${r.storeId}::${vendedor}`;
    const cur = porVendedor.get(key) ?? { valor: 0, unidades: 0 };
    porVendedor.set(key, { valor: cur.valor + r.valorTotal, unidades: cur.unidades + r.quantidade });
  }
  return { porVendedor, orfaos };
}

export type VendedorRankingRow = {
  vendedor: string;
  storeName: string;
  pedidos: number;
  unidadesBrutas: number;
  unidadesLiquidas: number;
  receitaBruta: number;
  receitaLiquida: number;
};

export async function getVendedorRanking(
  filters: DashboardFilters
): Promise<{ rows: VendedorRankingRow[]; devolucaoOrfa: { valor: number; unidades: number } }> {
  const where: Prisma.SaleWhereInput = { ...saleWhere(filters), vendedor: { not: null } };
  const [rows, pedidosRows, { porVendedor: devolvidoPorVendedor, orfaos: devolucaoOrfa }] = await Promise.all([
    prisma.sale.groupBy({
      by: ["storeId", "vendedor"],
      where,
      _sum: { quantidade: true, valorTotalLiquido: true },
    }),
    // "Pedidos" precisa ser PEDIDO distinto (storeId+dapicVendaId), não linha de item vendido —
    // mesmo bug já corrigido em getTopClientes/getSalesByStore (_count._all contava linha, não
    // pedido; 1 pedido pode ter várias linhas/produtos, inflando o número). Esse campo não é
    // renderizado em nenhuma tela hoje (/dashboard/vendedores não lê `pedidos`), mas corrigido
    // pra não ficar uma armadilha de número errado pra um uso futuro.
    prisma.sale.groupBy({ by: ["storeId", "vendedor", "dapicVendaId"], where }),
    getDevolvidoPorVendedor(filters),
  ]);

  const pedidosPorVendedor = new Map<string, Set<string>>();
  for (const p of pedidosRows) {
    const key = `${p.storeId}::${p.vendedor}`;
    const set = pedidosPorVendedor.get(key) ?? new Set<string>();
    set.add(`${p.storeId}::${p.dapicVendaId}`);
    pedidosPorVendedor.set(key, set);
  }

  const storeIds = [...new Set(rows.map((r) => r.storeId))];
  const stores = await prisma.store.findMany({ where: { id: { in: storeIds } } });
  const storeName = new Map(stores.map((s) => [s.id, s.name]));

  const rowsOrdenadas = rows
    .map((r) => {
      const receitaBruta = r._sum.valorTotalLiquido ?? 0;
      const unidadesBrutas = r._sum.quantidade ?? 0;
      const devolvido = devolvidoPorVendedor.get(`${r.storeId}::${r.vendedor}`) ?? { valor: 0, unidades: 0 };
      return {
        vendedor: r.vendedor as string,
        storeName: storeName.get(r.storeId) ?? r.storeId,
        pedidos: pedidosPorVendedor.get(`${r.storeId}::${r.vendedor}`)?.size ?? 0,
        unidadesBrutas,
        unidadesLiquidas: unidadesBrutas - devolvido.unidades,
        receitaBruta,
        receitaLiquida: receitaBruta - devolvido.valor,
      };
    })
    .sort((a, b) => b.receitaBruta - a.receitaBruta);

  return { rows: rowsOrdenadas, devolucaoOrfa };
}

export async function getMonthlySalesByStore(filters: DashboardFilters, canal: Canal = "todos") {
  // Cliente já classificado como atacado (mesma regra de canalWhere) conta em "b2b" mesmo em
  // linhas com tabelaPreco null (preço negociado) — sem isso, cliente atacado que negocia preço
  // ficava subcontado aqui.
  //
  // O OR do histórico do cliente só pode entrar como FALLBACK pra "tabelaPreco" NULL — nunca pode
  // sobrescrever uma "tabelaPreco" explícita da própria venda. Essa condição de guarda
  // ("tabelaPreco" IS NULL no b2b / "tabelaPreco" IS NOT NULL no b2c) é a MESMA regra de
  // canalWhere() (core.ts) — correção de 2026-11-26 (auditoria "resumo executivo"): antes dessa
  // correção, uma venda com tabelaPreco explícita não-atacado (ex: "Tabela varejo") de um cliente
  // com histórico B2B virava B2B aqui e B2C em canalWhere(), divergindo do card de cabeçalho
  // (getMonthlySnapshotKpi) que usa canalWhere() de verdade. Confirmado contra o Neon dev: 7
  // vendas / R$1.617,30 / 3 clientes nos últimos 6 meses caindo nessa divergência.
  const b2bClientes = canal !== "todos" ? [...(await getB2BClienteNomes())] : [];
  const rows = await prisma.$queryRaw<{ month: Date; storeId: string; units: bigint; revenue: number }[]>`
    SELECT
      DATE_TRUNC('month', ("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS month,
      "storeId",
      SUM("quantidade") AS units,
      SUM("valorTotalLiquido") AS revenue
    FROM "Sale"
    WHERE "status" != 'Cancelada'
      AND "saleDate" >= ${filters.from}
      AND "saleDate" <= ${filters.to}
      ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
      ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
      ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
      ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
      ${canal === "b2b" ? Prisma.sql`AND ("tabelaPreco" = 'Tabela atacado' OR ("tabelaPreco" IS NULL AND "clienteNome" = ANY(${b2bClientes})))` : Prisma.empty}
      ${canal === "b2c" ? Prisma.sql`AND "tabelaPreco" IS DISTINCT FROM 'Tabela atacado' AND ("tabelaPreco" IS NOT NULL OR "clienteNome" IS NULL OR "clienteNome" <> ALL(${b2bClientes}))` : Prisma.empty}
    GROUP BY month, "storeId"
    ORDER BY month ASC
  `;

  // Até 2026-11-17 somava CD+Atacado numa série só via displayGroup — revertido a pedido do
  // Rodrigo (2026-11-17), mesma convenção de groupStoresForFilter/core.ts.
  const stores = await prisma.store.findMany({ where: { sellsProducts: true } });
  const seriesNameByStoreId = new Map(stores.map((s) => [s.id, s.code === "CD" ? "TVB Site" : s.name]));

  // Agrupa por mês e loja (Site e Atacado agora separados, não somados)
  const byMonth = new Map<string, Record<string, number>>();
  const seriesNames = new Set<string>();

  for (const r of rows) {
    const storeName = seriesNameByStoreId.get(r.storeId);
    if (!storeName) continue;
    const monthStr = new Date(r.month).toISOString().slice(0, 7); // "YYYY-MM"
    seriesNames.add(storeName);
    const monthRow = byMonth.get(monthStr) ?? {};
    monthRow[storeName] = (monthRow[storeName] ?? 0) + Number(r.revenue);
    byMonth.set(monthStr, monthRow);
  }

  // Mesmo para unidades
  const byMonthUnits = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const storeName = seriesNameByStoreId.get(r.storeId);
    if (!storeName) continue;
    const monthStr = new Date(r.month).toISOString().slice(0, 7);
    const monthRow = byMonthUnits.get(monthStr) ?? {};
    monthRow[storeName] = (monthRow[storeName] ?? 0) + Number(r.units);
    byMonthUnits.set(monthStr, monthRow);
  }

  const series = [...seriesNames].sort();
  const months = [...byMonth.keys()].sort();

  const data = months.map((month) => ({
    month,
    revenue: byMonth.get(month) ?? {},
    units: byMonthUnits.get(month) ?? {},
  }));

  return { data, series };
}

// Vendas mensais por Família (= "grupo" no schema, mesmo campo usado em toda a aplicação — não
// existe um campo "família" separado no DAPIC/banco). Mesmo padrão de query/agregação de
// getMonthlySalesByStore acima, só trocando a dimensão (grupo em vez de loja) — pedido do Rodrigo
// em 2026-09-23 ("Vendas mensais por família de produto"), reaproveitando a mesma lógica de
// bucket de mês + unidades/receita já validada ali, sem duplicar a fórmula.
// Núcleo compartilhado de getMonthlySalesByGrupo/getMonthlySalesByProduto — mesma agregação
// mensal, só troca a coluna de agrupamento (nome de coluna fixo/hardcoded nas 2 chamadas, nunca
// vindo de input do usuário, seguro pra Prisma.raw). `grupoScope`, quando informado, restringe a
// UMA família específica (uso da visão "Produto", que já parte de uma família escolhida) — nesse
// caso ignora filters.grupoIn (redundante, já que o próprio grupoScope é sempre um valor que a
// tela só oferece dentre os permitidos pro usuário).
async function getMonthlySalesByColuna(
  filters: DashboardFilters,
  coluna: "grupo" | "produto",
  canal: Canal,
  grupoScope?: string
) {
  const b2bClientes = canal !== "todos" ? [...(await getB2BClienteNomes())] : [];
  const colunaSql = Prisma.raw(`"${coluna}"`);
  const rows = await prisma.$queryRaw<{ month: Date; key: string; units: bigint; revenue: number }[]>`
    SELECT
      DATE_TRUNC('month', ("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS month,
      ${colunaSql} AS key,
      SUM("quantidade") AS units,
      SUM("valorTotalLiquido") AS revenue
    FROM "Sale"
    WHERE "status" != 'Cancelada'
      AND "saleDate" >= ${filters.from}
      AND "saleDate" <= ${filters.to}
      ${grupoScope ? Prisma.sql`AND "grupo" = ${grupoScope}` : Prisma.empty}
      ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
      ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
      ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
      ${!grupoScope && filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
      ${canal === "b2b" ? Prisma.sql`AND ("tabelaPreco" = 'Tabela atacado' OR "clienteNome" = ANY(${b2bClientes}))` : Prisma.empty}
      ${canal === "b2c" ? Prisma.sql`AND "tabelaPreco" IS DISTINCT FROM 'Tabela atacado' AND ("clienteNome" IS NULL OR "clienteNome" <> ALL(${b2bClientes}))` : Prisma.empty}
    GROUP BY month, ${colunaSql}
    ORDER BY month ASC
  `;

  const byMonth = new Map<string, Record<string, number>>();
  const byMonthUnits = new Map<string, Record<string, number>>();
  const keysSet = new Set<string>();

  for (const r of rows) {
    const monthStr = new Date(r.month).toISOString().slice(0, 7); // "YYYY-MM"
    keysSet.add(r.key);
    const monthRow = byMonth.get(monthStr) ?? {};
    monthRow[r.key] = (monthRow[r.key] ?? 0) + Number(r.revenue);
    byMonth.set(monthStr, monthRow);
    const monthRowUnits = byMonthUnits.get(monthStr) ?? {};
    monthRowUnits[r.key] = (monthRowUnits[r.key] ?? 0) + Number(r.units);
    byMonthUnits.set(monthStr, monthRowUnits);
  }

  const series = [...keysSet].sort();
  const months = [...byMonth.keys()].sort();

  const data = months.map((month) => ({
    month,
    revenue: byMonth.get(month) ?? {},
    units: byMonthUnits.get(month) ?? {},
  }));

  return { data, series };
}

export async function getMonthlySalesByGrupo(filters: DashboardFilters, canal: Canal = "todos") {
  return getMonthlySalesByColuna(filters, "grupo", canal);
}

// Mesma visão mensal, mas dentro de UMA família só — pedido do Rodrigo em 2026-09-25 (hierarquia
// Família → Produto na seção "Vendas mensais por família"). "Produto" aqui é o campo Sale.produto
// (nome do modelo, ex: "Classic Blend Mar") — já a granularidade usada em todo o resto do Radar
// pra produto (Pesquisa, Estoque × Vendas etc), não o SKU/cor/tamanho.
export async function getMonthlySalesByProduto(filters: DashboardFilters, grupo: string, canal: Canal = "todos") {
  return getMonthlySalesByColuna(filters, "produto", canal, grupo);
}

// Lista de produtos de uma família — pro dropdown "Produto" (dependente da família escolhida) na
// seção "Vendas mensais por família". Sem filtro de data de propósito (mesmo espírito de
// histórico completo já usado nessa seção) — só loja/marca/tabela de preço, pra não esconder um
// produto que só vendeu fora da janela atual do filtro de data da página.
export async function getDistinctProdutosPorGrupo(
  filters: Pick<DashboardFilters, "storeIds" | "marcas" | "tabelasPreco">,
  grupo: string
): Promise<string[]> {
  const orConditionsProd: Prisma.SaleWhereInput[] = [];
  // Correção 2026-12-07 (varredura sistemática): marca estava estrita aqui (sem OR-com-null),
  // enquanto tabelaPreco (abaixo) já tinha o fix certo — inconsistência dentro da mesma função.
  if (filters.marcas !== undefined) orConditionsProd.push({ OR: [{ marca: { in: filters.marcas } }, { marca: null }] });
  if (filters.tabelasPreco !== undefined) {
    orConditionsProd.push({ OR: [{ tabelaPreco: { in: filters.tabelasPreco } }, { tabelaPreco: null }] });
  }
  const rows = await prisma.sale.findMany({
    where: {
      grupo,
      ...(filters.storeIds !== undefined ? { storeId: { in: filters.storeIds } } : {}),
      ...(orConditionsProd.length ? { AND: orConditionsProd } : {}),
    },
    select: { produto: true },
    distinct: ["produto"],
    orderBy: { produto: "asc" },
  });
  return rows.map((r) => r.produto);
}

export type DailyProdutoPoint = {
  day: string;
  unitsBruta: number;
  unitsLiquida: number;
  revenueBruta: number;
  revenueLiquida: number;
};

// "Indicadores no Tempo" por produto específico — pedido do Rodrigo em 2026-08-31: escolher um
// produto e ver a evolução dia a dia dele (mesmo range da página, desde set/2025; trocado de
// mês pra dia a pedido do Rodrigo logo em seguida). Mesmo padrão de getSalesByDayPerStore, mas
// filtrado por produto e já líquido (desconta devolução por dia).
export async function getDailySalesByProduto(
  filters: Pick<DashboardFilters, "storeIds" | "marcas" | "tabelasPreco" | "grupoIn" | "colecaoIn" | "from" | "to">,
  produto: string,
  canal: Canal = "todos"
): Promise<DailyProdutoPoint[]> {
  // Cliente já classificado como atacado (mesma regra de canalWhere) conta em "b2b" mesmo em
  // linhas com tabelaPreco null (preço negociado).
  const b2bClientes = canal !== "todos" ? [...(await getB2BClienteNomes())] : [];
  const [salesRows, returnRows] = await Promise.all([
    prisma.$queryRaw<{ day: Date; units: bigint; revenue: number }[]>`
      SELECT
        DATE_TRUNC('day', ("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS day,
        SUM("quantidade") AS units,
        SUM("valorTotalLiquido") AS revenue
      FROM "Sale"
      WHERE "status" != 'Cancelada'
        AND "produto" = ${produto}
        AND "saleDate" >= ${filters.from}
        AND "saleDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
        ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
        ${canal === "b2b" ? Prisma.sql`AND ("tabelaPreco" = 'Tabela atacado' OR "clienteNome" = ANY(${b2bClientes}))` : Prisma.empty}
        ${canal === "b2c" ? Prisma.sql`AND "tabelaPreco" IS DISTINCT FROM 'Tabela atacado' AND ("clienteNome" IS NULL OR "clienteNome" <> ALL(${b2bClientes}))` : Prisma.empty}
      GROUP BY day
      ORDER BY day ASC
    `,
    // Devolução é sempre B2C (confirmado pelo Rodrigo) — em canal="b2b" não existe, mas a query
    // já vem vazia naturalmente (produto de venda B2B raramente aparece em Return; não vale a
    // pena um if extra só por isso, o merge abaixo já trata ausência como 0).
    prisma.$queryRaw<{ day: Date; units: bigint; value: number }[]>`
      SELECT
        DATE_TRUNC('day', ("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS day,
        SUM("quantidade") AS units,
        SUM("valorTotal") AS value
      FROM "Return"
      WHERE "status" != 'Cancelada'
        AND "produto" = ${produto}
        AND "returnDate" >= ${filters.from}
        AND "returnDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
      GROUP BY day
      ORDER BY day ASC
    `,
  ]);

  const byDay = new Map<string, DailyProdutoPoint>();
  for (const r of salesRows) {
    const day = new Date(r.day).toISOString().slice(0, 10);
    const cur = byDay.get(day) ?? { day, unitsBruta: 0, unitsLiquida: 0, revenueBruta: 0, revenueLiquida: 0 };
    cur.unitsBruta += Number(r.units);
    cur.unitsLiquida += Number(r.units);
    cur.revenueBruta += Number(r.revenue);
    cur.revenueLiquida += Number(r.revenue);
    byDay.set(day, cur);
  }
  for (const r of returnRows) {
    const day = new Date(r.day).toISOString().slice(0, 10);
    // Bug real achado em 2026-11-25: devolução de um dia em que o produto NÃO teve nenhuma venda
    // (ex: comprado numa data, devolvido numa visita/pedido posterior) era descartada em
    // silêncio (`if (!cur) continue`) em vez de entrar no gráfico — o dia simplesmente não
    // aparecia nem com vendido=0. Corrigido pra sempre criar a entrada do dia quando falta,
    // com venda bruta 0 e devolução real — a devolução nunca é perdida, só não tem venda bruta
    // pra descontar NAQUELE dia específico (fica negativa, de propósito, mesmo tratamento já
    // usado em getClienteFicha pra "devolução > compra").
    const cur = byDay.get(day) ?? { day, unitsBruta: 0, unitsLiquida: 0, revenueBruta: 0, revenueLiquida: 0 };
    cur.unitsLiquida -= Number(r.units);
    cur.revenueLiquida -= Number(r.value);
    byDay.set(day, cur);
  }

  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

// Mesma série de getDailySalesByProduto (produto específico, dia a dia, receita líquida =
// vendido - devolvido), só que quebrada por LOJA em vez de somada — pedido do Rodrigo em
// 2026-10-02, pro 3º gráfico ("Receita líquida por canal") da aba Pesquisa. Mesmos filtros e
// mesmo WHERE de getDailySalesByProduto (copiado de propósito, não chamado em cima pra não pagar
// 2 queries redundantes) — só a dimensão de agrupamento muda (dia+loja em vez de só dia), 1 query
// nova só (não 1 por loja), mesmo padrão de "data+series" já usado em getSalesByDayPerStore
// (nome de série = store.displayGroup ?? store.name, mesma função de label do resto do Radar).
export async function getDailySalesByProdutoPorLoja(
  filters: Pick<DashboardFilters, "storeIds" | "marcas" | "tabelasPreco" | "grupoIn" | "colecaoIn" | "from" | "to">,
  produto: string
): Promise<{ data: Record<string, string | number>[]; series: string[] }> {
  const [salesRows, returnRows] = await Promise.all([
    prisma.$queryRaw<{ day: Date; storeId: string; revenue: number }[]>`
      SELECT
        DATE_TRUNC('day', ("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS day,
        "storeId",
        SUM("valorTotalLiquido") AS revenue
      FROM "Sale"
      WHERE "status" != 'Cancelada'
        AND "produto" = ${produto}
        AND "saleDate" >= ${filters.from}
        AND "saleDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
        ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
      GROUP BY day, "storeId"
      ORDER BY day ASC
    `,
    prisma.$queryRaw<{ day: Date; storeId: string; value: number }[]>`
      SELECT
        DATE_TRUNC('day', ("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS day,
        "storeId",
        SUM("valorTotal") AS value
      FROM "Return"
      WHERE "status" != 'Cancelada'
        AND "produto" = ${produto}
        AND "returnDate" >= ${filters.from}
        AND "returnDate" <= ${filters.to}
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
      GROUP BY day, "storeId"
      ORDER BY day ASC
    `,
  ]);

  // Até 2026-11-16 usava displayGroup (CD+ATACADO numa série só, "TVB Site e Atacado") —
  // revertido a pedido do Rodrigo (2026-11-17): quer Site e Atacado como séries separadas aqui,
  // não somadas. Store.name do CD é literalmente "TVB Site e Atacado" (confuso sozinho); rótulo
  // vira "TVB Site" só pra essa posição (code "CD"), mesmo padrão de groupStoresForFilter.
  const stores = await prisma.store.findMany({ where: { sellsProducts: true } });
  const seriesNameByStoreId = new Map(stores.map((s) => [s.id, s.code === "CD" ? "TVB Site" : s.name]));

  const byDay = new Map<string, Record<string, number>>();
  const seriesNames = new Set<string>();
  for (const r of salesRows) {
    const seriesName = seriesNameByStoreId.get(r.storeId);
    if (!seriesName) continue;
    const day = new Date(r.day).toISOString().slice(0, 10);
    seriesNames.add(seriesName);
    const dayRow = byDay.get(day) ?? {};
    dayRow[seriesName] = (dayRow[seriesName] ?? 0) + Number(r.revenue);
    byDay.set(day, dayRow);
  }
  // Até 2026-11-25 descontava a devolução só em dia que já tinha VENDA desse produto (qualquer
  // loja) — dia só de devolução (sem venda no período) era silenciosamente ignorado. Igual ao
  // bug gêmeo corrigido em getDailySalesByProduto (comentário lá tem o caso completo): agora
  // sempre cria a linha do dia quando falta, pra nunca perder devolução real e pra continuar
  // batendo com o total do 1º gráfico da página (que já soma a devolução desse jeito).
  for (const r of returnRows) {
    const seriesName = seriesNameByStoreId.get(r.storeId);
    if (!seriesName) continue;
    const day = new Date(r.day).toISOString().slice(0, 10);
    seriesNames.add(seriesName);
    const dayRow = byDay.get(day) ?? {};
    dayRow[seriesName] = (dayRow[seriesName] ?? 0) - Number(r.value);
    byDay.set(day, dayRow);
  }

  const series = [...seriesNames].sort();
  const data = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, values]) => ({ day, ...values }));

  return { data, series };
}

// Devolução total por mês (sem quebrar por loja) — usado pra netar a tendência de receita da
// Lâmina Mensal contra bruta. Devolução é sempre B2C (confirmado pelo Rodrigo), então quando
// canal="b2b" o chamador nem chama isso (líquida = bruta nesse caso).
export async function getMonthlyReturnsTotal(filters: Pick<DashboardFilters, "storeIds" | "grupoIn" | "from" | "to">) {
  const rows = await prisma.$queryRaw<{ month: Date; value: number }[]>`
    SELECT
      DATE_TRUNC('month', ("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS month,
      SUM("valorTotal") AS value
    FROM "Return"
    WHERE "status" != 'Cancelada'
      AND "returnDate" >= ${filters.from}
      AND "returnDate" <= ${filters.to}
      ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
      ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
    GROUP BY month
    ORDER BY month ASC
  `;
  return new Map(rows.map((r) => [new Date(r.month).toISOString().slice(0, 7), Number(r.value)]));
}

// Top clientes por brindes recebidos — agrupado por clienteNome na tabela Gift.
// Só existe histórico de clienteNome nos registros gravados após o deploy de 2026-08-13.
export async function getGiftsByCliente(filters: DashboardFilters, limit = 30) {
  const rows = await prisma.gift.groupBy({
    by: ["clienteNome"],
    where: { ...giftWhere(filters), clienteNome: { not: null } },
    _sum: { quantidade: true, valorTotalLiquido: true },
    _count: { _all: true },
  });
  return rows
    .map((r) => ({
      cliente: r.clienteNome as string,
      brindes: r._count._all,
      unidades: r._sum.quantidade ?? 0,
      valor: r._sum.valorTotalLiquido ?? 0,
    }))
    .sort((a, b) => b.unidades - a.unidades)
    .slice(0, limit);
}

// Retorna brindes por dia × filial — usado no gráfico de tendência da aba Brindes.
// Formato: [{ day: "2026-08-01", [storeName]: units, ... }, ...]
export async function getGiftsByDayByStore(filters: DashboardFilters) {
  const rows = await prisma.gift.findMany({
    where: giftWhere(filters),
    select: { giftDate: true, quantidade: true, storeId: true, store: { select: { name: true, code: true, displayGroup: true } } },
  });

  // Até 2026-11-17 usava displayGroup (CD+ATACADO numa série só) — revertido a pedido do Rodrigo
  // (2026-11-17), mesma convenção de groupStoresForFilter/core.ts.
  const map = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const day = r.giftDate.toISOString().slice(0, 10);
    const storeName = r.store.code === "CD" ? "TVB Site" : r.store.name;
    if (!map.has(day)) map.set(day, new Map());
    const dayMap = map.get(day)!;
    dayMap.set(storeName, (dayMap.get(storeName) ?? 0) + r.quantidade);
  }

  // Conjunto de todas as lojas
  const storeNames = [...new Set(rows.map((r) => (r.store.code === "CD" ? "TVB Site" : r.store.name)))].sort();

  // Converte para array de objetos { day, [storeName]: units }
  const result = [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, dayMap]) => {
      const obj: Record<string, string | number> = { day };
      for (const s of storeNames) obj[s] = dayMap.get(s) ?? 0;
      return obj;
    });

  return { data: result, stores: storeNames };
}

// Produto (não grupo) com maior "Estoque parado - Vendas recentes" — o que sobrou muito e
// vendeu pouco é o que precisa de empurrão (desconto, destaque na loja, etc). Vendas usa uma
// janela de dias (não all-time, ao contrário do sell-through) pra não misturar produto de
// coleção antiga "parado" com produto normal que só vendeu bem há muito tempo.
// Exclui a coleção "BESTSELLER" (linha permanente/best-seller marcada assim no DAPIC) — esses
// produtos naturalmente têm bastante estoque e podem ter uma janela de 30d fraca por acaso, mas
// não são o que precisa de incentivo (Rodrigo confirmou em 2026-08-10, ex: Ultra Light Black).
// Correção 2026-12-07 (achado da auditoria "evolução completa"): faltavam marcas/tabelasPreco —
// a página de Resumo do Dia calcula allowedMarcas/allowedTabelasPreco (getMarcaRestriction/
// getTabelaPrecoRestrictionSemAtacado) e aplica em getVendasHojeComComparacao/
// getMaisVendidosSemana, mas não tinha como passar pra cá (a função nem aceitava os parâmetros).
// Confirmado com o Rodrigo: contas reais (gestao@tvbshorts.com, vendedor@tvbshorts.com) têm
// allowedTabelasPreco restrito — sem esse filtro, "Produtos parados" misturava tabela de preço
// que o usuário não deveria ver (ex: Tabela atacado/Black Friday) com o resto da tela corretamente
// restrita. `marcas` só entra no lado de Sale (StockSnapshot não tem campo marca — mesma limitação
// estrutural de stockWhere/getStockVsSales; hoje nenhum usuário real tem allowedMarcas restrito,
// então essa lacuna específica não tem impacto confirmado ainda, mas o parâmetro já existe pronto
// pro dia que precisar).
export async function getTopParaIncentivar(
  dias = 30,
  limit = 10,
  storeIds?: string[],
  grupoIn?: string[],
  marcas?: string[],
  tabelasPreco?: string[]
) {
  const desde = new Date();
  desde.setDate(desde.getDate() - dias);

  const [stock, vendas] = await Promise.all([
    prisma.stockSnapshot.groupBy({
      by: ["produto"],
      where: { ...stockWhere({ storeIds, grupoIn }), colecao: { not: "BESTSELLER" } },
      _sum: { quantidadeDisponivel: true },
    }),
    // Bug real achado em 2026-11-25: montava o próprio `where` (só saleDate+storeId) em vez de
    // usar saleWhere(filters) — a regra central de "venda válida" (status != 'Cancelada', ver
    // comentário em saleWhere, core.ts) não se aplicava aqui, então venda cancelada inflava
    // "vendido" e escondia produto que na verdade precisava de incentivo (diferença artificialmente
    // menor). `to: new Date()` reproduz o comportamento antigo (sem limite superior, que na
    // prática nunca pegava venda além de "agora" de qualquer jeito).
    prisma.sale.groupBy({
      by: ["produto"],
      where: saleWhere({ storeIds, grupoIn, marcas, tabelasPreco, from: desde, to: new Date() }),
      _sum: { quantidade: true },
    }),
  ]);

  const vendidoByProduto = new Map(vendas.map((v) => [v.produto, v._sum.quantidade ?? 0]));

  return stock
    .map((s) => {
      const estoque = s._sum.quantidadeDisponivel ?? 0;
      const vendido = vendidoByProduto.get(s.produto) ?? 0;
      return { produto: s.produto, estoque, vendido, diferenca: estoque - vendido };
    })
    .filter((r) => r.estoque > 0)
    .sort((a, b) => b.diferenca - a.diferenca)
    .slice(0, limit);
}

// Separada de getAtacadoCidades de propósito — bug achado pelo Rodrigo em 2026-09-08: o "Mapa de
// vendas — Site" (aba Vendas) reaproveitava getAtacadoCidades passando tabelasPreco=["Tabela
// varejo"], mas essa função sempre aplica canalWhere("b2b") por baixo dos panos (fix de
// 2026-09-02, específico da aba Atacado-Cidades) — cruzar "é atacado" com "é varejo" ao mesmo
// tempo sobrava quase nada (só RJ no teste real, deveria ter ~16 estados). Essa versão não tem
// noção de canal nenhuma, só filtra por loja/tabela de preço/marca normal (saleWhere).
// Where-clause da devolução no mesmo recorte do mapa Site (loja CD + mesmas tabelas de preço já
// filtradas em `tabelasPreco` — igual saleWhere, null passa junto já que registro antigo sem
// tabela inferida não é "tabela proibida"). Extraída pra ser testável sem precisar de banco —
// ver __tests__/getSiteVarejoCidades.test.ts.
export function siteVarejoReturnWhere(filters: DashboardFilters, cdStoreId: string): Prisma.ReturnWhereInput {
  return {
    ...returnWhere(filters),
    storeId: cdStoreId,
    ...(filters.tabelasPreco !== undefined
      ? { OR: [{ tabelaPreco: { in: filters.tabelasPreco } }, { tabelaPreco: null }] }
      : {}),
  };
}

export async function getSiteVarejoCidades(filters: DashboardFilters) {
  const cdStore = await prisma.store.findFirst({ where: { code: "CD" } });
  if (!cdStore) return { rows: [], totalCidades: 0, totalEstados: 0, totalDevolucao: 0 };
  if (filters.storeIds !== undefined && !filters.storeIds.includes(cdStore.id)) {
    return { rows: [], totalCidades: 0, totalEstados: 0, totalDevolucao: 0 };
  }

  const where: Prisma.SaleWhereInput = {
    ...saleWhere(filters),
    storeId: cdStore.id,
    cidade: { not: null },
  };

  // Devolução no mesmo recorte do mapa — pedido do Rodrigo em 2026-10-06 pra mostrar o total
  // líquido do Site ao lado do bruto. Só o TOTAL, não por estado: Return não tem campo
  // estado/cidade (limitação de schema, não dá pra ratear a devolução no mapa por UF).
  // Mesmo fix de getAtacadoCidades/getAtacadoClientes: _count:{dapicVendaId} sem o campo no "by"
  // contava toda LINHA/item de um pedido como 1 pedido (um pedido com 5 SKUs virava "5 pedidos").
  // Incluindo dapicVendaId no "by", o Postgres colapsa por pedido de verdade antes de agregar por
  // cidade/estado — storeId é constante aqui (só a loja CD), então não precisa entrar no "by".
  const [rows, devolucao] = await Promise.all([
    prisma.sale.groupBy({
      by: ["cidade", "estado", "dapicVendaId"],
      where,
      _sum: { quantidade: true, valorTotalLiquido: true },
    }),
    prisma.return.aggregate({
      where: siteVarejoReturnWhere(filters, cdStore.id),
      _sum: { valorTotal: true },
    }),
  ]);

  const porCidadeEstado = new Map<string, { cidade: string; estado: string; unidades: number; receita: number; pedidos: number }>();
  for (const r of rows) {
    const cidade = r.cidade ?? "—";
    const estado = r.estado ?? "—";
    const key = `${cidade}::${estado}`;
    const acc = porCidadeEstado.get(key) ?? { cidade, estado, unidades: 0, receita: 0, pedidos: 0 };
    acc.unidades += r._sum.quantidade ?? 0;
    acc.receita += r._sum.valorTotalLiquido ?? 0;
    acc.pedidos += 1;
    porCidadeEstado.set(key, acc);
  }
  const mapped = [...porCidadeEstado.values()].sort((a, b) => b.receita - a.receita);

  return {
    rows: mapped,
    totalCidades: new Set(mapped.map(r => r.cidade)).size,
    totalEstados: new Set(mapped.map(r => r.estado)).size,
    totalDevolucao: devolucao._sum.valorTotal ?? 0,
  };
}

// Receita histórica do site antigo (vnda, 2021-2025) — sempre total, sem filtro de período (a
// ideia é mostrar o "tamanho" do histórico pré-DAPIC de uma vez, não recortar por data). Pedido
// do Rodrigo em 2026-08-31 pro card na Visão Geral de Clientes.
export async function getReceitaHistoricaExterna(): Promise<{ receita: number; pedidos: number }> {
  const result = await prisma.vendaHistoricaExterna.aggregate({
    _sum: { valorTotal: true },
    _count: true,
  });
  return { receita: result._sum.valorTotal ?? 0, pedidos: result._count };
}

export type DistribuicaoPedidosItem = { pedidos: string; clientes: number; pct: number };

// Quantos clientes fizeram exatamente N pedidos (todo o histórico, DAPIC + site antigo somados —
// mesmo critério de getClienteSegmentacao: só entra quem já existe via DAPIC, o vnda só soma em
// cima). Pedido do Rodrigo em 2026-08-31. Bucket final "11+" pra não esticar a tabela pela cauda
// longa (tem cliente com 1778 pedidos — revenda/atacadista).
const DISTRIBUICAO_PEDIDOS_CAP = 10;
// vendedor opcional (2026-09-16) — mesmo motivo de getClientesCrmOverview. O histórico do site
// antigo (abaixo) continua sem esse filtro, mesma exceção já existente pra loja/marca/tabela/grupo.
export async function getDistribuicaoPedidos(
  filters: DashboardFilters,
  canal: Canal = "todos",
  vendedor?: string | null
): Promise<DistribuicaoPedidosItem[]> {
  const allTime: DashboardFilters = { ...filters, from: new Date(0), to: new Date() };
  const sw = saleWhere(allTime);
  const where: Prisma.SaleWhereInput = {
    ...sw,
    clienteNome: { not: null },
    ...(vendedor ? { vendedor } : {}),
    // Fix 2026-12-08 (mesmo bug de getTopClientes em clientes.ts): funde AND de marca/tabela do
    // spread com o AND de canal em vez de sobrescrever.
    ...(canal !== "todos" ? { AND: [...((sw.AND as Prisma.SaleWhereInput[]) ?? []), await canalWhere(canal)] } : {}),
  };
  const rows = await prisma.sale.findMany({ where, select: { clienteNome: true, storeId: true, dapicVendaId: true } });

  const pedidosPorCliente = new Map<string, Set<string>>();
  for (const r of rows) {
    const norm = (r.clienteNome as string).trim().toUpperCase();
    const set = pedidosPorCliente.get(norm) ?? new Set<string>();
    set.add(`${r.storeId}::${r.dapicVendaId}`);
    pedidosPorCliente.set(norm, set);
  }

  // Site antigo era só varejo online — não existe pedido "B2B" lá, mesmo raciocínio de
  // "devolução sempre B2C" já usado em outro lugar da CRM.
  if (canal !== "b2b") {
    const historico = await prisma.vendaHistoricaExterna.findMany({ select: { clienteNome: true, pedidoExterno: true } });
    for (const h of historico) {
      const norm = h.clienteNome.trim().toUpperCase();
      const set = pedidosPorCliente.get(norm);
      if (!set) continue;
      set.add(`vnda::${h.pedidoExterno}`);
    }
  }

  const buckets = new Map<string, number>();
  for (const set of pedidosPorCliente.values()) {
    const key = set.size > DISTRIBUICAO_PEDIDOS_CAP ? `${DISTRIBUICAO_PEDIDOS_CAP + 1}+` : String(set.size);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  const totalClientes = pedidosPorCliente.size;

  const ordem = [...Array(DISTRIBUICAO_PEDIDOS_CAP)].map((_, i) => String(i + 1)).concat([`${DISTRIBUICAO_PEDIDOS_CAP + 1}+`]);
  return ordem
    .filter((k) => buckets.has(k))
    .map((k) => ({
      pedidos: k,
      clientes: buckets.get(k) ?? 0,
      pct: totalClientes > 0 ? ((buckets.get(k) ?? 0) / totalClientes) * 100 : 0,
    }));
}

// Os produtos mais vendidos em cada loja desde um horário de corte (o momento da sync
// anterior, tipicamente) — pro aviso do bot mostrar "o que vendeu desde a última atualização".
export async function getTopVendidosPorLoja(desde: Date, ate: Date, limit = 3) {
  const vendas = await prisma.sale.groupBy({
    by: ["storeId", "produto"],
    where: { saleDate: { gte: desde, lte: ate } },
    _sum: { quantidade: true },
  });
  if (!vendas.length) return [];

  const storeIds = [...new Set(vendas.map((v) => v.storeId))];
  const stores = await prisma.store.findMany({ where: { id: { in: storeIds } } });
  const storeName = new Map(stores.map((s) => [s.id, s.name]));

  const byStore = new Map<string, { produto: string; quantidade: number }[]>();
  for (const v of vendas) {
    const list = byStore.get(v.storeId) ?? [];
    list.push({ produto: v.produto, quantidade: v._sum.quantidade ?? 0 });
    byStore.set(v.storeId, list);
  }

  return [...byStore.entries()]
    .map(([storeId, produtos]) => ({
      storeName: storeName.get(storeId) ?? storeId,
      produtos: produtos.sort((a, b) => b.quantidade - a.quantidade).slice(0, limit),
    }))
    .sort((a, b) => a.storeName.localeCompare(b.storeName));
}

// Aba "Resumo do Dia" (pensada pro vendedor de loja física) — vendas de hoje (dia calendário
// Brasília) comparadas com a média diária dos `diasComparacao` dias anteriores, pra saber se o
// dia tá bom ou fraco sem precisar decorar histórico.
// Líquido de devolução desde 2026-11-26 (auditoria "resumo executivo") — nasceu bruta junto com a
// aba em 2026-09-09 (commit 59b5e139) e nunca foi corrigida quando getSalesByDay ganhou o mesmo
// desconto 3h40min depois (commit 95cfad50, mesmo dia). Mesmo padrão: agrega Return via
// returnWhere() no mesmo range de cada janela (hoje e comparação) e subtrai.
export async function getVendasHojeComComparacao(
  filters: Pick<DashboardFilters, "storeIds" | "marcas" | "tabelasPreco" | "grupoIn">,
  diasComparacao = 14,
  // Dia de referência (YYYY-MM-DD, Brasília) — default hoje. Só admin pode escolher outro dia
  // (filtro pedido em 2026-09-28, ver resumo-dia/page.tsx); pra todo mundo o comportamento não
  // muda: continua sempre "hoje" quando omitido.
  dataRef?: string
) {
  const hojeStr = dataRef ?? todayBrasiliaStr(new Date());
  const inicioHoje = brasiliaDayStart(hojeStr);
  const fimHoje = brasiliaDayEnd(hojeStr);
  const inicioComparacao = new Date(inicioHoje);
  inicioComparacao.setDate(inicioComparacao.getDate() - diasComparacao);
  const fimComparacao = new Date(inicioHoje.getTime() - 1);

  const [hojeAgg, hojeReturnsAgg, comparacaoAgg, comparacaoReturnsAgg] = await Promise.all([
    prisma.sale.aggregate({
      where: saleWhere({ ...filters, from: inicioHoje, to: fimHoje }),
      _sum: { quantidade: true, valorTotalLiquido: true },
    }),
    prisma.return.aggregate({
      where: returnWhere({ ...filters, from: inicioHoje, to: fimHoje }),
      _sum: { quantidade: true, valorTotal: true },
    }),
    prisma.sale.aggregate({
      where: saleWhere({ ...filters, from: inicioComparacao, to: fimComparacao }),
      _sum: { quantidade: true, valorTotalLiquido: true },
    }),
    prisma.return.aggregate({
      where: returnWhere({ ...filters, from: inicioComparacao, to: fimComparacao }),
      _sum: { quantidade: true, valorTotal: true },
    }),
  ]);

  const hojeUnidades = (hojeAgg._sum.quantidade ?? 0) - (hojeReturnsAgg._sum.quantidade ?? 0);
  const hojeReceita = (hojeAgg._sum.valorTotalLiquido ?? 0) - (hojeReturnsAgg._sum.valorTotal ?? 0);
  const comparacaoUnidades = (comparacaoAgg._sum.quantidade ?? 0) - (comparacaoReturnsAgg._sum.quantidade ?? 0);
  const comparacaoReceita = (comparacaoAgg._sum.valorTotalLiquido ?? 0) - (comparacaoReturnsAgg._sum.valorTotal ?? 0);
  const mediaDiariaUnidades = comparacaoUnidades / diasComparacao;
  const mediaDiariaReceita = comparacaoReceita / diasComparacao;

  return {
    hojeUnidades,
    hojeReceita,
    mediaDiariaUnidades,
    mediaDiariaReceita,
    variacaoUnidadesPct: mediaDiariaUnidades > 0 ? (hojeUnidades / mediaDiariaUnidades - 1) * 100 : null,
    variacaoReceitaPct: mediaDiariaReceita > 0 ? (hojeReceita / mediaDiariaReceita - 1) * 100 : null,
    diasComparacao,
  };
}

// Ranking de produtos mais vendidos nos últimos 7 dias (dia calendário Brasília, inclusive
// hoje) — janela de 1 dia só costuma ficar vazia/rala numa loja física pequena.
// Líquido de devolução desde 2026-11-26 (mesma correção/motivo de getVendasHojeComComparacao,
// ver comentário ali) — desconta por produto via returnWhere()/groupBy antes de ordenar o ranking.
export async function getMaisVendidosSemana(
  filters: Pick<DashboardFilters, "storeIds" | "marcas" | "tabelasPreco" | "grupoIn">,
  limit = 10,
  // Mesmo dataRef de getVendasHojeComComparacao — a janela de 7 dias termina nesse dia em vez de hoje.
  dataRef?: string
) {
  const hojeStr = dataRef ?? todayBrasiliaStr(new Date());
  const fim = brasiliaDayEnd(hojeStr);
  const inicio = new Date(brasiliaDayStart(hojeStr));
  inicio.setDate(inicio.getDate() - 6);

  const [vendas, devolucoes] = await Promise.all([
    prisma.sale.groupBy({
      by: ["produto"],
      where: saleWhere({ ...filters, from: inicio, to: fim }),
      _sum: { quantidade: true, valorTotalLiquido: true },
    }),
    prisma.return.groupBy({
      by: ["produto"],
      where: returnWhere({ ...filters, from: inicio, to: fim }),
      _sum: { quantidade: true, valorTotal: true },
    }),
  ]);

  const devolvidoPorProduto = new Map(devolucoes.map((d) => [d.produto, d]));

  return vendas
    .map((v) => {
      const devolvido = devolvidoPorProduto.get(v.produto);
      return {
        produto: v.produto,
        unidades: (v._sum.quantidade ?? 0) - (devolvido?._sum.quantidade ?? 0),
        receita: (v._sum.valorTotalLiquido ?? 0) - (devolvido?._sum.valorTotal ?? 0),
      };
    })
    .sort((a, b) => b.unidades - a.unidades)
    .slice(0, limit);
}

// Aba "Análise" (dentro de Vendas), pedido do Rodrigo em 2026-09-14: ele tinha duas planilhas
// manuais (análise de ticket e análise por tamanho) e queria "algo parecido" dentro do
// dashboard — refeito aqui como cálculo ao vivo em cima do Sale, em vez de importar as
// planilhas (que eram só um retrato manual e ficavam desatualizadas).

const TICKET_FAIXAS = ["até 300", "300-400", "400-500", "500-600", "600-700", "Acima de 700"] as const;

function faixaTicket(valor: number): (typeof TICKET_FAIXAS)[number] {
  if (valor <= 300) return TICKET_FAIXAS[0];
  if (valor <= 400) return TICKET_FAIXAS[1];
  if (valor <= 500) return TICKET_FAIXAS[2];
  if (valor <= 600) return TICKET_FAIXAS[3];
  if (valor <= 700) return TICKET_FAIXAS[4];
  return TICKET_FAIXAS[5];
}

// Ticket = valor líquido do pedido: soma das linhas de venda que passam no filtro, MENOS
// qualquer devolução gravada no mesmo dapicVendaId (troca dentro do mesmo fechamento de PDV —
// achado real em 2026-09-14 checando o banco: ~13% dos pedidos têm venda E devolução juntas no
// mesmo dapicVendaId; sem descontar, o ticket ficava inflado pelo valor do item trocado, que o
// cliente não pagou de fato). Devolução "solta" (pedido só com devolução, sem venda) não entra
// aqui — nunca existiu nesse CTE, que só parte da tabela Sale. Quebrado por loja, faixa de valor
// e mês — pensado pra virar 1 tabela/gráfico por loja, igual a planilha manual que o Rodrigo já tinha.
export async function getTicketPorFaixaMensal(
  filters: Pick<DashboardFilters, "storeIds" | "marcas" | "tabelasPreco" | "colecaoIn" | "grupoIn">
) {
  const pedidos = await prisma.$queryRaw<{ storeId: string; orderday: Date; valor: number }[]>`
    WITH vendas AS (
      SELECT
        "storeId",
        "dapicVendaId",
        MIN("saleDate") AS "saleDate",
        SUM("valorTotalLiquido") AS "valorVenda"
      FROM "Sale"
      WHERE "status" != 'Cancelada'
        AND "dapicVendaId" IS NOT NULL
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
        ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
        ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
      GROUP BY "storeId", "dapicVendaId"
    ),
    devolucoes AS (
      SELECT "storeId", "dapicVendaId", SUM("valorTotal") AS "valorDevolvido"
      FROM "Return"
      WHERE "status" != 'Cancelada'
        AND "dapicVendaId" IS NOT NULL
      GROUP BY "storeId", "dapicVendaId"
    )
    SELECT
      v."storeId",
      ((v."saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')::date AS orderday,
      (v."valorVenda" - COALESCE(d."valorDevolvido", 0))::float AS valor
    FROM vendas v
    LEFT JOIN devolucoes d ON d."storeId" = v."storeId" AND d."dapicVendaId" = v."dapicVendaId"
  `;

  // Até 2026-11-17 somava CD+Atacado numa "loja" só via displayGroup — revertido a pedido do
  // Rodrigo (2026-11-17), mesma convenção de groupStoresForFilter/core.ts.
  const stores = await prisma.store.findMany();
  const storeName = new Map(stores.map((s) => [s.id, s.code === "CD" ? "TVB Site" : s.name]));

  const monthsSet = new Set<string>();
  // loja -> faixa -> mês -> contagem de pedidos
  const grid = new Map<string, Map<string, Map<string, number>>>();
  for (const p of pedidos) {
    // Mesmo motivo do comentário em getSalesByDay: o SQL já resolveu o dia certo em horário de
    // Brasília e devolveu como DATE — reformatar aqui com timeZone jogaria pro mês errado.
    const month = new Date(p.orderday).toISOString().slice(0, 7);
    monthsSet.add(month);
    const store = storeName.get(p.storeId) ?? p.storeId;
    const faixa = faixaTicket(p.valor);
    if (!grid.has(store)) grid.set(store, new Map());
    const byFaixa = grid.get(store)!;
    if (!byFaixa.has(faixa)) byFaixa.set(faixa, new Map());
    const byMonth = byFaixa.get(faixa)!;
    byMonth.set(month, (byMonth.get(month) ?? 0) + 1);
  }

  const months = [...monthsSet].sort();
  const rows = [...grid.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([storeName, byFaixa]) => ({
      storeName,
      faixas: TICKET_FAIXAS.map((label) => ({
        label,
        counts: months.map((m) => byFaixa.get(label)?.get(m) ?? 0),
      })),
    }));

  return { months, rows };
}

// Mix de tamanho por mês, dentro de 1 grupo só (% do vendido LÍQUIDO daquele grupo naquele mês
// que veio de cada tamanho — desconta devolução, mesmo critério "líquido" usado no resto do
// dashboard, ver netByReturns) — mesma ideia das abas por família (Ultra Light/Classic/Camisa)
// da planilha manual, só que qualquer grupo pode ser escolhido em vez de 3 fixos.
export async function getTamanhoMixMensal(
  filters: Pick<DashboardFilters, "storeIds" | "marcas" | "tabelasPreco" | "colecaoIn">,
  grupo: string
) {
  const rows = await prisma.$queryRaw<{ tamanho: string; month: Date; qty: number }[]>`
    SELECT "tamanho", month, SUM(qty)::float AS qty FROM (
      SELECT
        "tamanho",
        date_trunc('month', (("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')) AS month,
        "quantidade" AS qty
      FROM "Sale"
      WHERE "status" != 'Cancelada'
        AND "grupo" = ${grupo}
        AND "tamanho" IS NOT NULL
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
        ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
      UNION ALL
      SELECT
        "tamanho",
        date_trunc('month', (("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo')) AS month,
        -"quantidade" AS qty
      FROM "Return"
      WHERE "status" != 'Cancelada'
        AND "grupo" = ${grupo}
        AND "tamanho" IS NOT NULL
        ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
        ${filters.colecaoIn ? Prisma.sql`AND ("colecao" = ANY(${filters.colecaoIn}) OR "colecao" IS NULL)` : Prisma.empty}
    ) combined
    GROUP BY "tamanho", month
  `;

  const monthsSet = new Set<string>();
  const totalByMonth = new Map<string, number>();
  const byTamanho = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const month = new Date(r.month).toISOString().slice(0, 7);
    monthsSet.add(month);
    totalByMonth.set(month, (totalByMonth.get(month) ?? 0) + r.qty);
    if (!byTamanho.has(r.tamanho)) byTamanho.set(r.tamanho, new Map());
    byTamanho.get(r.tamanho)!.set(month, r.qty);
  }

  const months = [...monthsSet].sort();
  const tamanhos = sortTamanhos([...byTamanho.keys()]);
  const rowsOut = tamanhos.map((t) => ({
    tamanho: t,
    pct: months.map((m) => {
      const total = totalByMonth.get(m) ?? 0;
      const qty = byTamanho.get(t)?.get(m) ?? 0;
      return total > 0 ? (qty / total) * 100 : 0;
    }),
  }));

  return { months, rows: rowsOut };
}


import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { todayBrasiliaStr, brasiliaDayStart, brasiliaDayEnd } from "@/lib/filters";
import { getPremissasCrescimento, getMomentumPorGrupo, calcularCrescimentoEfetivo } from "./mapa-compras-crescimento";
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


// Pega o snapshot mais recente por loja+produto (evita somar duplicado se já tivermos
// vários syncs no histórico).
// Total de estoque atual sem filtro de data — usado para o card "Estoque atual" na aba
// Estoque × Vendas, onde a data filtra vendas mas não deve mudar o snapshot de estoque.
export async function getTotalStock(filters: Pick<DashboardFilters, "storeIds" | "grupoIn" | "tamanhoIn" | "colecaoIn">) {
  const result = await prisma.stockSnapshot.aggregate({
    where: stockWhere(filters),
    _sum: { quantidadeDisponivel: true },
  });
  return result._sum.quantidadeDisponivel ?? 0;
}

// Estoque atual TOTAL da TVB (todas as lojas/CD juntos, sem filtro de loja/data) por grupo+produto
// e por grupo — pedido do Rodrigo (2026-11-16) pra mostrar "quanto tem em estoque" nas tabelas por
// produto da Central Black Friday (Top 20 produtos/grupos, melhores produtos por faixa de
// desconto). Deliberadamente não respeita o filtro de loja da tela: é sempre o total da empresa,
// mesmo padrão de "sell-through é da empresa inteira" já usado em getStockVsSales/getStockAging
// acima (storeIds indefinido = sem restrição).
export async function getEstoqueTotalTvb(): Promise<{ porProduto: Map<string, number>; porGrupo: Map<string, number> }> {
  const stock = await latestStockSnapshots({});
  const porProduto = new Map<string, number>();
  const porGrupo = new Map<string, number>();
  for (const s of stock) {
    const keyProduto = `${s.grupo}::${s.produto}`;
    porProduto.set(keyProduto, (porProduto.get(keyProduto) ?? 0) + s.quantidadeDisponivel);
    porGrupo.set(s.grupo, (porGrupo.get(s.grupo) ?? 0) + s.quantidadeDisponivel);
  }
  return { porProduto, porGrupo };
}

export type StockVsSalesCombinadoRow = {
  grupo: string;
  produto: string;
  tamanho: string;
  currentStock: number;
  unitsSold: number;
};

// Mapa produto → marca, construído a partir de Sale — marca é um atributo estável do PRODUTO em
// si (não varia por transação como tabelaPreco varia), confirmado com dado real em 2026-11-25:
// dos 314 produtos distintos da base, NENHUM aparece com mais de 1 marca diferente no histórico
// inteiro de Sale, mesmo olhando a base inteira sem separar por grupo. Usado só pra aplicar o
// filtro de Marca no ESTOQUE (StockSnapshot não tem coluna marca — ver model em
// prisma/schema.prisma), coisa que getSalesByDimension/getSalesByGrupoProdutoTamanho já faziam
// pro lado de vendas (via saleWhere, que inclui marca) mas nunca existia pro lado de estoque —
// bug real achado em auditoria (2026-11-25): a coluna "Estoque atual" de Estoque × Vendas
// ignorava o filtro de Marca da tela.
// IMPORTANTE: diferente de tabelaPreco (ver comentário em getSellthroughByColecao, sellthrough.ts,
// e em getStockVsSalesUncached abaixo), marca É seguro inferir aqui porque é 1:1 por nome de
// produto na base real — não é a mesma categoria de problema do bug de colisão de nome de produto
// entre grupos (esse é sobre SOMAR quantidade errada quando dois produtos de grupos diferentes
// têm o mesmo nome; aqui só lemos a marca, que já é idêntica nos dois grupos quando isso ocorre).
async function getProdutoMarcaMap(): Promise<Map<string, string>> {
  const rows = await prisma.sale.findMany({
    where: { marca: { not: null } },
    select: { produto: true, marca: true },
    distinct: ["produto"],
  });
  const map = new Map<string, string>();
  for (const r of rows) if (r.marca) map.set(r.produto, r.marca);
  return map;
}

// Aplica o filtro de Marca num array de StockSnapshot já buscado. Não pode entrar no `where` do
// Prisma como entra em Sale/Return (StockSnapshot não tem coluna marca) — é um filtro pós-fetch
// pela marca inferida do nome do produto (ver getProdutoMarcaMap acima). Produto nunca visto em
// Sale com marca preenchida (marca desconhecida) PASSA sempre — mesma filosofia de "null não é
// marca proibida, é dado que ainda não foi inferido" já usada em saleWhere() (core.ts); não
// queremos esconder estoque de um produto novo/sem venda ainda só porque não sabemos a marca dele.
function filtrarStockPorMarca<T extends { produto: string }>(
  stock: T[],
  marcas: string[] | undefined,
  produtoMarca: Map<string, string>
): T[] {
  if (marcas === undefined) return stock;
  return stock.filter((s) => {
    const marca = produtoMarca.get(s.produto);
    return marca === undefined || marcas.includes(marca);
  });
}

// Estoque × Vendas em granularidade máxima (grupo+produto+tamanho juntos, não 1 dimensão de
// cada vez) — pedido do Rodrigo em 2026-08-31 pra deixar a aba "dinâmica", parecida com o
// cross-filter do Power BI: o cliente busca essa lista UMA vez e filtra grupo→produto→tamanho
// inteiramente no navegador (sem round-trip), então precisa de todas as combinações de uma vez.
// Vendido já líquido (desconta devolução, mesmo padrão de netByReturns usado no resto da aba).
export async function getStockVsSalesCombinado(filters: DashboardFilters): Promise<StockVsSalesCombinadoRow[]> {
  const [salesRows, returnRows, stockRowsRaw, produtoMarca] = await Promise.all([
    getSalesByGrupoProdutoTamanho(filters),
    getReturnsByGrupoProdutoTamanho(filters),
    latestStockSnapshots(filters),
    // Só busca o mapa produto→marca quando o filtro de Marca está ativo (query extra evitável).
    filters.marcas !== undefined ? getProdutoMarcaMap() : Promise.resolve(new Map<string, string>()),
  ]);
  const stockRows = filtrarStockPorMarca(stockRowsRaw, filters.marcas, produtoMarca);
  // tabelasPreco NUNCA filtra estoque aqui: StockSnapshot não tem (e não pode ter de forma
  // confiável) o conceito de tabela de preço — tabela de preço é um atributo da TRANSAÇÃO de
  // venda, não do produto/estoque físico (confirmado com dado real: 297 dos 314 produtos têm
  // mais de 1 tabelaPreco diferente ao longo do histórico — ver evidência completa em
  // getSellthroughByColecao, sellthrough.ts). currentStock desta função sempre representa
  // "todas as tabelas de preço", mesmo com o filtro de Tabela de Preço ativo na tela — decisão
  // deliberada, não bug pendente.

  const returnByKey = new Map<string, number>();
  for (const r of returnRows) {
    const key = `${r.grupo}::${r.produto}::${r.key}`;
    returnByKey.set(key, (returnByKey.get(key) ?? 0) + r.unitsReturned);
  }

  const stockByKey = new Map<string, number>();
  for (const s of stockRows) {
    const tamanho = s.tamanho && s.tamanho.trim() ? s.tamanho : "—";
    const key = `${s.grupo}::${s.produto}::${tamanho}`;
    stockByKey.set(key, (stockByKey.get(key) ?? 0) + s.quantidadeDisponivel);
  }

  const meta = new Map<string, { grupo: string; produto: string; tamanho: string }>();
  const salesByKey = new Map<string, number>();
  for (const s of salesRows) {
    const key = `${s.grupo}::${s.produto}::${s.key}`;
    meta.set(key, { grupo: s.grupo, produto: s.produto, tamanho: s.key });
    salesByKey.set(key, s.unitsSold);
  }
  for (const key of stockByKey.keys()) {
    if (!meta.has(key)) {
      const [grupo, produto, tamanho] = key.split("::");
      meta.set(key, { grupo, produto, tamanho });
    }
  }

  return [...meta.entries()].map(([key, m]) => ({
    grupo: m.grupo,
    produto: m.produto,
    tamanho: m.tamanho,
    currentStock: stockByKey.get(key) ?? 0,
    unitsSold: (salesByKey.get(key) ?? 0) - (returnByKey.get(key) ?? 0),
  }));
}

// Soma de quantidade produzida (ProductionOrder) por dimensão — mesmo agrupamento usado pra
// vendas/estoque. Não filtra por loja (produção não é por loja, é centralizada na Matriz).
async function getProductionByDimension(
  filters: Pick<DashboardFilters, "marcas" | "grupoIn">,
  dimension: Dimension
) {
  // Correção 2026-12-07 (varredura sistemática pelo padrão descoberto na auditoria "evolução
  // completa"): marca estrita, sem o OR-com-null que saleWhere() exige (null = dado ainda não
  // inferido, nunca "marca proibida"). Marca=null é 0% hoje em ProductionOrder (sem impacto
  // confirmado), mas consistente com a regra central.
  const where: Prisma.ProductionOrderWhereInput = {
    ...(filters.marcas !== undefined ? { OR: [{ marca: { in: filters.marcas } }, { marca: null }] } : {}),
    ...(filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {}),
  };
  const by = dimension === "grupo" ? "grupo" : dimension === "produto" ? "produto" : dimension === "tamanho" ? "tamanho" : "colecao";
  const rows = await prisma.productionOrder.groupBy({ by: [by], where, _sum: { quantidade: true } });
  const map = new Map<string, number>();
  for (const r of rows) {
    const key = dimensionKey(dimension, { [by]: (r as unknown as Record<string, string | null>)[by] });
    map.set(key, (map.get(key) ?? 0) + (r._sum.quantidade ?? 0));
  }
  return map;
}

// Sell-through preferencialmente por vendido/produzido (mais correto — "produzido" é o total
// real que entrou no pipeline, "estoque atual" é só uma aproximação por não ter perdas/amostras/
// brindes fora da conta). Só usa produzido quando o número faz sentido (>= vendido) — como o
// histórico de ordem de produção só existe desde 2025-08-22, ~26% dos SKUs não têm registro
// nenhum e outros têm só o último lote de reposição (produzido < vendido histórico nesses casos,
// o que daria sell-through impossível tipo 800%). Nesses casos cai pro cálculo antigo. Pedido do
// Rodrigo em 2026-08-11 depois de eu mostrar os números reais de cobertura/inconsistência.
export function resolveSellThrough(unitsSoldAllTime: number, currentStock: number, produzido: number) {
  // Zero venda (em NENHUM canal, histórico completo) não é "0% de sell-through" - é ausência de
  // histórico, não dá pra julgar bom/atenção/crítico. Sem esse guard, as duas fórmulas abaixo dão
  // 0% pra um produto que nunca vendeu (com ou sem produzido>0), e statusFor(0) devolve "Crítico" -
  // bug real relatado pelo Rodrigo em 2026-11-13 (produto sem venda no site aparecendo crítico nas
  // abas Sellthrough/Pesquisa/Marketing/Promoção). null já é o valor que essas telas tratam como
  // "sem dado"/"—", então nenhuma delas precisa mudar.
  if (unitsSoldAllTime === 0) return null;
  if (produzido > 0 && produzido >= unitsSoldAllTime) {
    return Math.min((unitsSoldAllTime / produzido) * 100, 100);
  }
  return unitsSoldAllTime + currentStock > 0
    ? (unitsSoldAllTime / (unitsSoldAllTime + currentStock)) * 100
    : null;
}

// getStockVsSales dispara 5 queries em paralelo (2x vendas, 2x estoque, 1x produção) — achado na
// auditoria de performance de 2026-10-05 como a chamada mais cara do app, repetida a cada visita
// a Pesquisa/Estoque/Marketing mesmo quando o dado só mudou no último sync. cacheAsync (mesmo
// mecanismo já usado em getClienteSegmentacao/getAniversariantesDoMes) guarda o resultado por
// HEAVY_QUERY_CACHE_MS, chaveado por filtro+dimensão — sem mudar nenhum cálculo, só evita refazer
// o mesmo resultado dentro da janela de cache.
export async function getStockVsSales(filters: DashboardFilters, dimension: Dimension = "grupo") {
  const cacheKey = `estoque-vs-vendas:${dimension}:${JSON.stringify({
    storeIds: filters.storeIds ?? null,
    marcas: filters.marcas ?? null,
    tabelasPreco: filters.tabelasPreco ?? null,
    from: filters.from.toISOString(),
    to: filters.to.toISOString(),
    grupoIn: filters.grupoIn ?? null,
    tamanhoIn: filters.tamanhoIn ?? null,
    colecaoIn: filters.colecaoIn ?? null,
  })}`;
  return cacheAsync(cacheKey, HEAVY_QUERY_CACHE_MS, () => getStockVsSalesUncached(filters, dimension));
}

async function getStockVsSalesUncached(filters: DashboardFilters, dimension: Dimension = "grupo") {
  // Sell-through é uma métrica da EMPRESA INTEIRA, não da loja filtrada — não deve mudar nem
  // com o filtro de data (Rodrigo notou isso em 2026-08-10) nem com o filtro de loja (achado
  // em 2026-08-12: ele quer o mesmo número não importa qual loja esteja selecionada). Só
  // "vendido no período", "estoque atual" e giro (as outras colunas) respeitam os filtros.
  // tabelasPreco entra na mesma regra (2026-10-01, pedido do Rodrigo): quase toda página do Radar
  // usa getTabelaPrecoRestrictionSemAtacado (exclui "Tabela atacado" do filtro por padrão, pra
  // atacado só aparecer na área dedicada) — sem zerar esse filtro aqui também, o sell-through
  // "empresa inteira" ficava igualmente filtrado, excluindo venda de atacado sem querer. Marcas
  // continua respeitando o filtro de propósito (não é um canal de venda, é dimensão de produto).
  const allTimeFilters: DashboardFilters = { ...filters, from: new Date(0), to: new Date() };
  const empresaToda: DashboardFilters = { ...allTimeFilters, storeIds: undefined, tabelasPreco: undefined };

  const [sales, salesAllTime, stockRaw, salesEmpresaToda, returnsEmpresaToda, stockEmpresaTodaRaw, producedByKey, produtoMarca] = await Promise.all([
    getSalesByDimension(filters, dimension),
    getSalesByDimension(allTimeFilters, dimension),
    latestStockSnapshots(filters),
    getSalesByDimension(empresaToda, dimension),
    // Achado em auditoria (2026-11-28, mesma classe de bug já corrigida em Resumo do
    // Dia/Lâmina Mensal/Clientes/Mapa de Compras/Distribuição/Avaliação Retrospectiva/Estoque
    // Mínimo Manual): resolveSellThrough recebia "vendido" BRUTO (soldEmpresaTodaByKey, sem
    // desconto de devolução) — único lugar do sell-through "empresa inteira" que ainda não
    // tinha esse fix. getReturnsByDimension já usa returnWhere (mesma convenção de saleWhere,
    // core.ts), reaproveitado aqui pela mesma dimensão/janela "empresa toda".
    getReturnsByDimension(empresaToda, dimension),
    latestStockSnapshots(empresaToda),
    getProductionByDimension(filters, dimension),
    // getProdutoMarcaMap/filtrarStockPorMarca: ver comentário completo em
    // getStockVsSalesCombinado acima — mesmo bug (coluna "currentStock" ignorava o filtro de
    // Marca), mesma correção, reaproveitada aqui.
    filters.marcas !== undefined ? getProdutoMarcaMap() : Promise.resolve(new Map<string, string>()),
  ]);
  // currentStock (coluna filtrada) e sellThroughEstoque (coluna "empresa toda") agora respeitam
  // Marca igual ao lado de vendas. tabelasPreco continua deliberadamente fora de ambos — mesma
  // decisão documentada em getStockVsSalesCombinado (StockSnapshot não tem esse conceito).
  const stock = filtrarStockPorMarca(stockRaw, filters.marcas, produtoMarca);
  const stockEmpresaToda = filtrarStockPorMarca(stockEmpresaTodaRaw, empresaToda.marcas, produtoMarca);
  const soldAllTimeByKey = new Map(salesAllTime.map((s) => [s.key, s.unitsSold]));
  const returnedEmpresaTodaByKey = new Map(returnsEmpresaToda.map((r) => [r.key, r.unitsReturned]));
  // Líquido de devolução (Math.max(0, ...) — mesmo padrão de netByReturns/core.ts — porque uma
  // devolução de venda fora da janela "empresa toda" nunca deveria existir aqui, mas o guard
  // custa nada e evita um negativo teórico se algum dado antigo tiver storeId divergente).
  const soldEmpresaTodaByKey = new Map(
    salesEmpresaToda.map((s) => [s.key, Math.max(0, s.unitsSold - (returnedEmpresaTodaByKey.get(s.key) ?? 0))])
  );

  const stockByKey = new Map<string, number>();
  for (const s of stock) {
    const key = dimensionKey(dimension, s);
    stockByKey.set(key, (stockByKey.get(key) ?? 0) + s.quantidadeDisponivel);
  }
  const stockEmpresaTodaByKey = new Map<string, number>();
  for (const s of stockEmpresaToda) {
    const key = dimensionKey(dimension, s);
    stockEmpresaTodaByKey.set(key, (stockEmpresaTodaByKey.get(key) ?? 0) + s.quantidadeDisponivel);
  }

  const keys = new Set([...sales.map((s) => s.key), ...stockByKey.keys()]);

  return [...keys]
    .map((key) => {
      const sale = sales.find((s) => s.key === key);
      const unitsSold = sale?.unitsSold ?? 0;
      const revenue = sale?.revenue ?? 0;
      const currentStock = stockByKey.get(key) ?? 0;
      const sellThroughRate = resolveSellThrough(
        soldEmpresaTodaByKey.get(key) ?? 0,
        stockEmpresaTodaByKey.get(key) ?? 0,
        producedByKey.get(key) ?? 0
      );
      // Aproximação: sem série histórica de estoque ainda, usamos o snapshot atual como
      // "estoque médio" do período. Melhora sozinho conforme o /api/sync acumular snapshots.
      const inventoryTurnover = currentStock > 0 ? unitsSold / currentStock : null;
      // Expõe os 3 números que já alimentam resolveSellThrough (empresa inteira, histórico
      // completo) — pedido do Rodrigo em 2026-10-02 pra mostrar no tooltip do sell-through da
      // Pesquisa (Vendido/Produzido/Estoque que explicam o %). Não é um cálculo novo, só não
      // descartar valores que já existiam aqui dentro. "produzido" vem de getProductionByDimension
      // (ProductionOrder), mesma fonte que resolveSellThrough já usa — sem proxy novo.
      const sellThroughVendido = soldEmpresaTodaByKey.get(key) ?? 0;
      const sellThroughEstoque = stockEmpresaTodaByKey.get(key) ?? 0;
      const sellThroughProduzido = producedByKey.get(key) ?? 0;
      return {
        key,
        unitsSold,
        revenue,
        currentStock,
        sellThroughRate,
        inventoryTurnover,
        sellThroughVendido,
        sellThroughEstoque,
        sellThroughProduzido,
      };
    })
    .sort((a, b) => b.unitsSold - a.unitsSold);
}

export async function searchStockVsSales(
  filters: DashboardFilters,
  dimension: Dimension,
  query: string
) {
  const all = await getStockVsSales(filters, dimension);
  if (!query.trim()) return all;
  const q = query.trim().toLowerCase();
  return all.filter((r) => r.key.toLowerCase().includes(q));
}

// Pesquisa sempre por produto, com o estoque aberto por tamanho na mesma linha (pedido do
// Rodrigo em 2026-08-12 — antes a aba tinha um seletor Grupo/Produto/Tamanho, mas ele queria ver
// o produto com os tamanhos lado a lado, não trocar de visão). "Total" da quebra por tamanho é a
// mesma soma que currentStock já mostrava — não é outro número, só decomposto.
export async function searchStockVsSalesComTamanhos(filters: DashboardFilters, query: string) {
  const queryTrim = query.trim();
  // getStockVsSales calculado 1x só (era 2x — uma vez pro nome, outra pro tamanho — dobrando o
  // tempo de resposta à toa; achado pelo Rodrigo reclamando que a busca ficou lenta em
  // 2026-09-02). Filtra o resultado já calculado em memória, tanto por nome quanto por tamanho.
  const allBruto = await getStockVsSales(filters, "produto");
  // Líquido (desconta devolução) só aqui, localmente — achado na auditoria Pesquisa/Marketing de
  // 2026-11-26: "Vendido no período" da Pesquisa vinha bruto (unitsSold/revenue de
  // getStockVsSales nunca descontam devolução), inconsistente com Top 10 Mais/Menos Vendidos
  // (líquido desde 2026-08-24) sem nenhum aviso na tela. getStockVsSales é compartilhada com
  // Marketing (que rotula honestamente "Vendido (bruto)" pro mesmo dado) e outras telas
  // (Atacado, Clientes, Custo por Família) — netar dentro dela mudaria o comportamento dessas
  // também. Em vez disso, igual netByReturns faz no resto do Radar, buscamos a devolução por
  // produto no mesmo filtro e descontamos só na cópia usada pela Pesquisa.
  const returnsPorProduto = await getReturnsByDimension(filters, "produto");
  const all = netByReturns(allBruto, returnsPorProduto);

  let rows = all;
  if (queryTrim) {
    const q = queryTrim.toLowerCase();
    const porChave = new Set(all.filter((r) => r.key.toLowerCase().includes(q)).map((r) => r.key));

    // Se o texto digitado bate com um tamanho de verdade (ex: "42", "GG"), também traz produtos
    // que TÊM esse tamanho, mesmo que o nome não bata — pedido do Rodrigo em 2026-09-02.
    // quantidadeDisponivel > 0 — sem isso trazia produto com esse tamanho zerado (a linha
    // existe no StockSnapshot mesmo sem estoque, ver Sugestão de Retirada). Rodrigo quer só o
    // que TEM de verdade nesse tamanho.
    const comEsseTamanho = await prisma.stockSnapshot.findMany({
      where: { ...stockWhere(filters), tamanho: { equals: queryTrim, mode: "insensitive" }, quantidadeDisponivel: { gt: 0 } },
      select: { produto: true },
      distinct: ["produto"],
    });
    for (const r of comEsseTamanho) porChave.add(r.produto);

    rows = all.filter((r) => porChave.has(r.key));
  }
  if (rows.length === 0) return { rows: [], tamanhos: [] as string[] };

  const produtoNames = rows.map((r) => r.key);

  // Só lojas de venda de verdade (não armazéns tipo Defeito/Lixeira/Marketing) — "quanto tem
  // nas lojas" quer dizer ponto de venda, não todo armazenador. Até 2026-11-16 juntava por
  // displayGroup (CD+ATACADO numa linha só, "TVB Site e Atacado") — revertido a pedido do Rodrigo
  // (2026-11-17): ele quer ver Site e Atacado como linhas separadas aqui, não somadas. Store.name
  // do CD é literalmente "TVB Site e Atacado" (confuso sozinho); rótulo vira "TVB Site" só pra
  // essa posição (code "CD"), mesmo padrão já usado em groupStoresForFilter (core.ts).
  const sellingStores = await prisma.store.findMany({ where: { sellsProducts: true } });
  const lojaNameByStoreId = new Map(sellingStores.map((s) => [s.id, s.code === "CD" ? "TVB Site" : s.name]));

  const [stockRows, stockPorLojaRows] = await Promise.all([
    prisma.stockSnapshot.groupBy({
      by: ["produto", "tamanho"],
      where: { ...stockWhere(filters), produto: { in: produtoNames } },
      _sum: { quantidadeDisponivel: true },
    }),
    prisma.stockSnapshot.groupBy({
      by: ["produto", "storeId", "tamanho"],
      where: { ...stockWhere(filters), produto: { in: produtoNames }, storeId: { in: [...lojaNameByStoreId.keys()] } },
      _sum: { quantidadeDisponivel: true },
    }),
  ]);

  const tamanhoSet = new Set<string>();
  const porProdutoTamanho = new Map<string, Map<string, number>>();
  for (const s of stockRows) {
    const tamanho = s.tamanho && s.tamanho.trim() ? s.tamanho : "—";
    tamanhoSet.add(tamanho);
    const map = porProdutoTamanho.get(s.produto) ?? new Map<string, number>();
    map.set(tamanho, (map.get(tamanho) ?? 0) + (s._sum.quantidadeDisponivel ?? 0));
    porProdutoTamanho.set(s.produto, map);
  }

  // Loja -> tamanho -> quantidade, pra abrir o dropdown da Pesquisa mostrando os dois eixos
  // juntos (não só o total da loja) — pedido do Rodrigo depois de ver a primeira versão só com total.
  const porProdutoLoja = new Map<string, Map<string, Map<string, number>>>();
  for (const s of stockPorLojaRows) {
    const lojaNome = lojaNameByStoreId.get(s.storeId);
    if (!lojaNome) continue;
    const tamanho = s.tamanho && s.tamanho.trim() ? s.tamanho : "—";
    const porLoja = porProdutoLoja.get(s.produto) ?? new Map<string, Map<string, number>>();
    const porTamanho = porLoja.get(lojaNome) ?? new Map<string, number>();
    porTamanho.set(tamanho, (porTamanho.get(tamanho) ?? 0) + (s._sum.quantidadeDisponivel ?? 0));
    porLoja.set(lojaNome, porTamanho);
    porProdutoLoja.set(s.produto, porLoja);
  }

  const tamanhos = sortTamanhos([...tamanhoSet]);
  const rowsComTamanhos = rows.map((r) => ({
    ...r,
    porTamanho: porProdutoTamanho.get(r.key) ?? new Map<string, number>(),
    porLoja: porProdutoLoja.get(r.key) ?? new Map<string, Map<string, number>>(),
  }));

  return { rows: rowsComTamanhos, tamanhos };
}

// Acha a regra de mínimo manual mais específica (com coleção bate antes da genérica). Exportada
// pra ser reaproveitada pelo motor de Distribuição (distribuicao-estoque.ts), que precisa do
// mesmo piso de mínimo pra nunca sugerir esvaziar uma loja de origem abaixo do próprio mínimo.
export function matchMinimumRule(
  rules: { storeId: string; grupo: string; tamanho: string; colecao: string | null; valorMinimo: number }[],
  s: { storeId: string; grupo: string; tamanho: string | null; colecao: string | null }
): number | null {
  const exact = rules.find(
    (r) => r.storeId === s.storeId && r.grupo === s.grupo && r.tamanho === s.tamanho && r.colecao === s.colecao
  );
  if (exact) return exact.valorMinimo;
  const generic = rules.find(
    (r) => r.storeId === s.storeId && r.grupo === s.grupo && r.tamanho === s.tamanho && r.colecao === null
  );
  return generic?.valorMinimo ?? null;
}

export async function getReplenishment(filters: Pick<DashboardFilters, "storeIds" | "grupoIn"> & { colecaoIn?: string[] }) {
  // Busca tudo em paralelo para reduzir round-trips e evitar P1017 no Neon.
  const [stockAll, minimumRules, allStores] = await Promise.all([
    latestStockSnapshots(filters),
    prisma.stockMinimumRule.findMany(),
    prisma.store.findMany(),
  ]);
  // Filtro de coleção é pós-fetch (StockSnapshot já vem com colecao selecionado) — evita
  // mexer em stockWhere(), que é usado em vários outros lugares sem esse conceito.
  const stock = filters.colecaoIn?.length ? stockAll.filter((s) => s.colecao && filters.colecaoIn!.includes(s.colecao)) : stockAll;
  const storeName = new Map(allStores.map((s) => [s.id, s.name]));

  // A reposição sempre vem do centro de distribuição ("CD" / TVB Site e Atacado).
  const cdStore = allStores.find((s) => s.code === "CD") ?? null;
  const cdStockByCod = new Map<string, number>();
  if (cdStore) {
    const cdStock = await latestStockSnapshots({ storeIds: [cdStore.id] });
    for (const s of cdStock) cdStockByCod.set(s.cod, s.quantidadeDisponivel);
  }

  // Atacado não é uma loja de varejo com prateleira pra repor (pedido do Rodrigo, 2026-11-16) —
  // opera por pedido negociado direto com o CD, não por reposição automática de estoque mínimo.
  // Mesma exclusão de propósito já aplicada ao CD acima, não uma segunda forma de filtrar loja.
  const atacadoStore = allStores.find((s) => s.code === "ATACADO") ?? null;

  const linhas = stock
    .map((s) => {
      // Regra manual do Rodrigo ganha do estoqueMinimo que vem do DAPIC.
      const estoqueMinimo = matchMinimumRule(minimumRules, s) ?? s.estoqueMinimo;
      return { ...s, estoqueMinimo };
    })
    .filter(
      (s) =>
        s.estoqueMinimo != null &&
        s.quantidadeDisponivel < s.estoqueMinimo &&
        (!cdStore || s.storeId !== cdStore.id) &&
        (!atacadoStore || s.storeId !== atacadoStore.id) &&
        // Menos de 4 unidades na origem = não compensa repor agora.
        (cdStockByCod.get(s.cod) ?? 0) > 3
    )
    .map((s) => {
      const estoqueNaOrigem = cdStockByCod.get(s.cod) ?? 0;
      return {
        storeId: s.storeId,
        // cod = SKU exato (produto+cor+tamanho), exposto pra permitir cruzar esta linha com outros
        // sinais aditivos (mínimo manual por SKU, oportunidade de transferência do motor de
        // Distribuição) sem recalcular nada aqui — ver reposicao-sinais.ts e reposicao/page.tsx.
        cod: s.cod,
        storeName: storeName.get(s.storeId) ?? s.storeId,
        produto: s.produto,
        grupo: s.grupo,
        colecao: s.colecao,
        tamanho: s.tamanho,
        quantidadeDisponivel: s.quantidadeDisponivel,
        estoqueMinimo: s.estoqueMinimo as number,
        necessidadeBruta: (s.estoqueMinimo as number) - s.quantidadeDisponivel,
        origemSugerida: cdStore?.name ?? "—",
        estoqueNaOrigem,
      };
    });

  // Pool compartilhado do CD por cod (achado em auditoria de 2026-11-16, corrigido na época só
  // em getReplenishmentPorVendas abaixo — este modo Mínimo ficou de fora e continuava testando
  // cada loja isoladamente contra o MESMO estoqueNaOrigem, podendo somar mais do que o CD de
  // fato tem quando 2+ lojas pedem o mesmo cod). Mesmo algoritmo: teto de sempre (CD menos 1,
  // nunca zera), decrementado conforme cada loja é servida, maior necessidade primeiro.
  const poolRestantePorCod = new Map<string, number>();
  for (const [cod, qtd] of cdStockByCod) poolRestantePorCod.set(cod, Math.max(qtd - 1, 0));

  const porCod = new Map<string, typeof linhas>();
  for (const l of linhas) {
    const grupo = porCod.get(l.cod) ?? [];
    grupo.push(l);
    porCod.set(l.cod, grupo);
  }

  const faltaPorChave = new Map<string, number>(); // chave storeId::cod -> quantidade alocada
  for (const [cod, grupoLinhas] of porCod) {
    const ordenadas = [...grupoLinhas].sort(
      (a, b) => b.necessidadeBruta - a.necessidadeBruta || a.storeName.localeCompare(b.storeName)
    );
    let restante = poolRestantePorCod.get(cod) ?? 0;
    for (const l of ordenadas) {
      const falta = Math.min(l.necessidadeBruta, restante);
      faltaPorChave.set(`${l.storeId}::${cod}`, falta);
      restante -= falta;
    }
  }

  return linhas
    .map((l) => ({
      storeId: l.storeId,
      cod: l.cod,
      storeName: l.storeName,
      produto: l.produto,
      grupo: l.grupo,
      colecao: l.colecao,
      tamanho: l.tamanho,
      quantidadeDisponivel: l.quantidadeDisponivel,
      estoqueMinimo: l.estoqueMinimo,
      // Reavaliado contra a alocação real do pool: uma loja que entraria na conta isoladamente
      // pode perder a vez pra outra com necessidade maior do mesmo SKU, se o CD não der pros
      // dois — nesse caso falta=0 (nunca promete o que não tem).
      falta: faltaPorChave.get(`${l.storeId}::${l.cod}`) ?? 0,
      origemSugerida: l.origemSugerida,
      estoqueNaOrigem: l.estoqueNaOrigem,
    }))
    .filter((r) => r.falta > 0)
    // Por loja primeiro, depois produto em ordem alfabética (pedido do Rodrigo em 2026-09-15).
    .sort((a, b) => a.storeName.localeCompare(b.storeName) || a.produto.localeCompare(b.produto, "pt-BR"));
}

// Modo "Vendas" da tela de Reposição (2026-09-15, pedido do Rodrigo) — NÃO mexe em
// getReplenishment acima, que continua sendo o modo "Estoque Mínimo" de sempre, inalterado.
// Histórico de ajustes nessa mesma sessão, cada um corrigindo um ponto cego real que o Rodrigo
// achou testando:
// 1) Versão original: "dias de cobertura" com o mínimo como referência extra.
// 2) Simplificado pra: só venda da semana anterior (7 dias) × estoque atual.
// 3) Exceção pro item zerado sem venda na semana (usa o mínimo, senão nunca mais reaparece).
// 4) Mínimo vira piso quando o CD tem folga ("Treko Reverso" sugerindo só 1, achou pouco).
// 5) **2026-09-16**: Rodrigo revisou o resultado depois de rodar um tempo e achou que 71% das
//    sugestões vinham da exceção do mínimo (item zerado), não de giro real — a janela de 7 dias
//    corridos é amostra pequena demais pra produto que vende devagar mas de forma constante (só
//    não vendeu NAQUELA semana específica por acaso). Trocado pra **média semanal calculada
//    sobre as últimas 8 semanas (56 dias)** em vez do literal "última semana" — suaviza semana
//    atípica sem diluir uma mudança real de ritmo, e faz a exceção do mínimo disparar só pra
//    quem realmente não vende há ~2 meses, não por azar de 1 semana.
// Cacheado por filtro (revisão de 2026-12-15, mesmo padrão/TTL de cacheAsync+HEAVY_QUERY_CACHE_MS
// já usado em getStockVsSales acima e em montarComparacao/distribuicao-estoque.ts) — faz 7 queries
// (ver comentários internos), e tanto a tela quanto o export CSV chamavam isso do zero a cada
// carregamento/exportação. O dado por trás (Sale/Return/StockSnapshot) só muda quando o sync roda,
// não durante a navegação do usuário.
export async function getReplenishmentPorVendas(filters: Pick<DashboardFilters, "storeIds" | "grupoIn"> & { colecaoIn?: string[] }) {
  return cacheAsync(`replenishment-por-vendas:${JSON.stringify(filters)}`, HEAVY_QUERY_CACHE_MS, () => getReplenishmentPorVendasSemCache(filters));
}

async function getReplenishmentPorVendasSemCache(
  filters: Pick<DashboardFilters, "storeIds" | "grupoIn"> & { colecaoIn?: string[] }
) {
  // colecaoIn já é aplicado dentro de latestStockSnapshots (via stockWhere, core.ts) — achado na
  // revisão de 2026-12-15: existia um 2º filtro idêntico em JS aqui embaixo (redundante, não era
  // bug, só refazia o mesmo corte 2x) com um comentário desatualizado dizendo que stockWhere não
  // suportava coleção. Removido; stockWhere já cobre.
  const [stock, minimumRules, allStores] = await Promise.all([
    latestStockSnapshots(filters),
    prisma.stockMinimumRule.findMany(),
    prisma.store.findMany(),
  ]);
  const storeName = new Map(allStores.map((s) => [s.id, s.name]));

  const cdStore = allStores.find((s) => s.code === "CD") ?? null;
  const cdStockByCod = new Map<string, number>();
  if (cdStore) {
    const cdStock = await latestStockSnapshots({ storeIds: [cdStore.id] });
    for (const s of cdStock) cdStockByCod.set(s.cod, s.quantidadeDisponivel);
  }

  // Atacado excluído como destino de reposição — mesmo motivo do modo Estoque Mínimo acima
  // (pedido do Rodrigo, 2026-11-16: opera por pedido negociado, não por reposição automática).
  const atacadoStore = allStores.find((s) => s.code === "ATACADO") ?? null;

  // Mesmo piso de "não compensa repor agora" do modo Estoque Mínimo (menos de 4 unidades na
  // origem), aplicado antes de buscar vendas pra não gastar query com quem não vai aparecer.
  const candidatos = stock.filter(
    (s) =>
      (!cdStore || s.storeId !== cdStore.id) &&
      (!atacadoStore || s.storeId !== atacadoStore.id) &&
      (cdStockByCod.get(s.cod) ?? 0) > 3
  );
  if (candidatos.length === 0) return [];

  const storeIds = [...new Set(candidatos.map((s) => s.storeId))];
  const cods = [...new Set(candidatos.map((s) => s.cod))];

  // Janela de giro = últimas 8 semanas (56 dias) corridas até agora — não usa o filtro de Data da
  // tela (esse modo não expõe mais esse filtro).
  const JANELA_GIRO_SEMANAS = 8;
  const JANELA_GIRO_DIAS = JANELA_GIRO_SEMANAS * 7;
  const to = new Date();
  const from = new Date(to.getTime() - JANELA_GIRO_DIAS * 86400000);

  // Correção real (2026-12-08, pedido do Rodrigo): coleção/produto que só começou a vender há
  // poucos dias (ex: 5 dias) tinha a venda real dividida pelas 8 semanas CHEIAS mesmo sem ter 56
  // dias de histórico — diluindo a velocidade real (ex: 20un em 5 dias virava "2,5un/semana" em
  // vez de "28un/semana") e deixando de sinalizar reposição que era real. Mesma classe de
  // correção já aplicada em getVendaMediaDiariaPorCod (compras-inteligencia.ts, usada por Best
  // Seller/Drop): divide pelo nº real de dias desde a 1ª venda, nunca pelos 56 dias cheios quando
  // o histórico é mais curto. Primeira venda SEM filtro de data (histórico completo, não só a
  // janela) — é o único jeito de saber se a janela real é menor que 56 dias.
  const [saleRows, returnRows, primeiraVendaAgg, snapshotsDiarios] = await Promise.all([
    // findMany (não groupBy/_sum) de propósito: precisamos do saleDate de cada venda pra poder
    // descartar, por chave, as que aconteceram ANTES da última zerada com reabastecimento real
    // (ver ultimaZeradaByKey abaixo) — achado 2026-12-08, auditoria pós-fix: sem isso, uma venda
    // de um ciclo zerou/reabasteceu ANTERIOR (fora da janela que diasComDado afirma estar
    // medindo) ainda entrava no numerador, dividida por um diasComDado encurtado pelo ciclo mais
    // recente — inflando mediaVendaSemanal pra posições com 2+ ciclos na janela de 56 dias.
    prisma.sale.findMany({
      where: { status: { not: "Cancelada" }, storeId: { in: storeIds }, cod: { in: cods }, saleDate: { gte: from, lte: to } },
      select: { storeId: true, cod: true, quantidade: true, saleDate: true },
    }),
    // Achado real na revisão completa de 2026-12-15: esta função nunca descontava devolução da
    // venda usada pra medir ritmo — único cálculo de giro do projeto que não fazia isso (ver
    // netByReturns em core.ts, e o mesmo desconto já aplicado em getStockAging logo abaixo,
    // distribuicao-estoque.ts e compras-inteligencia.ts). Um SKU com devolução alta (defeito,
    // tamanho errado) aparecia com mediaVendaSemanal inflada e podia disparar reposição de algo
    // que, na prática, voltou boa parte pro estoque. Mesmo filtro/janela de saleRows acima, pra
    // poder aplicar exatamente o mesmo corte de ultimaZeradaByKey no numerador da devolução.
    prisma.return.findMany({
      where: { status: { not: "Cancelada" }, storeId: { in: storeIds }, cod: { in: cods }, returnDate: { gte: from, lte: to } },
      select: { storeId: true, cod: true, quantidade: true, returnDate: true },
    }),
    prisma.sale.groupBy({
      by: ["storeId", "cod"],
      where: { status: { not: "Cancelada" }, storeId: { in: storeIds }, cod: { in: cods } },
      _min: { saleDate: true },
    }),
    // Achado real em auditoria (2026-12-08, Rodrigo: "Classic ... Grafite" zerada no Leblon
    // pedindo só 1 mesmo tendo voltado a vender bem nos últimos 6 dias) — ver uso de
    // ultimaZeradaByKey abaixo.
    prisma.stockSnapshotDiario.findMany({
      where: { storeId: { in: storeIds }, cod: { in: cods }, data: { gte: from } },
      select: { storeId: true, cod: true, data: true, quantidadeDisponivel: true },
    }),
  ]);
  const primeiraVendaByKey = new Map(primeiraVendaAgg.map((p) => [`${p.storeId}::${p.cod}`, p._min.saleDate]));

  // diasDesdePrimeiraVenda (abaixo) conta "dias desde a 1ª venda", mas não sabe se a loja teve
  // ESTOQUE DISPONÍVEL pra vender durante esse tempo todo — um produto que ficou zerado boa parte
  // da janela e voltou a ter estoque há poucos dias (ex: 6) tinha a venda REAL recente diluída
  // pelos dias inteiros da janela (incluindo os dias zerados), subestimando a velocidade real em
  // várias vezes. Usa o histórico diário real (StockSnapshotDiario, desde 2026-11-23) pra achar o
  // dia mais recente em que a posição ficou zerada DENTRO da janela — a venda só pode refletir
  // ritmo de venda a partir de quando a loja voltou a ter o que vender. Loja/cod sem nenhum dia
  // zerado no histórico disponível não é afetada (mantém o cálculo de sempre).
  //
  // Achado real (2026-12-08, Rodrigo: "Legend Mar" tam.40 parou de pedir QUALQUER reposição
  // depois do fix acima) — um dia zerado só conta como "zerada relevante" se existir um dia
  // DEPOIS dele, dentro do histórico, com estoque de novo positivo (reabastecimento real). Sem
  // essa condição, uma posição que vendeu tudo e está zerada HOJE (zero como CONSEQUÊNCIA da
  // própria venda, não como barreira antes dela) tinha diasComDado zerado pra 0 — zerando
  // mediaVendaSemanal e escondendo a necessidade real por completo.
  const porKeyOrdenado = new Map<string, { data: Date; qtd: number }[]>();
  for (const s of snapshotsDiarios) {
    const key = `${s.storeId}::${s.cod}`;
    const arr = porKeyOrdenado.get(key) ?? [];
    arr.push({ data: s.data, qtd: s.quantidadeDisponivel });
    porKeyOrdenado.set(key, arr);
  }
  const ultimaZeradaByKey = new Map<string, Date>();
  for (const [key, snaps] of porKeyOrdenado) {
    const ordenado = [...snaps].sort((a, b) => a.data.getTime() - b.data.getTime());
    let houveReabastecimentoDepois = false;
    for (let i = ordenado.length - 1; i >= 0; i--) {
      if (ordenado[i].qtd > 0) {
        houveReabastecimentoDepois = true;
        continue;
      }
      if (houveReabastecimentoDepois) {
        ultimaZeradaByKey.set(key, ordenado[i].data);
        break;
      }
    }
  }

  // Venda real por posição, descartando (por chave) qualquer venda ANTERIOR à última zerada com
  // reabastecimento real — mesmo corte que diasComDado já respeita, agora também no numerador.
  // Sem corte na chave (loja/cod sem nenhuma zerada relevante no histórico disponível): soma tudo
  // normalmente, igual sempre somou.
  const vendasBrutasByKey = new Map<string, number>();
  for (const r of saleRows) {
    const key = `${r.storeId}::${r.cod}`;
    const corte = ultimaZeradaByKey.get(key);
    if (corte && r.saleDate <= corte) continue;
    vendasBrutasByKey.set(key, (vendasBrutasByKey.get(key) ?? 0) + r.quantidade);
  }
  // Devolução líquida da venda (ver comentário na query acima) — MESMO corte de ultimaZeradaByKey
  // aplicado na devolução: uma devolução de um ciclo anterior já descartado não deveria abater a
  // venda do ciclo novo que está sendo medido agora.
  const devolucaoByKey = new Map<string, number>();
  for (const r of returnRows) {
    const key = `${r.storeId}::${r.cod}`;
    const corte = ultimaZeradaByKey.get(key);
    if (corte && r.returnDate <= corte) continue;
    devolucaoByKey.set(key, (devolucaoByKey.get(key) ?? 0) + r.quantidade);
  }
  const vendasByKey = new Map<string, number>();
  for (const key of vendasBrutasByKey.keys()) {
    vendasByKey.set(key, Math.max(0, (vendasBrutasByKey.get(key) ?? 0) - (devolucaoByKey.get(key) ?? 0)));
  }

  // Necessidade bruta por linha, SEM AINDA aplicar o teto do CD — o teto agora é compartilhado
  // entre todas as lojas que pedem o mesmo cod na mesma rodada (ver pool mais abaixo), em vez de
  // cada linha testar isoladamente contra o MESMO cdStockByCod. BUG REAL achado em auditoria
  // (2026-11-16): antes, 3 lojas pedindo o mesmo SKU podiam somar mais do que o CD de fato tinha
  // — ex. real do banco: CD com 7un. de "Ultra Light Marrocos" tam. 40 (teto sem zerar = 6), e a
  // função recomendava Barra=4 + Leblon=4 + Rio Sul=4 = 12un., quase o dobro do que existia.
  const linhas = candidatos.map((s) => {
    const estoqueNaOrigem = cdStockByCod.get(s.cod) ?? 0;
    const key = `${s.storeId}::${s.cod}`;
    const vendasNoPeriodo = vendasByKey.get(key) ?? 0;
    const devolucoesNoPeriodo = devolucaoByKey.get(key) ?? 0;
    // Dias reais de histórico disponível (nunca mais que a janela de 8 semanas, 0 quando nunca
    // vendeu) — mesmo padrão de getVendaMediaDiariaPorCod/compras-inteligencia.ts. diasComDado=0
    // guarda contra divisão por zero (mediaVendaSemanal cai pra 0, igual ao padrão já usado lá).
    const primeiraVenda = primeiraVendaByKey.get(key);
    const diasDesdePrimeiraVenda = primeiraVenda ? Math.floor((to.getTime() - primeiraVenda.getTime()) / 86_400_000) : 0;
    const ultimaZerada = ultimaZeradaByKey.get(key);
    const diasDesdeUltimaZerada = ultimaZerada ? Math.floor((to.getTime() - ultimaZerada.getTime()) / 86_400_000) : null;
    const diasComDado = Math.min(
      diasDesdePrimeiraVenda,
      diasDesdeUltimaZerada ?? Infinity,
      JANELA_GIRO_DIAS
    );
    const mediaVendaSemanalBruta = diasComDado > 0 ? (vendasNoPeriodo / diasComDado) * 7 : 0;
    // Achado real (2026-12-08, Rodrigo: "Legend Mar" tam.40 lançado há 3 dias, vendeu 6un e a
    // sugestão extrapolava pra "14/semana" sem nenhuma base real pra isso) — com amostra curta
    // (< MINIMO_DIAS_CONFIAVEL dias), nunca extrapola a venda pra além do que JÁ foi vendido de
    // verdade. Uma alocação nova vendendo rápido não é prova de ritmo semanal sustentado; só
    // passa a confiar na extrapolação linear depois de ter dias suficientes de dado real.
    const MINIMO_DIAS_CONFIAVEL = 7;
    const mediaVendaSemanal =
      diasComDado > 0 && diasComDado < MINIMO_DIAS_CONFIAVEL
        ? Math.min(mediaVendaSemanalBruta, vendasNoPeriodo)
        : mediaVendaSemanalBruta;
    // Só é "sem dado confiável pra medir demanda" quando também está zerado — item com 5
    // unidades em estoque que não vendeu em 8 semanas não é falta de estoque pra vender, é
    // falta de demanda mesmo, não deveria repor (bug introduzido na reescrita de 2026-09-16,
    // achado pelo Rodrigo: "Boné Atlantico" na Barra tinha 5 em estoque, vendeu 0, e mesmo
    // assim pedia repor 5 só porque o mínimo era maior).
    const semGiroNoPeriodo = vendasNoPeriodo === 0 && s.quantidadeDisponivel === 0;
    const precisaReporPelaVenda = mediaVendaSemanal > s.quantidadeDisponivel;

    const estoqueMinimo = matchMinimumRule(minimumRules, s) ?? s.estoqueMinimo;
    const necessidadeMinimo = estoqueMinimo != null ? estoqueMinimo - s.quantidadeDisponivel : null;

    // Nunca zera o CD (pedido do Rodrigo em 2026-09-15) — o teto é o estoque do CD menos 1.
    const tetoSemZerarCD = Math.max(estoqueNaOrigem - 1, 0);
    // "CD tem de sobra" = dá pra cobrir o mínimo cadastrado inteiro sem chegar perto do teto.
    const cdTemDeSobra = necessidadeMinimo != null && necessidadeMinimo > 0 && tetoSemZerarCD >= necessidadeMinimo;

    let precisaRepor: boolean;
    let necessidade: number;
    if (semGiroNoPeriodo) {
      // Não vendeu NADA em 8 semanas — sem dado de venda confiável pra basear a conta. Só
      // repõe se existir mínimo cadastrado e o CD aguentar cobrir ele inteiro.
      precisaRepor = cdTemDeSobra;
      necessidade = necessidadeMinimo ?? 0;
    } else if (precisaReporPelaVenda) {
      precisaRepor = true;
      // CD com folga e mínimo pedindo mais que o ritmo médio de venda? Usa o mínimo (pedido do
      // Rodrigo: "se tiver muito em estoque, vale a pena colocar o mínimo"). Senão, só a venda.
      necessidade =
        cdTemDeSobra && necessidadeMinimo !== null
          ? Math.max(mediaVendaSemanal - s.quantidadeDisponivel, necessidadeMinimo)
          : mediaVendaSemanal - s.quantidadeDisponivel;
    } else {
      precisaRepor = false;
      necessidade = 0;
    }

    const necessidadeBruta = precisaRepor ? Math.max(Math.ceil(necessidade), 1) : 0;

    return {
      storeId: s.storeId,
      cod: s.cod,
      storeName: storeName.get(s.storeId) ?? s.storeId,
      produto: s.produto,
      grupo: s.grupo,
      colecao: s.colecao,
      tamanho: s.tamanho,
      quantidadeDisponivel: s.quantidadeDisponivel,
      vendasNoPeriodo,
      // Devoluções já descontadas de vendasNoPeriodo/mediaVendaSemanal (ver devolucaoByKey acima)
      // — exposta à parte pra transparência: ajuda a entender por que um SKU com devolução alta
      // não dispara reposição mesmo tendo saído "bastante" bruto do estoque.
      devolucoesNoPeriodo,
      mediaVendaSemanal: Math.round(mediaVendaSemanal * 10) / 10,
      // Dias reais usados pra calcular mediaVendaSemanal — < JANELA_GIRO_DIAS sinaliza amostra
      // parcial (produto/coleção novo, ainda sem 8 semanas de histórico). Nunca escondido: UI usa
      // isso pra avisar em vez de deixar a média parecer uma certeza de 8 semanas completas.
      diasComDado,
      semGiroNoPeriodo,
      necessidadeBruta,
      precisaRepor,
      origemSugerida: cdStore?.name ?? "—",
      estoqueNaOrigem,
    };
  });

  // Pool compartilhado do CD por cod — mesmo teto de sempre (estoque do CD menos 1, nunca zera),
  // mas agora DECREMENTADO conforme cada loja é servida, em vez de cada linha testar contra o
  // mesmo total isoladamente (era exatamente isso que permitia a dupla alocação do bug acima).
  // Dentro do mesmo cod, quem tem a maior necessidade bruta é atendido primeiro — prioriza a loja
  // com o furo real maior em vez de ordem arbitrária; empate quebrado por nome da loja, pra
  // resultado determinístico.
  const poolRestantePorCod = new Map<string, number>();
  for (const [cod, qtd] of cdStockByCod) poolRestantePorCod.set(cod, Math.max(qtd - 1, 0));

  const porCod = new Map<string, typeof linhas>();
  for (const l of linhas) {
    if (!l.precisaRepor) continue;
    const grupo = porCod.get(l.cod) ?? [];
    grupo.push(l);
    porCod.set(l.cod, grupo);
  }

  const faltaPorChave = new Map<string, number>(); // chave storeId::cod -> quantidade alocada
  for (const [cod, grupoLinhas] of porCod) {
    const ordenadas = [...grupoLinhas].sort(
      (a, b) => b.necessidadeBruta - a.necessidadeBruta || a.storeName.localeCompare(b.storeName)
    );
    let restante = poolRestantePorCod.get(cod) ?? 0;
    for (const l of ordenadas) {
      const falta = Math.min(l.necessidadeBruta, restante);
      faltaPorChave.set(`${l.storeId}::${cod}`, falta);
      restante -= falta;
    }
  }

  return linhas
    .filter((l) => l.precisaRepor)
    .map((l) => {
      const falta = faltaPorChave.get(`${l.storeId}::${l.cod}`) ?? 0;
      return {
        storeId: l.storeId,
        // cod = SKU exato (produto+cor+tamanho) — mesmo motivo do modo Estoque Mínimo acima (ver
        // comentário em getReplenishment): permite cruzar com sinais aditivos sem recalcular nada.
        cod: l.cod,
        storeName: l.storeName,
        produto: l.produto,
        grupo: l.grupo,
        colecao: l.colecao,
        tamanho: l.tamanho,
        quantidadeDisponivel: l.quantidadeDisponivel,
        vendasNoPeriodo: l.vendasNoPeriodo,
        devolucoesNoPeriodo: l.devolucoesNoPeriodo,
        mediaVendaSemanal: l.mediaVendaSemanal,
        diasComDado: l.diasComDado,
        semGiroNoPeriodo: l.semGiroNoPeriodo,
        falta,
        // Reavaliado contra a alocação real do pool: uma loja que entraria na conta isoladamente
        // pode perder a vez pra outra com necessidade maior do mesmo SKU, se o CD não der pros
        // dois — nesse caso falta=0 aqui e a linha não aparece (nunca promete o que não tem).
        precisaRepor: falta > 0,
        origemSugerida: l.origemSugerida,
        estoqueNaOrigem: l.estoqueNaOrigem,
      };
    })
    .filter((r) => r.precisaRepor)
    // Por loja primeiro, depois produto em ordem alfabética (pedido do Rodrigo em 2026-09-15).
    .sort((a, b) => a.storeName.localeCompare(b.storeName) || a.produto.localeCompare(b.produto, "pt-BR"));
}

// Envelhecimento de estoque: pra cada item com estoque > 0, olha o histórico TODO de vendas
// (não só o período filtrado) pra achar a primeira e a última venda daquele produto naquela
// loja. "Dias desde a 1ª venda" é o sinal principal pedido pelo Rodrigo — mostra desde quando
// aquele produto realmente começou a vender, não só se parou de vender recentemente.
export async function getStockAging(
  filters: Pick<DashboardFilters, "storeIds" | "grupoIn" | "tabelasPreco">
) {
  const stock = (await latestStockSnapshots(filters)).filter((s) => s.quantidadeDisponivel > 0);
  if (stock.length === 0) return [];

  const storeIds = [...new Set(stock.map((s) => s.storeId))];
  const cods = [...new Set(stock.map((s) => s.cod))];

  // Sell-through é da empresa inteira, não da loja da linha (mesmo motivo do getStockVsSales,
  // ver comentário lá) — soma vendido/estoque por SKU (cod) em TODAS as lojas, ignorando o
  // storeId da linha. "Estoque disponível" continua sendo o da loja específica (isso sim é por
  // loja de propósito, é a coluna que mostra o que tem parado ali).
  const [saleAgg, saleAggEmpresaToda, returnAggEmpresaToda, stockEmpresaToda, producedAgg, stores] = await Promise.all([
    prisma.sale.groupBy({
      by: ["storeId", "cod"],
      where: {
        status: { not: "Cancelada" },
        storeId: { in: storeIds },
        cod: { in: cods },
        // Correção 2026-12-07 (achado da auditoria "evolução completa"): tabelaPreco estrita aqui,
        // sem o OR-com-null que saleWhere() exige (null = dado ainda não inferido, nunca "tabela
        // proibida"). Validado contra o dev: boa parte das vendas tem tabelaPreco=null — filtrar
        // Envelhecimento por Tabela de Preço perdia essas vendas no cálculo de 1ª/última
        // venda/total vendido por linha.
        ...(filters.tabelasPreco !== undefined
          ? { OR: [{ tabelaPreco: { in: filters.tabelasPreco } }, { tabelaPreco: null }] }
          : {}),
      },
      _min: { saleDate: true },
      _max: { saleDate: true },
      _sum: { quantidade: true },
    }),
    // Empresa toda de verdade (2026-10-01, pedido do Rodrigo): ignora tabelasPreco também, não só
    // storeId — a maioria das páginas usa getTabelaPrecoRestrictionSemAtacado (exclui "Tabela
    // atacado" por padrão), então filtrar por esse campo aqui vazava a mesma exclusão pro
    // sell-through "empresa inteira", que deveria ser igual não importa o canal.
    prisma.sale.groupBy({
      by: ["cod"],
      where: {
        status: { not: "Cancelada" },
        cod: { in: cods },
      },
      _sum: { quantidade: true },
    }),
    // Achado em auditoria (2026-11-28, mesma classe de bug já corrigida em Resumo do
    // Dia/Lâmina Mensal/Clientes/Mapa de Compras/Distribuição/Avaliação Retrospectiva/Estoque
    // Mínimo Manual): vendidoEmpresaTodaByCod (abaixo) alimentava resolveSellThrough com venda
    // BRUTA — único lugar do sell-through "empresa inteira" que ainda não descontava devolução.
    prisma.return.groupBy({
      by: ["cod"],
      where: { status: { not: "Cancelada" }, cod: { in: cods } },
      _sum: { quantidade: true },
    }),
    latestStockSnapshots({ grupoIn: filters.grupoIn }),
    prisma.productionOrder.groupBy({ by: ["cod"], where: { cod: { in: cods } }, _sum: { quantidade: true } }),
    prisma.store.findMany({ where: { id: { in: storeIds } } }),
  ]);

  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const saleByKey = new Map(saleAgg.map((s) => [`${s.storeId}::${s.cod}`, s]));
  const devolvidoEmpresaTodaByCod = new Map(returnAggEmpresaToda.map((r) => [r.cod, r._sum.quantidade ?? 0]));
  // Líquido de devolução (Math.max(0, ...), mesmo padrão de getStockVsSales acima).
  const vendidoEmpresaTodaByCod = new Map(
    saleAggEmpresaToda.map((s) => [s.cod, Math.max(0, (s._sum.quantidade ?? 0) - (devolvidoEmpresaTodaByCod.get(s.cod) ?? 0))])
  );
  const produzidoByCod = new Map(producedAgg.map((p) => [p.cod, p._sum.quantidade ?? 0]));
  const estoqueEmpresaTodaByCod = new Map<string, number>();
  for (const s of stockEmpresaToda) {
    estoqueEmpresaTodaByCod.set(s.cod, (estoqueEmpresaTodaByCod.get(s.cod) ?? 0) + s.quantidadeDisponivel);
  }

  const today = new Date();
  const daysSince = (d: Date | null | undefined) =>
    d ? Math.floor((today.getTime() - d.getTime()) / 86_400_000) : null;

  return stock
    .map((s) => {
      const sale = saleByKey.get(`${s.storeId}::${s.cod}`);
      const primeiraVenda = sale?._min.saleDate ?? null;
      const ultimaVenda = sale?._max.saleDate ?? null;
      const totalVendido = sale?._sum.quantidade ?? 0;
      const sellThroughRate = resolveSellThrough(
        vendidoEmpresaTodaByCod.get(s.cod) ?? 0,
        estoqueEmpresaTodaByCod.get(s.cod) ?? 0,
        produzidoByCod.get(s.cod) ?? 0
      );
      return {
        storeName: storeName.get(s.storeId) ?? s.storeId,
        produto: s.produto,
        grupo: s.grupo,
        colecao: s.colecao ?? null,
        tamanho: s.tamanho,
        quantidadeDisponivel: s.quantidadeDisponivel,
        primeiraVenda,
        ultimaVenda,
        diasDesdePrimeiraVenda: daysSince(primeiraVenda),
        diasDesdeUltimaVenda: daysSince(ultimaVenda),
        totalVendido,
        sellThroughRate,
        // Valor imobilizado NESTA linha (loja+produto+tamanho) — pedido de "unificar estoque
        // parado + valor imobilizado" (missão "evolução completa", Pilar II, item #4 da matriz).
        // Null quando o StockSnapshot não tem valorCusto (nunca assumido como R$0 — governança de
        // dado, mesmo padrão de SugestaoBestSeller.valorEstoqueAtual em compras-inteligencia.ts).
        valorImobilizado: s.valorCusto != null ? s.valorCusto * s.quantidadeDisponivel : null,
      };
    })
    .sort((a, b) => (b.diasDesdePrimeiraVenda ?? 999999) - (a.diasDesdePrimeiraVenda ?? 999999));
}

// Preço de tabela "Tabela varejo" por cod (IdGradeProduto), pro valor de venda estimado do
// estoque na aba Estoque Atual (pedido do Rodrigo em 2026-09-08: preço de venda varejo do lado
// do de custo). Reaproveita o PriceCatalogCache já mantido pelo sync (ver
// connectors/tabela-preco.ts) — o preço de cada tabela é o mesmo catálogo nacional independente
// de qual loja fez a sync, confirmado comparando "cd-atacado" com "leblon" pro mesmo cod. Usa
// "cd-atacado" por ser o cache mais completo (site+atacado enxerga todas as tabelas).
let varejoPriceMapCache: { at: number; map: Map<string, number> } | null = null;
const VAREJO_PRICE_CACHE_MS = 5 * 60 * 1000;

export async function getVarejoPriceMap(): Promise<Map<string, number>> {
  if (varejoPriceMapCache && Date.now() - varejoPriceMapCache.at < VAREJO_PRICE_CACHE_MS) {
    return varejoPriceMapCache.map;
  }
  const cache =
    (await prisma.priceCatalogCache.findUnique({ where: { clientLabel: "cd-atacado" } })) ??
    (await prisma.priceCatalogCache.findFirst());
  const map = new Map<string, number>();
  if (cache) {
    const data = cache.data as Record<string, { table: string; valor: number }[]>;
    for (const [cod, options] of Object.entries(data)) {
      const varejo = options.find((o) => o.table === "Tabela varejo");
      if (varejo) map.set(cod, varejo.valor);
    }
  }
  varejoPriceMapCache = { at: Date.now(), map };
  return map;
}

export async function getEstoqueAtual(filters: Pick<DashboardFilters, "storeIds" | "grupoIn">, dimension: Dimension) {
  const [stock, varejoPrices] = await Promise.all([latestStockSnapshots(filters), getVarejoPriceMap()]);

  const byKey = new Map<string, { quantidade: number; valorCusto: number; valorVenda: number; semCustoCount: number }>();
  for (const s of stock) {
    const key = dimensionKey(dimension, s);
    const acc = byKey.get(key) ?? { quantidade: 0, valorCusto: 0, valorVenda: 0, semCustoCount: 0 };
    acc.quantidade += s.quantidadeDisponivel;
    // Correção 2026-12-07 (varredura sistemática pelo princípio "nunca trate custo ausente como 0
    // silenciosamente", já aplicado em compras-inteligencia.ts/getStockAging): a soma em si
    // continua igual (linha sem custo sempre contribuía 0 pro total, matematicamente correto),
    // mas agora conta quantas linhas ficaram de fora — sem isso, um totalCusto baixo por SKUs sem
    // custo cadastrado parecia "estoque de baixo valor" em vez de "dado incompleto".
    if (s.valorCusto == null) acc.semCustoCount += 1;
    acc.valorCusto += (s.valorCusto ?? 0) * s.quantidadeDisponivel;
    acc.valorVenda += (varejoPrices.get(s.cod) ?? 0) * s.quantidadeDisponivel;
    byKey.set(key, acc);
  }

  return [...byKey.entries()]
    .map(([key, v]) => ({ key, quantidade: v.quantidade, valorCusto: v.valorCusto, valorVenda: v.valorVenda, semCustoCount: v.semCustoCount }))
    .sort((a, b) => b.quantidade - a.quantidade);
}

// Produtos dentro de cada grupo — usado pra expandir um grupo na aba Estoque Atual,
// igual ao padrão getSalesByGrupoProduto/getGiftsByGrupoProduto.
export async function getEstoqueAtualPorGrupoProduto(filters: Pick<DashboardFilters, "storeIds" | "grupoIn">) {
  const [stock, varejoPrices] = await Promise.all([latestStockSnapshots(filters), getVarejoPriceMap()]);
  // Chave composta separada — evita depender de split de string no nome do produto.
  const byKey = new Map<string, { grupo: string; produto: string; quantidade: number; valorCusto: number; valorVenda: number; semCustoCount: number }>();
  for (const s of stock) {
    const mapKey = `${s.grupo}\x00${s.produto}`;
    const acc = byKey.get(mapKey) ?? { grupo: s.grupo, produto: s.produto, quantidade: 0, valorCusto: 0, valorVenda: 0, semCustoCount: 0 };
    acc.quantidade += s.quantidadeDisponivel;
    // Mesmo princípio de getEstoqueAtual acima — nunca esconder quantas linhas ficaram sem custo.
    if (s.valorCusto == null) acc.semCustoCount += 1;
    acc.valorCusto += (s.valorCusto ?? 0) * s.quantidadeDisponivel;
    acc.valorVenda += (varejoPrices.get(s.cod) ?? 0) * s.quantidadeDisponivel;
    byKey.set(mapKey, acc);
  }
  return [...byKey.values()]
    .map((v) => ({
      grupo: v.grupo,
      produto: v.produto,
      // Chave de IDENTIDADE composta grupo+produto — mesma correção/motivo de
      // getSalesByGrupoProduto (vendas.ts): nome de produto não é único entre grupos, usar só
      // `v.produto` como `key` fazia o lookup de estoque (estoqueByProduto em
      // top-mais-vendidos/top-menos-vendidos) misturar estoque de produtos de grupos diferentes
      // com o mesmo nome. A AGREGAÇÃO em si (byKey acima) já era por grupo+produto; só o `key`
      // exposto estava errado.
      key: `${v.grupo}::${v.produto}`,
      quantidade: v.quantidade,
      valorCusto: v.valorCusto,
      valorVenda: v.valorVenda,
      semCustoCount: v.semCustoCount,
    }))
    .sort((a, b) => b.quantidade - a.quantidade);
}

// Produtos dentro de cada tamanho — mesmo padrão de getEstoqueAtualPorGrupoProduto, só que a
// chave de agrupamento é tamanho em vez de grupo. Pedido do Rodrigo em 2026-10-06: na visão
// "Tamanho" da aba Estoque Atual, "42" sozinho mistura produto de várias famílias — ele quer
// escolher um tamanho e ver quais produtos têm estoque nele.
export async function getEstoqueAtualPorTamanhoProduto(filters: Pick<DashboardFilters, "storeIds" | "grupoIn">) {
  const [stock, varejoPrices] = await Promise.all([latestStockSnapshots(filters), getVarejoPriceMap()]);
  const byKey = new Map<string, { tamanho: string; produto: string; quantidade: number; valorCusto: number; valorVenda: number; semCustoCount: number }>();
  for (const s of stock) {
    const tamanho = s.tamanho && s.tamanho.trim() ? s.tamanho : "—";
    const mapKey = `${tamanho}\x00${s.produto}`;
    const acc = byKey.get(mapKey) ?? { tamanho, produto: s.produto, quantidade: 0, valorCusto: 0, valorVenda: 0, semCustoCount: 0 };
    acc.quantidade += s.quantidadeDisponivel;
    // Mesmo princípio de getEstoqueAtual acima.
    if (s.valorCusto == null) acc.semCustoCount += 1;
    acc.valorCusto += (s.valorCusto ?? 0) * s.quantidadeDisponivel;
    acc.valorVenda += (varejoPrices.get(s.cod) ?? 0) * s.quantidadeDisponivel;
    byKey.set(mapKey, acc);
  }
  return [...byKey.values()]
    .map((v) => ({ tamanho: v.tamanho, key: v.produto, quantidade: v.quantidade, valorCusto: v.valorCusto, valorVenda: v.valorVenda, semCustoCount: v.semCustoCount }))
    .sort((a, b) => b.quantidade - a.quantidade);
}

// Distribuição de estoque por armazenador — pra gráfico de pizza (% de peças por loja/armazém).
// Respeita o mesmo filtro de Loja do topo da página (storeIds) — antes ignorava e sempre
// mostrava todo mundo, mesmo filtrando a tabela abaixo.
export async function getEstoquePorArmazenador(filters: Pick<DashboardFilters, "storeIds" | "grupoIn"> = {}) {
  const stock = await latestStockSnapshots(filters);
  const stores = await prisma.store.findMany();
  const storeName = new Map(stores.map((s) => [s.id, s.name]));

  const byStore = new Map<string, number>();
  for (const s of stock) {
    const name = storeName.get(s.storeId) ?? s.storeId;
    byStore.set(name, (byStore.get(name) ?? 0) + s.quantidadeDisponivel);
  }

  const total = [...byStore.values()].reduce((sum, v) => sum + v, 0);
  return [...byStore.entries()]
    .map(([storeName, quantidade]) => ({
      storeName,
      quantidade,
      percentual: total > 0 ? (quantidade / total) * 100 : 0,
    }))
    .sort((a, b) => b.quantidade - a.quantidade);
}

export type SugestaoRetirada = {
  storeId: string;
  loja: string;
  grupo: string;
  produto: string;
  tamanhosTotal: number;
  tamanhosZerados: number;
  pctQuebrada: number; // 0-100
  estoqueRestante: number;
  tamanhosComEstoque: { tamanho: string; quantidade: number }[];
};

// Limiar de "grade quebrada" — pedido do Rodrigo em 2026-09-02: inicialmente 60%, baixado pra
// 40% (mesmo dia) pra pegar mais cedo. 40% ou mais dos tamanhos de um produto zerados NUMA LOJA
// sugere retirar o que sobrou de lá (grade incompleta vende mal e ocupa espaço). Deliberadamente
// só olha a grade da PRÓPRIA loja, sem comparar com outras lojas nem com o CD ("não tem que
// comparar loja com loja ou loja com CD" — instrução direta dele).
const LIMIAR_GRADE_QUEBRADA = 0.4;

export async function getSugestoesRetiradaEstoque(
  filters: Pick<DashboardFilters, "storeIds" | "grupoIn" | "colecaoIn">
): Promise<SugestaoRetirada[]> {
  // Fora o CD/Site e Atacado — pedido do Rodrigo em 2026-09-02: "retirar da loja" é sobre
  // espaço físico de prateleira, não faz sentido pro estoque do site/depósito central.
  const sellingStores = await prisma.store.findMany({
    where: {
      sellsProducts: true,
      code: { not: "CD" },
      ...(filters.storeIds !== undefined ? { id: { in: filters.storeIds } } : {}),
    },
  });
  const storeIds = sellingStores.map((s) => s.id);
  const storeNameById = new Map(sellingStores.map((s) => [s.id, s.displayGroup ?? s.name]));

  const rows = await prisma.stockSnapshot.findMany({
    where: {
      storeId: { in: storeIds },
      grupo: { not: "(sem grupo)" },
      ...(filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {}),
      ...(filters.colecaoIn ? { colecao: { in: filters.colecaoIn } } : {}),
    },
    select: { storeId: true, grupo: true, produto: true, tamanho: true, quantidadeDisponivel: true },
  });

  const porChave = new Map<
    string,
    { storeId: string; grupo: string; produto: string; tamanhos: { tamanho: string; quantidade: number }[] }
  >();
  for (const r of rows) {
    const key = `${r.storeId}::${r.produto}`;
    const cur = porChave.get(key) ?? { storeId: r.storeId, grupo: r.grupo, produto: r.produto, tamanhos: [] };
    cur.tamanhos.push({ tamanho: r.tamanho ?? "—", quantidade: r.quantidadeDisponivel });
    porChave.set(key, cur);
  }

  const sugestoes: SugestaoRetirada[] = [];
  for (const { storeId, grupo, produto, tamanhos } of porChave.values()) {
    // Grade de 1 tamanho só não tem o que "quebrar" — não é o caso que o Rodrigo descreveu.
    if (tamanhos.length < 2) continue;
    const zerados = tamanhos.filter((t) => t.quantidade === 0).length;
    const pct = zerados / tamanhos.length;
    // 40% ou mais zerado já entra (inclusive, não só acima de 40% — confirmado com o Rodrigo).
    // (Texto corrigido em 2026-11-25: dizia "60%" por engano, desatualizado desde que
    // LIMIAR_GRADE_QUEBRADA foi baixado de 60% pra 40% no mesmo dia em que foi criado — ver
    // comentário da constante acima.)
    if (pct < LIMIAR_GRADE_QUEBRADA) continue;
    const tamanhosComEstoque = tamanhos.filter((t) => t.quantidade > 0);
    const estoqueRestante = tamanhosComEstoque.reduce((s, t) => s + t.quantidade, 0);
    // Sem estoque nenhum sobrando não tem o que retirar — já é "sem estoque", outro problema.
    if (estoqueRestante === 0) continue;
    sugestoes.push({
      storeId,
      loja: storeNameById.get(storeId) ?? storeId,
      grupo,
      produto,
      tamanhosTotal: tamanhos.length,
      tamanhosZerados: zerados,
      pctQuebrada: pct * 100,
      estoqueRestante,
      tamanhosComEstoque: sortTamanhos(tamanhosComEstoque.map((t) => t.tamanho)).map(
        (tamanho) => tamanhosComEstoque.find((t) => t.tamanho === tamanho)!
      ),
    });
  }

  return sugestoes.sort((a, b) => b.pctQuebrada - a.pctQuebrada || a.estoqueRestante - b.estoqueRestante);
}

// Grade de tamanho por texto de busca (grupo OU produto, contém, sem acento/case) — usada pela
// API do GPT (/api/gpt), pedido do Rodrigo em 2026-09-08: perguntar "qual a grade de tal produto"
// e ver, por loja, quanto tem de cada tamanho (incluindo os zerados), não só quem já está
// "quebrado" acima do limiar (diferente de getSugestoesRetiradaEstoque, que só lista candidato a
// retirada). Casa tanto "Classic Lisa" (grupo, agrega as cores todas) quanto "Classic Blue"
// (produto específico).
export async function getGradeTamanhoBusca(query: string, filters: Pick<DashboardFilters, "storeIds">) {
  const sellingStores = await prisma.store.findMany({
    where: {
      sellsProducts: true,
      code: { not: "CD" },
      ...(filters.storeIds !== undefined ? { id: { in: filters.storeIds } } : {}),
    },
  });
  const storeIds = sellingStores.map((s) => s.id);
  const storeNameById = new Map(sellingStores.map((s) => [s.id, s.displayGroup ?? s.name]));

  const rows = await prisma.stockSnapshot.findMany({
    where: {
      storeId: { in: storeIds },
      grupo: { not: "(sem grupo)" },
      OR: [
        { grupo: { contains: query, mode: "insensitive" } },
        { produto: { contains: query, mode: "insensitive" } },
      ],
    },
    select: { storeId: true, tamanho: true, quantidadeDisponivel: true },
  });

  const porLoja = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const tamanho = r.tamanho ?? "—";
    const tamanhos = porLoja.get(r.storeId) ?? new Map<string, number>();
    tamanhos.set(tamanho, (tamanhos.get(tamanho) ?? 0) + r.quantidadeDisponivel);
    porLoja.set(r.storeId, tamanhos);
  }

  return [...porLoja.entries()]
    .map(([storeId, tamanhosMap]) => {
      const tamanhos = sortTamanhos([...tamanhosMap.keys()]).map((t) => ({ tamanho: t, quantidade: tamanhosMap.get(t)! }));
      const zerados = tamanhos.filter((t) => t.quantidade === 0).length;
      return {
        loja: storeNameById.get(storeId) ?? storeId,
        tamanhos,
        tamanhosZerados: zerados,
        tamanhosTotal: tamanhos.length,
        pctQuebrada: tamanhos.length > 0 ? Math.round((zerados / tamanhos.length) * 1000) / 10 : 0,
        gradeQuebrada: tamanhos.length > 0 && zerados / tamanhos.length >= LIMIAR_GRADE_QUEBRADA,
      };
    })
    .sort((a, b) => b.pctQuebrada - a.pctQuebrada);
}

export type MesMapaCompras = {
  mes: string; // "2025-09"
  tipo: "realizado" | "projetado";
  estoqueInicial: number;
  // Total que realmente entrou no estoque naquele mês (correção do Rodrigo em 2026-09-03: "faça a
  // conta correto" — estoque físico nunca foi negativo, então "Recebimento" tem que ser o total
  // verdadeiro, não só a fatia que a ordem de produção enxerga). Nos meses realizados = produção
  // interna registrada + o que precisou ter entrado por fora disso (comprado pronto de
  // fornecedor, por exemplo — grupos como Bola/Parafina/Chapéu não passam por ordem de produção
  // NENHUMA e mesmo assim têm estoque e venda, prova de que existe entrada por outro canal que o
  // DAPIC não expõe como endpoint separado). Nos meses futuros = "Falta comprar" do próprio mês
  // (a compra recomendada, assumida como feita na hora).
  recebimento: number;
  vendas: number;
  bonificacoes: number;
  estoqueFinal: number;
  estoqueIdeal: number;
  // Meses de cobertura no início do mês (estoqueInicial ÷ vendas) — derivado, não é projeção
  // própria. Trocado de estoqueFinal pra estoqueInicial em 2026-09-08 a pedido do Rodrigo, pra
  // bater com a convenção de "cobertura" usada no resto do app (estoque que já tinha ÷ ritmo de
  // venda — ver diasCobertura em getReplenishmentRisk).
  coberturaAtual: number | null;
  faltaComprar: number;
};

export type MapaComprasProduto = {
  produto: string;
  meses: MesMapaCompras[];
};

export type MapaComprasGrupo = {
  grupo: string;
  coberturaMeses: number;
  meses: MesMapaCompras[];
  produtos: MapaComprasProduto[];
  // Aditivo (evolução do Mapa de Compras, 2026-11-27) — opcional pra nunca quebrar quem já monta
  // MapaComprasGrupo à mão (ex: fixtures de teste de particionarMatrizCompras). Receita líquida
  // de devolução por mês (realizada + projetada pelo motor de Premissas de Crescimento), mesma
  // chave "YYYY-MM" de `meses` — alimenta o grupo de indicadores "Comercial" do Planejamento
  // Mensal sem precisar de uma 2ª query redundante.
  receitaPorMes?: Record<string, number>;
  // CoberturaMeta.leadTimeDias deste grupo — null quando a meta não foi configurada (nunca
  // inventa um número). Alimenta "Lead Time"/"Data Recomendada de Pedido"/"Previsão de Chegada"
  // do grupo de indicadores "Compras".
  leadTimeDias?: number | null;
};

// Cobertura padrão quando o grupo ainda não tem meta configurada (CoberturaMeta) — 2 meses é um
// ponto de partida neutro, ajustável na própria tela.
const COBERTURA_PADRAO_MESES = 2;

// Primeiro mês com histórico granular por grupo/produto no Radar (dados do DAPIC começam em
// set/2025 — antes disso só existe o site antigo, sem esse detalhe, ver primeiraCompraExterna).
const MAPA_COMPRAS_INICIO = "2025-09";

// Grupos fora do planejamento de compra (pedido do Rodrigo em 2026-09-08) — só nessa tela, os
// outros grupos continuam aparecendo normalmente em Vendas/Estoque/etc. "Bola"/"Parafina"
// adicionados em 2026-12-05 (achado da auditoria "evolução completa"): mesma característica de
// "Chapéu" — 0 ProductionOrder (não passam por ordem de produção NENHUMA, ver comentário de
// MesMapaCompras.recebimento abaixo) mas têm estoque/venda reais — sem a exclusão, o Mapa de
// Compras projetava "Falta comprar" baseado num motor de produção que estruturalmente nunca vê
// dado pra esses grupos. "Ultra Dry" é excluído por outro motivo (tem ProductionOrder real).
const MAPA_COMPRAS_GRUPOS_EXCLUIDOS = ["Ultra Dry", "Chapéu", "Bola", "Parafina"];
const MAPA_COMPRAS_MESES_FUTUROS = 12;

function gerarListaMeses(inicio: string, fim: string): string[] {
  const meses: string[] = [];
  let [y, m] = inicio.split("-").map(Number);
  const [yFim, mFim] = fim.split("-").map(Number);
  while (y < yFim || (y === yFim && m <= mFim)) {
    meses.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return meses;
}

function somaChave<T extends { grupo: string; produto: string; mes: Date; unidades: bigint }>(
  rows: T[]
): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of rows) {
    const mesStr = new Date(r.mes).toISOString().slice(0, 7);
    const key = `${r.grupo}::${r.produto}::${mesStr}`;
    map.set(key, (map.get(key) ?? 0) + Number(r.unidades));
  }
  return map;
}

// Mapa de Compras — pedido do Rodrigo em 2026-09-02, baseado numa planilha de planejamento de
// compra que ele já usa. Reconstrói o RAZÃO DE ESTOQUE mês a mês (igual a um livro-caixa, mas de
// peças): Estoque Inicial + Recebimento (produção finalizada) − Vendas líquidas − Bonificações =
// Estoque Final, e o Estoque Final de um mês vira o Inicial do próximo. Como só existe o estoque
// ATUAL gravado (StockSnapshot é sobrescrito a cada sync, não histórico — mesma limitação já
// documentada no rascunho de "estoque histórico"), os meses passados são reconstruídos ANDANDO
// PRA TRÁS a partir do estoque de agora: desfaz mês a mês o que entrou/saiu até chegar no início
// do histórico (set/2025). Não é um fato gravado — é matemática de conservação (o que saiu tem
// que ter estado lá antes), então bate exato desde que a gente não tenha perdido nenhuma
// venda/produção no meio do caminho.
//
// Meses futuros (projetado): vendas planejadas por receita (ano anterior × crescimento, ver
// abaixo). Recebimento futuro = "Falta comprar" do PRÓPRIO mês — pedido do Rodrigo em 2026-09-03:
// a projeção assume que a compra recomendada é feita na hora, então o estoque nunca fica devendo o
// que já foi sinalizado como necessário (estoque físico nunca é negativo, nem no passado
// reconstruído nem na projeção). Estoque Ideal = Vendas Planejadas × Cobertura (meses configurável
// por grupo). Falta comprar = Estoque Ideal − Estoque Inicial daquele mês (antes da compra), só nos
// meses projetados (comprar pro passado não existe).
// Soma uma lista de séries mensais (uma por produto) numa série só, mês a mês — extraída da
// closure de getMapaDeComprasDetalhado (2026-10-30) pra ser reaproveitada pela partição
// Best Seller/Drop do Mapa de Compras (ver página), que precisa resomar o mesmo jeito só que
// sobre um SUBCONJUNTO de produtos de um grupo (os classificados como BS, ou os classificados
// como Drop), não o grupo inteiro. Lógica idêntica à de antes, sem nenhuma mudança de
// comportamento pra quem já chamava via a função interna.
export function somarSeriesMapaCompras(series: MesMapaCompras[][], todosMeses: string[]): MesMapaCompras[] {
  return todosMeses.map((mes, i) => {
    const linhas = series.map((s) => s[i]);
    const vendas = linhas.reduce((s, l) => s + l.vendas, 0);
    const estoqueFinal = linhas.reduce((s, l) => s + l.estoqueFinal, 0);
    const estoqueInicial = linhas.reduce((s, l) => s + l.estoqueInicial, 0);
    return {
      mes,
      tipo: linhas[0]?.tipo ?? "realizado",
      estoqueInicial,
      recebimento: linhas.reduce((s, l) => s + l.recebimento, 0),
      vendas,
      bonificacoes: linhas.reduce((s, l) => s + l.bonificacoes, 0),
      estoqueFinal,
      estoqueIdeal: linhas.reduce((s, l) => s + l.estoqueIdeal, 0),
      // Cobertura do grupo não é a média das coberturas por produto — recalcula do total
      // (senão um produto zerado com "cobertura null" distorceria a média).
      coberturaAtual: vendas > 0 ? Math.round((estoqueInicial / vendas) * 10) / 10 : null,
      faltaComprar: linhas.reduce((s, l) => s + l.faltaComprar, 0),
    };
  });
}

export async function getMapaDeComprasDetalhado(
  filters: Pick<DashboardFilters, "grupoIn" | "colecaoIn">
): Promise<MapaComprasGrupo[]> {
  const hojeBrasiliaStr = todayBrasiliaStr(new Date());
  const mesAtual = hojeBrasiliaStr.slice(0, 7);
  const inicioMesAtual = brasiliaDayStart(`${mesAtual}-01`);
  const inicioHistorico = brasiliaDayStart(`${MAPA_COMPRAS_INICIO}-01`);
  const agora = new Date();

  const [yAtual, mAtualNum] = mesAtual.split("-").map(Number);
  let yFim = yAtual;
  let mFim = mAtualNum + MAPA_COMPRAS_MESES_FUTUROS;
  while (mFim > 12) {
    mFim -= 12;
    yFim++;
  }
  const mesFim = `${yFim}-${String(mFim).padStart(2, "0")}`;
  const todosMeses = gerarListaMeses(MAPA_COMPRAS_INICIO, mesFim);
  const mesesPassados = todosMeses.filter((m) => m < mesAtual);

  // colecao segue a MESMA regra de returnWhere()/saleWhere() (core.ts): Return passa colecao=null
  // também (histórico de devolução anterior a 2026-09-14 nunca teve esse campo preenchido —
  // excluir sem isso faz o mesmo bug que o Rodrigo achou e corrigiu lá: devolução some do líquido
  // ao filtrar por coleção). Sale/ProductionOrder/Gift não têm esse gap histórico documentado,
  // então filtram estrito.
  const colecaoFiltroEstrito = filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty;
  const colecaoFiltroComNull = filters.colecaoIn
    ? Prisma.sql`AND ("colecao" = ANY(${filters.colecaoIn}) OR "colecao" IS NULL)`
    : Prisma.empty;
  const grupoFiltro = Prisma.sql`
    ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
    ${colecaoFiltroEstrito}
    AND "grupo" != ALL(${MAPA_COMPRAS_GRUPOS_EXCLUIDOS})
  `;
  const grupoFiltroReturn = Prisma.sql`
    ${filters.grupoIn ? Prisma.sql`AND "grupo" = ANY(${filters.grupoIn})` : Prisma.empty}
    ${colecaoFiltroComNull}
    AND "grupo" != ALL(${MAPA_COMPRAS_GRUPOS_EXCLUIDOS})
  `;

  const [vendasRows, devolucaoRows, recebimentoRows, bonifRows, vendasParcialRows, recebimentoParcialRows, bonifParcialRows, estoqueAtualRows, metasRows] =
    await Promise.all([
      prisma.$queryRaw<{ grupo: string; produto: string; mes: Date; unidades: bigint; receita: number }[]>`
      SELECT "grupo", "produto", DATE_TRUNC('month', ("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS mes, SUM("quantidade") AS unidades, SUM("valorTotalLiquido") AS receita
      FROM "Sale"
      WHERE "status" != 'Cancelada' AND "saleDate" >= ${inicioHistorico} AND "saleDate" < ${inicioMesAtual} AND "grupo" != '(sem grupo)' ${grupoFiltro}
      GROUP BY "grupo", "produto", mes
    `,
      prisma.$queryRaw<{ grupo: string; produto: string; mes: Date; unidades: bigint; receita: number }[]>`
      SELECT "grupo", "produto", DATE_TRUNC('month', ("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS mes, SUM("quantidade") AS unidades, SUM("valorTotal") AS receita
      FROM "Return"
      WHERE "status" != 'Cancelada' AND "returnDate" >= ${inicioHistorico} AND "returnDate" < ${inicioMesAtual} AND "grupo" != '(sem grupo)' ${grupoFiltroReturn}
      GROUP BY "grupo", "produto", mes
    `,
      prisma.$queryRaw<{ grupo: string; produto: string; mes: Date; unidades: bigint }[]>`
      SELECT "grupo", "produto", DATE_TRUNC('month', ("dataFinalizacaoProducao" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS mes, SUM("quantidade") AS unidades
      FROM "ProductionOrder"
      WHERE "dataFinalizacaoProducao" >= ${inicioHistorico} AND "dataFinalizacaoProducao" < ${inicioMesAtual} AND "grupo" != '(sem grupo)' ${grupoFiltro}
      GROUP BY "grupo", "produto", mes
    `,
      prisma.$queryRaw<{ grupo: string; produto: string; mes: Date; unidades: bigint }[]>`
      SELECT "grupo", "produto", DATE_TRUNC('month', ("giftDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS mes, SUM("quantidade") AS unidades
      FROM "Gift"
      WHERE "giftDate" >= ${inicioHistorico} AND "giftDate" < ${inicioMesAtual} AND "grupo" != '(sem grupo)' ${grupoFiltro}
      GROUP BY "grupo", "produto", mes
    `,
      // Fatia do mês corrente até agora (parcial) — ponte entre o estoque ATUAL (live) e o
      // estoque no início do mês corrente, de onde a reconstrução andando pra trás começa.
      prisma.$queryRaw<{ grupo: string; produto: string; unidades: bigint }[]>`
      SELECT "grupo", "produto", SUM("quantidade") AS unidades FROM "Sale"
      WHERE "status" != 'Cancelada' AND "saleDate" >= ${inicioMesAtual} AND "saleDate" <= ${agora} AND "grupo" != '(sem grupo)' ${grupoFiltro}
      GROUP BY "grupo", "produto"
    `,
      prisma.$queryRaw<{ grupo: string; produto: string; unidades: bigint }[]>`
      SELECT "grupo", "produto", SUM("quantidade") AS unidades FROM "ProductionOrder"
      WHERE "dataFinalizacaoProducao" >= ${inicioMesAtual} AND "dataFinalizacaoProducao" <= ${agora} AND "grupo" != '(sem grupo)' ${grupoFiltro}
      GROUP BY "grupo", "produto"
    `,
      prisma.$queryRaw<{ grupo: string; produto: string; unidades: bigint }[]>`
      SELECT "grupo", "produto", SUM("quantidade") AS unidades FROM "Gift"
      WHERE "giftDate" >= ${inicioMesAtual} AND "giftDate" <= ${agora} AND "grupo" != '(sem grupo)' ${grupoFiltro}
      GROUP BY "grupo", "produto"
    `,
      prisma.stockSnapshot.groupBy({
        by: ["grupo", "produto"],
        where: {
          grupo: {
            notIn: ["(sem grupo)", ...MAPA_COMPRAS_GRUPOS_EXCLUIDOS],
            ...(filters.grupoIn ? { in: filters.grupoIn } : {}),
          },
          ...(filters.colecaoIn ? { colecao: { in: filters.colecaoIn } } : {}),
        },
        _sum: { quantidadeDisponivel: true },
      }),
      prisma.coberturaMeta.findMany(),
    ]);

  const vendasByKey = somaChave(vendasRows);
  const devolucaoByKey = somaChave(devolucaoRows);
  // Receita líquida por grupo::produto::mes (vendas - devolução, mesma chave/formato de
  // vendasByKey) — usada só pra projetar o futuro (ano anterior × crescimento), não aparece
  // como coluna na grade.
  const receitaVendasByKey = new Map<string, number>();
  for (const r of vendasRows) {
    const mesStr = new Date(r.mes).toISOString().slice(0, 7);
    const key = `${r.grupo}::${r.produto}::${mesStr}`;
    receitaVendasByKey.set(key, (receitaVendasByKey.get(key) ?? 0) + Number(r.receita));
  }
  const receitaDevolucaoByKey = new Map<string, number>();
  for (const r of devolucaoRows) {
    const mesStr = new Date(r.mes).toISOString().slice(0, 7);
    const key = `${r.grupo}::${r.produto}::${mesStr}`;
    receitaDevolucaoByKey.set(key, (receitaDevolucaoByKey.get(key) ?? 0) + Number(r.receita));
  }
  function receitaLiquida(grupo: string, produto: string, mes: string): number {
    const mesKey = `${grupo}::${produto}::${mes}`;
    return (receitaVendasByKey.get(mesKey) ?? 0) - (receitaDevolucaoByKey.get(mesKey) ?? 0);
  }
  const recebimentoByKey = somaChave(recebimentoRows);
  const bonifByKey = somaChave(bonifRows);

  function somaParcial(rows: { grupo: string; produto: string; unidades: bigint }[]) {
    const map = new Map<string, number>();
    for (const r of rows) map.set(`${r.grupo}::${r.produto}`, Number(r.unidades));
    return map;
  }
  const vendasParcialByKey = somaParcial(vendasParcialRows);
  const recebimentoParcialByKey = somaParcial(recebimentoParcialRows);
  const bonifParcialByKey = somaParcial(bonifParcialRows);

  const estoqueAtualByKey = new Map(
    estoqueAtualRows.map((r) => [`${r.grupo}::${r.produto}`, r._sum.quantidadeDisponivel ?? 0])
  );
  const metaByGrupo = new Map(metasRows.map((m) => [m.grupo, m.mesesCobertura]));
  const leadTimeByGrupo = new Map(metasRows.map((m) => [m.grupo, m.leadTimeDias]));

  const produtosPorGrupo = new Map<string, Set<string>>();
  for (const key of estoqueAtualByKey.keys()) {
    const [grupo, produto] = key.split("::");
    const set = produtosPorGrupo.get(grupo) ?? new Set<string>();
    set.add(produto);
    produtosPorGrupo.set(grupo, set);
  }
  // Inclui bonifByKey também — achado na auditoria de 2026-09-02: produto que só existe via
  // Brinde (nunca vendido, nunca com estoque, nunca produzido) sumia silenciosamente da grade.
  for (const [key] of [...vendasByKey, ...recebimentoByKey, ...bonifByKey]) {
    const [grupo, produto] = key.split("::");
    const set = produtosPorGrupo.get(grupo) ?? new Set<string>();
    set.add(produto);
    produtosPorGrupo.set(grupo, set);
  }

  // Receita por GRUPO (soma de todos os produtos) em cada mês passado — base pra "ano anterior"
  // e pra participação (%) de cada produto dentro da receita do grupo.
  const receitaGrupoPorMes = new Map<string, Map<string, number>>();
  for (const [grupo, produtosSet] of produtosPorGrupo) {
    const porMesGrupo = new Map<string, number>();
    for (const mes of mesesPassados) {
      let soma = 0;
      for (const produto of produtosSet) soma += receitaLiquida(grupo, produto, mes);
      porMesGrupo.set(mes, soma);
    }
    receitaGrupoPorMes.set(grupo, porMesGrupo);
  }

  // Participação de cada produto na receita do grupo — pedido do Rodrigo em 2026-09-03: "usar o
  // % da receita de cada produto do mês anterior". Mês de referência = último mês completo
  // realizado. Sem receita nenhuma do grupo nesse mês, divide igual entre os produtos (em vez de
  // zerar todo mundo à toa).
  const mesReferenciaShare = mesesPassados[mesesPassados.length - 1];
  function shareProduto(grupo: string, produto: string): number {
    const receitaGrupoRef = receitaGrupoPorMes.get(grupo)?.get(mesReferenciaShare) ?? 0;
    if (receitaGrupoRef <= 0) {
      const qtdProdutos = produtosPorGrupo.get(grupo)?.size ?? 1;
      return 1 / qtdProdutos;
    }
    return receitaLiquida(grupo, produto, mesReferenciaShare) / receitaGrupoRef;
  }

  // Projeção de receita do GRUPO por mês futuro = receita do MESMO MÊS DO ANO ANTERIOR ×
  // (1 + crescimento efetivo) × momentum — evolução de 2026-11-27 (Premissas de Crescimento,
  // seções 7-12 do briefing do Rodrigo): o % único "que o Rodrigo escolhe" vira um motor de
  // cenário (Conservador/Base/Agressivo) × ajuste por GRUPO × ajuste por MÊS do calendário,
  // multiplicado pelo momentum real (tendência recente, ver mapa-compras-crescimento.ts) — nunca
  // mais um número fixo aplicado igual em todo mês/grupo. "base" continua sendo literalmente o
  // crescimentoPct de MapaComprasConfig (mesma fonte de getCrescimentoEsperado), então quem nunca
  // configurou a tela nova continua vendo exatamente o comportamento de antes.
  //
  // DECISÃO DE ESCOPO (documentada no PR): esta função é consolidada por GRUPO (nunca teve
  // quebra por loja — Sale aqui não é filtrado por storeId), então o ajuste POR LOJA das
  // Premissas de Crescimento não entra nesta conta (calcularCrescimentoEfetivo recebe só grupo,
  // sem posicaoId). A diferenciação por loja (seção 9/18 do briefing) é real e fica visível na
  // aba Visão Analítica (KPIs/comparação por loja) e no motor de Premissas em si — retrofitar a
  // dimensão loja nesta função de 400+ linhas, já testada e em produção, é risco desproporcional
  // ao ganho numa única sessão de implementação.
  //
  // Calculado em ordem cronológica pra que o mês futuro mais distante possa referenciar um mês
  // futuro anterior já calculado (o histórico real só cobre ~12 meses).
  const mesesFuturosGlobal = todosMeses.filter((m) => m >= mesAtual);
  const gruposList = [...produtosPorGrupo.keys()];
  const [premissasCrescimento, momentumPorGrupo] = await Promise.all([
    getPremissasCrescimento(),
    getMomentumPorGrupo(gruposList, agora),
  ]);
  const receitaProjetadaGrupoPorMes = new Map<string, Map<string, number>>();
  for (const [grupo] of produtosPorGrupo) {
    const porMesGrupo = receitaGrupoPorMes.get(grupo)!;
    const momentum = momentumPorGrupo.get(grupo) ?? 1;
    const projetado = new Map<string, number>();
    for (const mes of mesesFuturosGlobal) {
      const [y, m] = mes.split("-").map(Number);
      const mesAnoAnterior = `${y - 1}-${String(m).padStart(2, "0")}`;
      const receitaAnoAnterior = porMesGrupo.get(mesAnoAnterior) ?? projetado.get(mesAnoAnterior) ?? 0;
      const crescimentoEfetivo = calcularCrescimentoEfetivo(premissasCrescimento, { grupo, mesCalendario: m });
      projetado.set(mes, Math.max(0, receitaAnoAnterior * (1 + crescimentoEfetivo) * momentum));
    }
    receitaProjetadaGrupoPorMes.set(grupo, projetado);
  }

  // Calcula a série de meses de UM produto (chave grupo::produto), reconstruindo pra trás a
  // partir do estoque atual e projetando pra frente com receita (ano anterior × crescimento,
  // distribuída pela participação do produto, convertida de volta pra unidade pelo preço médio).
  function calcularSerie(grupo: string, produto: string, coberturaMeses: number): MesMapaCompras[] {
    const key = `${grupo}::${produto}`;
    const estoqueAtual = estoqueAtualByKey.get(key) ?? 0;

    const fluxoParcialAtual =
      (recebimentoParcialByKey.get(key) ?? 0) - (vendasParcialByKey.get(key) ?? 0) - (bonifParcialByKey.get(key) ?? 0);
    // Estoque físico nunca é negativo (correção do Rodrigo em 2026-09-03) — trava em 0 mesmo nessa
    // fronteira do mês corrente.
    const estoqueInicioMesAtual = Math.max(0, estoqueAtual - fluxoParcialAtual);

    // Reconstrói pra trás: estoqueInicial(M) = estoqueFinal(M) - Recebimento(M) + Vendas(M) +
    // Bonificações(M), onde estoqueFinal(M) = estoqueInicial(M+1) por continuidade. Estoque físico
    // nunca é negativo (nunca foi, correção direta do Rodrigo em 2026-09-03) — e a produção
    // registrada às vezes é MAIOR do que cabe na conta daquele mês (produção registrada inclui
    // peça que não virou estoque vendável na hora — defeito, célula de outro armazenador, etc.).
    // Nesse caso o "Recebimento" mostrado é travado no que efetivamente cabe pra fechar a conta
    // em Estoque Inicial = 0 (nunca inventa entrada além do que foi registrado, só deixa de
    // creditar o excedente que não bate como estoque vendável naquele mês específico) — matemática
    // exata: Estoque Inicial + Recebimento (mostrado) − Vendas − Bonificações = Estoque Final,
    // sempre, sem resto.
    const porMes = new Map<string, MesMapaCompras>();
    let estoqueFinalCursor = estoqueInicioMesAtual;
    for (let i = mesesPassados.length - 1; i >= 0; i--) {
      const mes = mesesPassados[i];
      const mesKey = `${key}::${mes}`;
      const vendas = Math.max(0, (vendasByKey.get(mesKey) ?? 0) - (devolucaoByKey.get(mesKey) ?? 0));
      const recebimentoProducao = recebimentoByKey.get(mesKey) ?? 0;
      const bonificacoes = bonifByKey.get(mesKey) ?? 0;
      const estoqueFinal = estoqueFinalCursor;
      // Teto: quanto de recebimento cabe nesse mês sem exigir estoque inicial negativo.
      const tetoRecebimento = estoqueFinal + vendas + bonificacoes;
      const recebimento = Math.min(recebimentoProducao, tetoRecebimento);
      const estoqueInicial = estoqueFinal - recebimento + vendas + bonificacoes; // sempre ≥ 0 por construção
      const estoqueFinalArred = Math.round(estoqueFinal);
      porMes.set(mes, {
        mes,
        tipo: "realizado",
        estoqueInicial,
        recebimento,
        vendas,
        bonificacoes,
        estoqueFinal: estoqueFinalArred,
        estoqueIdeal: Math.round(vendas * coberturaMeses),
        coberturaAtual: vendas > 0 ? Math.round((estoqueInicial / vendas) * 10) / 10 : null,
        faltaComprar: 0, // comprar pro passado não existe, só informativo
      });
      estoqueFinalCursor = estoqueInicial;
    }

    // Projeção pra frente por RECEITA — pedido direto do Rodrigo em 2026-09-03, comparando com a
    // fórmula real da planilha dele ("Crescimento do Ticket" aplicado sobre a receita, mês
    // contra mês do ano anterior): receita do grupo no mesmo mês do ano anterior × (1 +
    // crescimento escolhido por ele), distribuída pra esse produto pela % de participação dele
    // na receita do grupo (mês de referência = último mês completo), convertida de volta pra
    // unidade pelo preço médio de venda do produto nos últimos 3 meses (fallback: histórico
    // inteiro; sem nenhuma venda ainda, projeta 0).
    const receitaUltimos3 = mesesPassados.slice(-3).reduce((s, m) => s + receitaLiquida(grupo, produto, m), 0);
    const unidadesUltimos3 = mesesPassados.slice(-3).reduce((s, m) => s + (porMes.get(m)?.vendas ?? 0), 0);
    const receitaTodoHistorico = mesesPassados.reduce((s, m) => s + receitaLiquida(grupo, produto, m), 0);
    const unidadesTodoHistorico = mesesPassados.reduce((s, m) => s + (porMes.get(m)?.vendas ?? 0), 0);
    const precoMedio =
      unidadesUltimos3 > 0
        ? receitaUltimos3 / unidadesUltimos3
        : unidadesTodoHistorico > 0
          ? receitaTodoHistorico / unidadesTodoHistorico
          : 0;
    const share = shareProduto(grupo, produto);
    const receitaProjetadaGrupo = receitaProjetadaGrupoPorMes.get(grupo)!;

    let estoqueInicialCursor = estoqueInicioMesAtual;
    const mesesFuturos = mesesFuturosGlobal;
    for (const mes of mesesFuturos) {
      const receitaProjetadaProduto = (receitaProjetadaGrupo.get(mes) ?? 0) * share;
      const vendasProjetadas = precoMedio > 0 ? Math.max(0, Math.round(receitaProjetadaProduto / precoMedio)) : 0;
      const estoqueInicial = estoqueInicialCursor;
      const estoqueIdeal = vendasProjetadas * coberturaMeses;
      // "Falta comprar" já entra como recebimento no PRÓPRIO mês (pedido do Rodrigo em
      // 2026-09-03: a projeção assume que a compra recomendada é feita na hora) — o estoque
      // projetado nunca fica devendo o que a própria tela está recomendando comprar.
      const faltaComprar = Math.max(0, Math.round(estoqueIdeal - estoqueInicial));
      const recebimento = faltaComprar;
      const estoqueFinal = Math.max(0, estoqueInicial + recebimento - vendasProjetadas);
      porMes.set(mes, {
        mes,
        tipo: "projetado",
        estoqueInicial: Math.round(estoqueInicial),
        recebimento,
        vendas: vendasProjetadas,
        bonificacoes: 0,
        estoqueFinal: Math.round(estoqueFinal),
        estoqueIdeal: Math.round(estoqueIdeal),
        coberturaAtual: vendasProjetadas > 0 ? Math.round((estoqueInicial / vendasProjetadas) * 10) / 10 : null,
        faltaComprar,
      });
      estoqueInicialCursor = estoqueFinal;
    }

    return todosMeses.map((m) => porMes.get(m)!);
  }

  function somarSeries(series: MesMapaCompras[][]): MesMapaCompras[] {
    return somarSeriesMapaCompras(series, todosMeses);
  }

  const grupos: MapaComprasGrupo[] = [];
  for (const [grupo, produtosSet] of produtosPorGrupo) {
    const coberturaMeses = metaByGrupo.get(grupo) ?? COBERTURA_PADRAO_MESES;
    const produtos = [...produtosSet]
      .map((produto) => ({ produto, meses: calcularSerie(grupo, produto, coberturaMeses) }))
      .sort((a, b) => b.meses[mesesPassados.length]?.faltaComprar - a.meses[mesesPassados.length]?.faltaComprar);
    // receitaPorMes: realizado (receitaGrupoPorMes) + projetado (receitaProjetadaGrupoPorMes) —
    // mesmas 2 fontes já calculadas acima pro "Como chegamos no número de Vendas", só reexpostas
    // numa chave única por mês em vez de ficarem presas em 2 Maps separados.
    const receitaPorMes: Record<string, number> = {};
    const realizadoGrupo = receitaGrupoPorMes.get(grupo);
    const projetadoGrupo = receitaProjetadaGrupoPorMes.get(grupo);
    for (const m of todosMeses) {
      receitaPorMes[m] = realizadoGrupo?.get(m) ?? projetadoGrupo?.get(m) ?? 0;
    }
    grupos.push({
      grupo,
      coberturaMeses,
      meses: somarSeries(produtos.map((p) => p.meses)),
      produtos,
      receitaPorMes,
      leadTimeDias: leadTimeByGrupo.get(grupo) ?? null,
    });
  }

  // Ordem alfabética — pedido do Rodrigo em 2026-09-08 (antes era por "falta comprar" no mês
  // atual, decrescente).
  return grupos.sort((a, b) => a.grupo.localeCompare(b.grupo, "pt-BR"));
}

export async function setCoberturaMeta(grupo: string, mesesCobertura: number) {
  await prisma.coberturaMeta.upsert({
    where: { grupo },
    create: { grupo, mesesCobertura },
    update: { mesesCobertura },
  });
}

export async function getCrescimentoEsperado(): Promise<number> {
  const row = await prisma.mapaComprasConfig.findUnique({ where: { id: "global" } });
  return row?.crescimentoPct ?? 0;
}

export async function setCrescimentoEsperado(crescimentoPct: number) {
  await prisma.mapaComprasConfig.upsert({
    where: { id: "global" },
    create: { id: "global", crescimentoPct },
    update: { crescimentoPct },
  });
}

export async function getMinimumRules() {
  return prisma.stockMinimumRule.findMany({
    include: { store: true },
    orderBy: [{ storeId: "asc" }, { grupo: "asc" }, { tamanho: "asc" }],
  });
}

// Cobertura de estoque: pra cada SKU com estoque > 0, calcula quantos dias de venda restam
// com base na média de vendas dos últimos 30 dias. Status: crítico < 7 dias, atenção 7-30 dias,
// ok 30-60 dias, excesso > 60 dias, sem-venda se não vendeu nada no período.
//
// LIMITAÇÃO CONHECIDA E DOCUMENTADA (auditoria 2026-11-25): filters.tabelasPreco SÓ filtra o
// `saleAgg` (vendas30d) abaixo, nunca o `stock` (via latestStockSnapshots, logo abaixo) — não é
// um bug pendente, é o máximo que o schema atual permite. StockSnapshot não tem (e
// conceitualmente não pode ter de forma confiável) uma coluna tabelaPreco: tabela de preço é um
// atributo da TRANSAÇÃO de venda (qual tabela precificou aquela venda pra aquele cliente), não
// um atributo fixo do produto físico parado no estoque. Prova com dado real: dos 314 produtos
// distintos que aparecem em Sale, 297 (94%) têm MAIS de um tabelaPreco diferente ao longo do
// histórico — não existe "a tabela de preço do produto X" pra gravar/inferir em StockSnapshot
// sem mudar o schema (fora do escopo desta correção). Resultado prático: com o filtro de Tabela
// de Preço ativo, "estoque" (numerador de diasCobertura) continua sendo o total de TODAS as
// tabelas, enquanto "vendas30d" (denominador) já é só da tabela filtrada — diasCobertura pode
// ficar otimista (mais "dias restantes" do que o real) nesse cenário. Ver teste
// "getStockCoverage" em __tests__/sellthroughEstoqueFiltros.test.ts, que trava esse
// comportamento como intencional — se algum dia o schema ganhar uma forma confiável de
// tabelaPreco por SKU, revisar aqui.
export async function getStockCoverage(
  filters: Pick<DashboardFilters, "storeIds" | "grupoIn" | "tabelasPreco">
) {
  const stock = (await latestStockSnapshots(filters)).filter((s) => s.quantidadeDisponivel > 0);
  if (stock.length === 0) return [];

  const storeIds = [...new Set(stock.map((s) => s.storeId))];
  const cods = [...new Set(stock.map((s) => s.cod))];

  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const [saleAgg, stores] = await Promise.all([
    prisma.sale.groupBy({
      by: ["storeId", "cod"],
      where: {
        status: { not: "Cancelada" },
        storeId: { in: storeIds },
        cod: { in: cods },
        saleDate: { gte: thirtyDaysAgo },
        // Correção 2026-12-07 (varredura sistemática pelo padrão descoberto na auditoria "evolução
        // completa"): tabelaPreco estrita, sem o OR-com-null que saleWhere() exige — null é "dado
        // ainda não inferido", nunca "tabela proibida". Mesmo achado real já validado em
        // getStockAging/getSellthroughByColecao (boa parte das vendas tem tabelaPreco=null).
        ...(filters.tabelasPreco !== undefined
          ? { OR: [{ tabelaPreco: { in: filters.tabelasPreco } }, { tabelaPreco: null }] }
          : {}),
      },
      _sum: { quantidade: true },
    }),
    prisma.store.findMany({ where: { id: { in: storeIds } } }),
  ]);

  const storeName = new Map(stores.map((s) => [s.id, s.name]));
  const salesByKey = new Map(saleAgg.map((s) => [`${s.storeId}::${s.cod}`, s._sum.quantidade ?? 0]));

  const statusOrder = { critico: 0, atencao: 1, ok: 2, excesso: 3, "sem-venda": 4 } as const;

  return stock
    .map((s) => {
      const vendas30d = salesByKey.get(`${s.storeId}::${s.cod}`) ?? 0;
      const avgDailySales = vendas30d / 30;
      const diasCobertura = avgDailySales > 0 ? Math.round(s.quantidadeDisponivel / avgDailySales) : null;
      const status: "critico" | "atencao" | "ok" | "excesso" | "sem-venda" =
        diasCobertura === null
          ? "sem-venda"
          : diasCobertura < 7
          ? "critico"
          : diasCobertura < 30
          ? "atencao"
          : diasCobertura <= 60
          ? "ok"
          : "excesso";
      return {
        storeName: storeName.get(s.storeId) ?? s.storeId,
        produto: s.produto,
        colecao: s.colecao ?? null,
        grupo: s.grupo,
        tamanho: s.tamanho,
        estoque: s.quantidadeDisponivel,
        vendas30d,
        avgDailySales,
        diasCobertura,
        status,
      };
    })
    .sort((a, b) => {
      const orderDiff = statusOrder[a.status] - statusOrder[b.status];
      if (orderDiff !== 0) return orderDiff;
      // within group: ascending diasCobertura (nulls last within sem-venda)
      if (a.diasCobertura === null && b.diasCobertura === null) return 0;
      if (a.diasCobertura === null) return 1;
      if (b.diasCobertura === null) return -1;
      return a.diasCobertura - b.diasCobertura;
    });
}

export type TamanhoBreakdownRow = { tamanho: string; estoque: number; vendido: number };

// Item de busca de getTamanhoBreakdown: string = só o nome do produto (comportamento antigo,
// agrega por NOME em qualquer grupo — é o que mapa-compras/page.tsx já faz hoje, que deduplica
// produtos por nome ANTES de chamar esta função, perdendo o grupo de propósito nesse fluxo);
// {grupo, produto} = busca grupo-aware, sem colisão entre grupos (ver comentário abaixo).
export type TamanhoBreakdownItem = string | { grupo: string; produto: string };

// Quebra por tamanho (estoque disponível + vendido no período/filtro) pra um conjunto de
// produtos — pedido do Rodrigo em 2026-09-28, pro dropdown de tamanho no Top 10 mais/menos
// vendidos. Só busca os produtos passados (não a base inteira), então é barato mesmo pra poucas
// linhas como um top 10.
//
// Bug real achado em auditoria 2026-11-25: a versão antiga só recebia `produtos: string[]` e
// agregava Sale/StockSnapshot por NOME de produto (sem grupo) — dois produtos com o mesmo nome
// em grupos diferentes (ex.: "Clássico" em Camisetas e em Shorts) tinham o tamanho/estoque
// SOMADO junto numa única entrada do Map, misturando os dois. Corrigido pra aceitar também
// `{grupo, produto}` (usado por top-mais-vendidos/top-menos-vendidos, que já sabem o grupo de
// cada produto do ranking) e devolver, pra esses, uma entrada por chave composta `grupo::produto`
// — sem mistura. Quem só tem o nome (string, ex. mapa-compras) continua recebendo o Map chaveado
// por nome puro, exatamente como antes (nenhuma mudança de comportamento pra esse caller).
export async function getTamanhoBreakdown(
  filters: DashboardFilters,
  produtos: TamanhoBreakdownItem[]
): Promise<Map<string, TamanhoBreakdownRow[]>> {
  if (produtos.length === 0) return new Map();

  const semGrupo = produtos.filter((p): p is string => typeof p === "string");
  const comGrupo = produtos.filter((p): p is { grupo: string; produto: string } => typeof p !== "string");

  // Mesmo array de condições OR serve pra Sale e StockSnapshot — ambos os models têm os campos
  // `grupo`/`produto` com o mesmo tipo (String), então o shape é estruturalmente compatível com
  // Prisma.SaleWhereInput[] e Prisma.StockSnapshotWhereInput[] ao mesmo tempo.
  type ProdutoOrFiltro = { produto: { in: string[] } } | { grupo: string; produto: string };
  const orFiltro: ProdutoOrFiltro[] = [
    ...(semGrupo.length > 0 ? [{ produto: { in: semGrupo } }] : []),
    ...comGrupo.map((p) => ({ grupo: p.grupo, produto: p.produto })),
  ];

  const [vendasTamanho, stock] = await Promise.all([
    prisma.sale.groupBy({
      by: ["grupo", "produto", "tamanho"],
      where: { ...saleWhere(filters), OR: orFiltro },
      _sum: { quantidade: true },
    }),
    prisma.stockSnapshot.findMany({
      where: { ...stockWhere(filters), OR: orFiltro },
      select: { grupo: true, produto: true, tamanho: true, quantidadeDisponivel: true },
    }),
  ]);

  const semGrupoSet = new Set(semGrupo);
  const comGrupoSet = new Set(comGrupo.map((p) => `${p.grupo}\x00${p.produto}`));

  // Uma linha de venda/estoque pode alimentar as duas chaves (nome puro E grupo::produto) se as
  // duas formas de busca foram pedidas ao mesmo tempo — casos reais hoje nunca misturam as duas
  // formas numa mesma chamada, mas a função fica correta nos dois.
  function chavesParaLinha(grupo: string, produto: string): string[] {
    const chaves: string[] = [];
    if (comGrupoSet.has(`${grupo}\x00${produto}`)) chaves.push(`${grupo}::${produto}`);
    if (semGrupoSet.has(produto)) chaves.push(produto);
    return chaves;
  }

  const porChave = new Map<string, Map<string, TamanhoBreakdownRow>>();
  function linha(chave: string, tamanhoRaw: string | null): TamanhoBreakdownRow {
    const tamanho = tamanhoRaw ?? "—";
    const porTamanho = porChave.get(chave) ?? new Map<string, TamanhoBreakdownRow>();
    const entry = porTamanho.get(tamanho) ?? { tamanho, estoque: 0, vendido: 0 };
    porTamanho.set(tamanho, entry);
    porChave.set(chave, porTamanho);
    return entry;
  }
  for (const v of vendasTamanho) {
    for (const chave of chavesParaLinha(v.grupo, v.produto)) {
      linha(chave, v.tamanho).vendido += v._sum.quantidade ?? 0;
    }
  }
  for (const s of stock) {
    for (const chave of chavesParaLinha(s.grupo, s.produto)) {
      linha(chave, s.tamanho).estoque += s.quantidadeDisponivel;
    }
  }

  const result = new Map<string, TamanhoBreakdownRow[]>();
  for (const [chave, porTamanho] of porChave) {
    const ordem = sortTamanhos([...porTamanho.keys()]);
    result.set(chave, ordem.map((t) => porTamanho.get(t)!));
  }
  return result;
}

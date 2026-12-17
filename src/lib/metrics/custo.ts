import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { saleWhere, returnWhere, canalWhere, getB2BClienteNomes, getSiteAtacadoStoreIds, cacheAsync, FILTER_LIST_CACHE_MS, type DashboardFilters, type Canal } from "./core";

// Custo unitário por SKU (StockSnapshot.valorCusto) — auditoria de 2026-10-05: é a ÚNICA fonte
// de custo real no Radar. Sale.valorCustoTotal existe no schema mas NUNCA é populado pelo sync
// (sempre null, confirmado por grep — zero gravação em qualquer lugar do código), então não pode
// ser usado. StockSnapshot é upsert (1 linha por storeId+cod, sobrescrita a cada sync, ver
// comentário no schema) — só existe o custo ATUAL de cada SKU, nunca o custo histórico de quando
// a venda aconteceu. Por isso todo CMV calculado a partir daqui é "CMV estimado" (aplica o custo
// de HOJE a vendas de qualquer data do período), nunca "CMV real"/contábil — documentado nas
// funções abaixo e exposto como tal na UI. Confirmado em dev (2026-10-05, 2675 SKUs): valorCusto
// NUNCA diverge entre lojas pro mesmo cod, por isso a busca abaixo ignora loja.
export async function getCustoUnitarioPorCod(): Promise<Map<string, number>> {
  return cacheAsync("custo-unitario-por-cod", FILTER_LIST_CACHE_MS, async () => {
    const rows = await prisma.stockSnapshot.findMany({
      distinct: ["cod"],
      select: { cod: true, valorCusto: true },
      where: { valorCusto: { not: null } },
    });
    return new Map(rows.map((r) => [r.cod, r.valorCusto as number]));
  });
}

export type CmvPorGrupoRow = { key: string; cmv: number; unidadesSemCusto: number };

// CMV estimado por família (grupo): unidades vendidas LÍQUIDAS (venda − devolução, cancelamento
// já excluído via saleWhere/returnWhere — mesma regra usada em netByReturns no resto do Radar,
// só que aqui no nível de SKU em vez de família, pra poder aplicar o custo unitário certo de
// cada peça antes de somar por família) × custo unitário atual do SKU. SKU vendido que nunca
// apareceu em nenhum snapshot de estoque fica de fora do CMV (não assume custo 0, que
// subestimaria o CMV) — a quantidade correspondente volta em `unidadesSemCusto` pra UI avisar.
// canal: "todos" (default) desconta devolução normalmente. "b2b" segue a MESMA regra já
// documentada em getMonthlySnapshotKpi/getAtacadoVendas ("bruta = líquida" pro atacado — Return
// não tem como ser atribuída a um canal com confiança) — por isso devolução não entra quando
// canal === "b2b", em vez de inventar uma forma de "filtrar devolução por canal" que não existe
// no resto do Radar.
export async function getCmvPorGrupo(filters: DashboardFilters, canal: Canal = "todos"): Promise<CmvPorGrupoRow[]> {
  const where: Prisma.SaleWhereInput = canal === "todos" ? saleWhere(filters) : { AND: [saleWhere(filters), await canalWhere(canal)] };
  const [vendidoPorCod, devolvidoPorCod, custoPorCod] = await Promise.all([
    prisma.sale.groupBy({ by: ["cod", "grupo"], where, _sum: { quantidade: true } }),
    canal === "b2b" ? Promise.resolve([] as { cod: string; _sum: { quantidade: number | null } }[]) : prisma.return.groupBy({ by: ["cod"], where: returnWhere(filters), _sum: { quantidade: true } }),
    getCustoUnitarioPorCod(),
  ]);
  const devolvidoMap = new Map(devolvidoPorCod.map((r) => [r.cod, r._sum.quantidade ?? 0]));

  const porGrupo = new Map<string, { cmv: number; unidadesSemCusto: number }>();
  for (const v of vendidoPorCod) {
    const liquido = (v._sum.quantidade ?? 0) - (devolvidoMap.get(v.cod) ?? 0);
    if (liquido <= 0) continue;
    const acc = porGrupo.get(v.grupo) ?? { cmv: 0, unidadesSemCusto: 0 };
    const custoUnit = custoPorCod.get(v.cod);
    if (custoUnit === undefined) acc.unidadesSemCusto += liquido;
    else acc.cmv += liquido * custoUnit;
    porGrupo.set(v.grupo, acc);
  }
  return [...porGrupo.entries()].map(([key, v]) => ({ key, cmv: v.cmv, unidadesSemCusto: v.unidadesSemCusto }));
}

// Evolução mensal do CMV estimado, restrita a um conjunto de famílias (evita gráfico com dezenas
// de séries — mesmo espírito do "top 5" já usado em Vendas/família). Aproximação deliberada,
// diferente de getCmvPorGrupo: usa unidades BRUTAS por mês (só exclui cancelada, não desconta
// devolução mês a mês) — mesmo padrão já usado nos gráficos mensais existentes
// (getMonthlySalesByColuna em vendas.ts), que também não reconciliam devolução por mês na série,
// só no total do período. O KPI/tabela/ranking desta página usam o CMV líquido de devolução
// (getCmvPorGrupo); só esta série de evolução usa a aproximação mensal.
export async function getCmvMensalPorGrupo(filters: DashboardFilters, gruposIn: string[], canal: Canal = "todos"): Promise<{ month: string; grupo: string; cmv: number }[]> {
  if (gruposIn.length === 0) return [];
  const custoPorCod = await getCustoUnitarioPorCod();
  // Mesma lógica de canalWhere(), só que em SQL cru (DATE_TRUNC não existe no groupBy do Prisma)
  // — mesmo padrão já usado em getMonthlySalesByColuna (vendas.ts) pros gráficos mensais.
  const b2bClientes = canal !== "todos" ? [...(await getB2BClienteNomes())] : [];

  const rows = await prisma.$queryRaw<{ month: Date; cod: string; grupo: string; units: bigint }[]>`
    SELECT
      DATE_TRUNC('month', ("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS month,
      "cod", "grupo",
      SUM("quantidade") AS units
    FROM "Sale"
    WHERE "status" != 'Cancelada'
      AND "saleDate" >= ${filters.from}
      AND "saleDate" <= ${filters.to}
      AND "grupo" = ANY(${gruposIn})
      ${filters.storeIds !== undefined ? Prisma.sql`AND "storeId" = ANY(${filters.storeIds})` : Prisma.empty}
      -- Correção 2026-12-07 (varredura sistemática): marca estava estrita aqui, sem o OR-com-null
      -- que a linha de tabelaPreco abaixo já tinha — inconsistência dentro da mesma query.
      ${filters.marcas !== undefined ? Prisma.sql`AND ("marca" = ANY(${filters.marcas}) OR "marca" IS NULL)` : Prisma.empty}
      ${filters.tabelasPreco !== undefined ? Prisma.sql`AND ("tabelaPreco" = ANY(${filters.tabelasPreco}) OR "tabelaPreco" IS NULL)` : Prisma.empty}
      ${filters.colecaoIn ? Prisma.sql`AND "colecao" = ANY(${filters.colecaoIn})` : Prisma.empty}
      ${canal === "b2b" ? Prisma.sql`AND ("tabelaPreco" = 'Tabela atacado' OR "clienteNome" = ANY(${b2bClientes}))` : Prisma.empty}
      ${canal === "b2c" ? Prisma.sql`AND "tabelaPreco" IS DISTINCT FROM 'Tabela atacado' AND ("clienteNome" IS NULL OR "clienteNome" <> ALL(${b2bClientes}))` : Prisma.empty}
    GROUP BY month, "cod", "grupo"
  `;

  const byMonthGrupo = new Map<string, number>();
  for (const r of rows) {
    const custoUnit = custoPorCod.get(r.cod);
    if (custoUnit === undefined) continue;
    const monthStr = new Date(r.month).toISOString().slice(0, 7);
    const mapKey = `${monthStr}\x00${r.grupo}`;
    byMonthGrupo.set(mapKey, (byMonthGrupo.get(mapKey) ?? 0) + Number(r.units) * custoUnit);
  }

  return [...byMonthGrupo.entries()].map(([mapKey, cmv]) => {
    const [month, grupo] = mapKey.split("\x00");
    return { month, grupo, cmv };
  });
}

export type CmvPorClienteRow = { key: string; cmv: number; unidadesSemCusto: number };

// Mesma composição de chave usada em atacado-clientes/page.tsx pra casar cada linha (cliente +
// cidade + estado, a granularidade real de getAtacadoClientes) com o CMV correto dela. Fallback
// "—" pro null tem que bater com o mesmo fallback que getAtacadoClientes já aplica em cidade/
// estado (atacado.ts) — senão uma linha com cidade null vira chave "cliente::—::—" na página mas
// "cliente::::" aqui, e a busca nunca casa (cmv some, não cmv dobrado — bug diferente, mas
// silencioso da mesma forma).
export function chaveClienteCidadeEstado(clienteNome: string, cidade: string | null, estado: string | null): string {
  return `${clienteNome}::${cidade ?? "—"}::${estado ?? "—"}`;
}

// CMV estimado por cliente de atacado — MESMO critério de "é atacado" já usado em
// getAtacadoClientes (canalWhere("b2b") + lojas Site/Atacado + clienteNome preenchido), não um
// recorte novo. Unidades BRUTAS (sem desconto de devolução): Return não tem clienteNome no
// schema, então não existe como atribuir devolução a um cliente específico — mesma limitação
// que já faz getAtacadoClientes mostrar "Receita bruta" (não líquida) por cliente.
//
// Correção em 2026-10-13 (caso real: SEADI COMERCIO DE PRODUTOS LTDA, 2 pedidos no mesmo dia pra
// cidades diferentes — Touros e São Miguel do Gostoso/RN — reportados como "CMV muito alto" nos
// dois): essa função agrupava só por clienteNome, mas getAtacadoClientes (a tela que a usa) agrupa
// por cliente+cidade+estado — um cliente com >1 combinação de cidade/estado no período (comum em
// atacado: mesma empresa entregando em lojas/cidades diferentes) tinha o CMV COMBINADO de todos os
// pedidos aplicado INTEIRO em CADA linha fragmentada (não uma fração proporcional), inflando o CMV
// exibido em cada linha em até ~2x (confirmado com dados reais: SEADI mostrava R$4.895,58 de CMV
// em CADA uma das 2 linhas — o valor certo seria a MESMA fração do custo total proporcional às
// unidades de cada linha, não o total duas vezes). Agora agrupa na MESMA granularidade da tela.
export async function getCmvPorCliente(filters: DashboardFilters): Promise<CmvPorClienteRow[]> {
  const siteAtacadoIds = await getSiteAtacadoStoreIds();
  if (siteAtacadoIds.length === 0) return [];
  const storeIds = filters.storeIds !== undefined ? siteAtacadoIds.filter((id) => filters.storeIds!.includes(id)) : siteAtacadoIds;
  if (storeIds.length === 0) return [];

  const b2bWhere = await canalWhere("b2b");
  // Fix 2026-12-08: `AND: [b2bWhere]` literal sobrescrevia o AND de marca/tabela do spread de
  // saleWhere() — mesma chave "AND" 2x no objeto, a última vence. Funde os dois arrays.
  const sw = saleWhere(filters);
  const where: Prisma.SaleWhereInput = {
    ...sw,
    storeId: { in: storeIds },
    AND: [...((sw.AND as Prisma.SaleWhereInput[]) ?? []), b2bWhere],
    clienteNome: { not: null },
  };

  const [vendidoPorCod, custoPorCod] = await Promise.all([
    prisma.sale.groupBy({ by: ["cod", "clienteNome", "cidade", "estado"], where, _sum: { quantidade: true } }),
    getCustoUnitarioPorCod(),
  ]);

  const porCliente = new Map<string, { cmv: number; unidadesSemCusto: number }>();
  for (const v of vendidoPorCod) {
    const qtd = v._sum.quantidade ?? 0;
    if (qtd <= 0 || !v.clienteNome) continue;
    const key = chaveClienteCidadeEstado(v.clienteNome, v.cidade, v.estado);
    const acc = porCliente.get(key) ?? { cmv: 0, unidadesSemCusto: 0 };
    const custoUnit = custoPorCod.get(v.cod);
    if (custoUnit === undefined) acc.unidadesSemCusto += qtd;
    else acc.cmv += qtd * custoUnit;
    porCliente.set(key, acc);
  }
  return [...porCliente.entries()].map(([key, v]) => ({ key, cmv: v.cmv, unidadesSemCusto: v.unidadesSemCusto }));
}

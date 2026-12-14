import { prisma } from "@/lib/prisma";
import { saleWhere, returnWhere, type DashboardFilters } from "./core";

// Extraído de black-friday.ts em 2026-12-11 (missão Metas Comerciais) — ORDEM_CANAL/
// montarVendasPorCanal/getVendasPorCanal nasceram acoplados à Central Black Friday mas são
// genéricos (canal = Store.code real, nunca displayGroup) e passaram a ser reusados também pelo
// módulo de Metas Comerciais. Lógica 100% preservada na extração — black-friday.ts reexporta
// estes símbolos (ver final deste comentário em black-friday.ts), nenhum consumidor existente
// muda de comportamento.
//
// Decisão documentada: nem este módulo nem Metas Comerciais somam Gift (brinde) no faturamento —
// brinde não é meta/realização comercial, mesma convenção já usada aqui desde sempre.

export type CanalVendasRow = {
  storeId: string;
  code: string;
  nome: string;
  unitsSold: number;
  revenue: number;
  pedidos: number;
  ticketMedio: number | null;
};

// Lista explícita de canais comerciais reais — também usada como ALLOWLIST de filtro em
// getVendasPorCanal (não só ordem de exibição). Mesmo padrão já usado em
// CODES_LOJAS_VAREJO (distribuicao-estoque.ts): decidir "é canal de venda" por uma allowlist
// própria do recurso, nunca por Store.sellsProducts.
//
// Achado real na missão de refinamento (2026-11-05): getVendasPorCanal usava
// `where: { sellsProducts: true }`, e Store.sellsProducts é calculado em armazenadores.ts por um
// regex de EXCLUSÃO (NAO_VENDE) pensado pra decidir se um armazém tem estoque sellável de verdade
// — ele NÃO garante "é canal de venda". "Uniformes", "Produtos acabados" e "Matérias-primas" são
// estágios de manufatura com sellsProducts=true (de propósito — eles têm estoque sellável real,
// usado em outras telas de estoque/vendas, ver estoque.ts/vendas.ts/core.ts) mas apareciam como
// "canal" na Central Black Friday por engano. Rejeitei a correção alternativa de estreitar o
// regex de sellsProducts: esse flag é usado em 7+ arquivos (estoque.ts, vendas.ts, core.ts,
// páginas de performance) — mudar o regex mudaria comportamento em telas que não têm nada a ver
// com "canal de Black Friday", e já existe teste deliberado (armazenadores.test.ts) documentando
// que esses 3 nomes DEVEM passar por sellsProducts. A allowlist abaixo resolve só o problema real
// (identificação de CANAL), sem efeito colateral em estoque/vendas gerais.
//
// Se um canal comercial legítimo novo abrir (ex: nova loja física), adicionar o Store.code aqui
// manualmente — não existe hoje um jeito confiável de detectar "é canal de venda de verdade" só
// pelos dados do DAPIC (sellsProducts é sobre estoque, não sobre canal).
export const ORDEM_CANAL = ["CD", "Leblon", "Rio Sul", "Barra", "ATACADO"];

// Exportado (era privado em black-friday.ts) — Metas Comerciais precisa resolver o nome de
// exibição de volta pro Store.code real ao validar o Excel (coluna Canal aceita "Site (CD)" ou
// "CD", ver src/lib/metas-comerciais/validacao.ts).
export function nomeCanal(code: string, nome: string): string {
  if (code === "CD") return "Site (CD)";
  return nome;
}

// Função PURA (sem Prisma) — monta a linha por canal a partir de somas já agregadas por
// storeId. Separada pra ser testável sem banco: ver __tests__/blackFriday.test.ts.
export function montarVendasPorCanal(
  stores: { id: string; code: string; name: string }[],
  salesSum: { storeId: string; units: number; revenue: number }[],
  returnsSum: { storeId: string; units: number; value: number }[],
  pedidosPorStore: Map<string, number>
): CanalVendasRow[] {
  const salesByStore = new Map(salesSum.map((s) => [s.storeId, s]));
  const returnsByStore = new Map(returnsSum.map((r) => [r.storeId, r]));

  const rows: CanalVendasRow[] = stores.map((s) => {
    const sold = salesByStore.get(s.id) ?? { units: 0, revenue: 0 };
    const returned = returnsByStore.get(s.id) ?? { units: 0, value: 0 };
    const unitsSold = sold.units - returned.units;
    const revenue = sold.revenue - returned.value;
    const pedidos = pedidosPorStore.get(s.id) ?? 0;
    return {
      storeId: s.id,
      code: s.code,
      nome: nomeCanal(s.code, s.name),
      unitsSold,
      revenue,
      pedidos,
      ticketMedio: pedidos > 0 ? revenue / pedidos : null,
    };
  });

  return rows.sort((a, b) => {
    const ia = ORDEM_CANAL.indexOf(a.code);
    const ib = ORDEM_CANAL.indexOf(b.code);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.nome.localeCompare(b.nome);
  });
}

// Os 5 Store reais de canal comercial (ORDEM_CANAL), ordenados — usado por Metas Comerciais pra
// sempre mostrar os 5 canais mesmo quando algum não tem meta/dado cadastrado ainda (nunca
// esconder um canal real porque ele está vazio num recorte específico).
export async function getCanaisComerciais(): Promise<{ id: string; code: string; name: string }[]> {
  const stores = await prisma.store.findMany({ where: { code: { in: ORDEM_CANAL } }, select: { id: true, code: true, name: true } });
  return stores.sort((a, b) => ORDEM_CANAL.indexOf(a.code) - ORDEM_CANAL.indexOf(b.code));
}

export async function getVendasPorCanal(filters: DashboardFilters): Promise<CanalVendasRow[]> {
  const where = saleWhere(filters);
  // Achado real (2026-11-06): a lista de lojas vinha SEMPRE com os 5 canais de ORDEM_CANAL,
  // mesmo quando `filters.storeIds` já excluía algum deles (ex: Atacado, via
  // filtrosSemAtacado/getFiltrosSemAtacado) — a query de Sale/Return já respeitava o filtro
  // (where: saleWhere(filters)), mas a lista de STORES não, então a linha excluída aparecia
  // zerada em vez de sumir (Rodrigo: "a linha que tem atacado pode apagar"). Corrigido: a lista
  // de lojas agora também respeita filters.storeIds quando definido.
  const [stores, salesRows, returnRows, pedidosRows] = await Promise.all([
    prisma.store.findMany({
      where: {
        code: { in: ORDEM_CANAL },
        ...(filters.storeIds !== undefined ? { id: { in: filters.storeIds } } : {}),
      },
      select: { id: true, code: true, name: true },
    }),
    prisma.sale.groupBy({ by: ["storeId"], where, _sum: { quantidade: true, valorTotalLiquido: true } }),
    prisma.return.groupBy({ by: ["storeId"], where: returnWhere(filters), _sum: { quantidade: true, valorTotal: true } }),
    prisma.sale.groupBy({ by: ["storeId", "dapicVendaId"], where }),
  ]);

  const pedidosPorStore = new Map<string, number>();
  for (const p of pedidosRows) {
    pedidosPorStore.set(p.storeId, (pedidosPorStore.get(p.storeId) ?? 0) + 1);
  }

  return montarVendasPorCanal(
    stores,
    salesRows.map((r) => ({ storeId: r.storeId, units: r._sum.quantidade ?? 0, revenue: r._sum.valorTotalLiquido ?? 0 })),
    returnRows.map((r) => ({ storeId: r.storeId, units: r._sum.quantidade ?? 0, value: r._sum.valorTotal ?? 0 })),
    pedidosPorStore
  );
}

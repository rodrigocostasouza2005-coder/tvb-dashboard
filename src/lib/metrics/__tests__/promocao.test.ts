import { describe, it, expect, vi, beforeEach } from "vitest";

// Arquivo sem teste nenhum até 2026-12 (achado na missão "evolução completa", item #11 da matriz
// de priorização) -- auditoria de arquitetura também achou aqui o ÚLTIMO lugar do Radar com
// sell-through "empresa inteira" ainda contando vendido BRUTO (sem descontar devolução), mesma
// classe de bug já corrigida em getStockVsSales/getStockAging/searchStockVsSalesComTamanhos
// (2026-11-26/28).

const stockSnapshotFindMany = vi.fn();
const saleGroupBy = vi.fn();
const returnGroupBy = vi.fn();
const productionOrderGroupBy = vi.fn();
const saleAggregate = vi.fn();
const saleFindMany = vi.fn();
const promotionRulesConfigFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockSnapshot: { findMany: (...a: unknown[]) => stockSnapshotFindMany(...a) },
    sale: {
      groupBy: (...a: unknown[]) => saleGroupBy(...a),
      aggregate: (...a: unknown[]) => saleAggregate(...a),
      findMany: (...a: unknown[]) => saleFindMany(...a),
    },
    return: { groupBy: (...a: unknown[]) => returnGroupBy(...a) },
    productionOrder: { groupBy: (...a: unknown[]) => productionOrderGroupBy(...a) },
    promotionRulesConfig: { findUnique: (...a: unknown[]) => promotionRulesConfigFindUnique(...a) },
  },
}));

const getVarejoPriceMap = vi.fn();

vi.mock("../estoque", async (importActual) => {
  const actual = await importActual<typeof import("../estoque")>();
  return {
    ...actual,
    getVarejoPriceMap: (...a: unknown[]) => getVarejoPriceMap(...a),
  };
});

beforeEach(() => {
  stockSnapshotFindMany.mockReset().mockResolvedValue([]);
  saleGroupBy.mockReset().mockResolvedValue([]);
  returnGroupBy.mockReset().mockResolvedValue([]);
  productionOrderGroupBy.mockReset().mockResolvedValue([]);
  saleAggregate.mockReset();
  saleFindMany.mockReset();
  promotionRulesConfigFindUnique.mockReset().mockResolvedValue(null);
  getVarejoPriceMap.mockReset().mockResolvedValue(new Map());
});

describe("getPromotionRows — sell-through líquido de devolução", () => {
  it("desconta devolução do vendido 'empresa toda' antes de calcular sell-through (bug corrigido 2026-12)", async () => {
    stockSnapshotFindMany.mockResolvedValue([
      { grupo: "Camisetas", produto: "Classic Azul", colecao: "Verão 27", cod: "COD-1", quantidadeDisponivel: 10 },
    ]);
    saleGroupBy.mockResolvedValue([
      { grupo: "Camisetas", produto: "Classic Azul", colecao: "Verão 27", _sum: { quantidade: 100 } },
    ]);
    returnGroupBy.mockResolvedValue([
      { grupo: "Camisetas", produto: "Classic Azul", colecao: "Verão 27", _sum: { quantidade: 40 } },
    ]);
    productionOrderGroupBy.mockResolvedValue([]); // produzido=0 -> cai na fórmula por estoque

    const { getPromotionRows } = await import("../promocao");
    const rows = await getPromotionRows({});

    expect(rows).toHaveLength(1);
    // Líquido: 100 vendido - 40 devolvido = 60. estoqueEmpresaMap (sem storeIds) = mesmo
    // stockSnapshotFindMany = 10. ST = 60/(60+10)*100 = 85.71...%.
    expect(rows[0].sellThroughRate).toBeCloseTo((60 / 70) * 100, 1);
  });

  it("sem devolução nenhuma, resultado é idêntico ao bruto (sem regressão)", async () => {
    stockSnapshotFindMany.mockResolvedValue([
      { grupo: "Camisetas", produto: "Classic Preta", colecao: "Verão 27", cod: "COD-2", quantidadeDisponivel: 10 },
    ]);
    saleGroupBy.mockResolvedValue([
      { grupo: "Camisetas", produto: "Classic Preta", colecao: "Verão 27", _sum: { quantidade: 90 } },
    ]);
    returnGroupBy.mockResolvedValue([]);
    productionOrderGroupBy.mockResolvedValue([]);

    const { getPromotionRows } = await import("../promocao");
    const rows = await getPromotionRows({});

    expect(rows[0].sellThroughRate).toBeCloseTo((90 / 100) * 100, 1);
  });

  it("produto sem nenhum grupo (matéria-prima/insumo) nunca vaza pra dentro da análise de promoção", async () => {
    stockSnapshotFindMany.mockResolvedValue([
      { grupo: "Camisetas", produto: "Classic Preta", colecao: "Verão 27", cod: "COD-2", quantidadeDisponivel: 10 },
    ]);
    saleGroupBy.mockResolvedValue([
      { grupo: "Camisetas", produto: "Classic Preta", colecao: "Verão 27", _sum: { quantidade: 90 } },
    ]);

    const { getPromotionRows } = await import("../promocao");
    await getPromotionRows({});

    // Confirma que o where passado pro groupBy de vendas inclui o filtro de "(sem grupo)".
    const whereUsado = saleGroupBy.mock.calls[0][0].where;
    expect(whereUsado.grupo).toEqual({ not: "(sem grupo)" });
  });
});

describe("getPromotionResultadoReal — migrado pra saleWhere() (item #11)", () => {
  beforeEach(() => {
    saleAggregate.mockResolvedValue({ _sum: { valorTotalLiquido: 1000, quantidade: 50 } });
    saleFindMany.mockResolvedValue([{ storeId: "s1", dapicVendaId: 1 }, { storeId: "s1", dapicVendaId: 2 }]);
  });

  it("aplica status != Cancelada e o range de data via saleWhere, preservando o resultado", async () => {
    const { getPromotionResultadoReal } = await import("../promocao");
    const r = await getPromotionResultadoReal({ from: new Date("2026-01-01"), to: new Date("2026-01-31") });

    expect(r).toEqual({ receita: 1000, unidades: 50, pedidos: 2 });
    const whereUsado = saleAggregate.mock.calls[0][0].where;
    // saleWhere() embutido como 1º elemento do AND — confirma que a regra central está presente.
    expect(JSON.stringify(whereUsado)).toContain("Cancelada");
  });

  it("grupo singular e grupoIn coexistem como condições AND separadas (comportamento preservado)", async () => {
    const { getPromotionResultadoReal } = await import("../promocao");
    await getPromotionResultadoReal({
      from: new Date("2026-01-01"),
      to: new Date("2026-01-31"),
      grupoIn: ["Camisetas", "Bermudas"],
      grupo: "Camisetas",
    });

    const conditions = saleAggregate.mock.calls[0][0].where.AND as Record<string, unknown>[];
    const temGrupoSingular = conditions.some((c) => c.grupo === "Camisetas");
    expect(temGrupoSingular).toBe(true);
  });

  it("colecao vira colecaoIn de 1 elemento dentro de saleWhere — mesmo efeito de match exato", async () => {
    const { getPromotionResultadoReal } = await import("../promocao");
    await getPromotionResultadoReal({ from: new Date("2026-01-01"), to: new Date("2026-01-31"), colecao: "Verão 27" });

    const conditions = saleAggregate.mock.calls[0][0].where.AND as Record<string, unknown>[];
    const condColecao = conditions.find((c) => c.colecao !== undefined);
    expect(condColecao?.colecao).toEqual({ in: ["Verão 27"] });
  });
});

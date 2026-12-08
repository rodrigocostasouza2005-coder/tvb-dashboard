import { describe, it, expect, vi, beforeEach } from "vitest";

// Achado em auditoria (2026-11-28, pedido explícito do Rodrigo pra revisar as contas de
// sell-through): resolveSellThrough (via getStockVsSales/getStockAging) recebia "vendido" BRUTO
// pro cálculo "empresa inteira" — nunca descontava devolução, diferente de /dashboard/sellthrough
// (sellthrough.ts, que já fazia saida = vendido - devolvido + brinde desde sempre) e diferente da
// correção já aplicada em 2026-11-26 pra "Vendido no período" (searchStockVsSalesComTamanhos, ver
// searchStockVsSalesComTamanhosLiquido.test.ts). Essas 2 funções eram os únicos lugares da conta
// de sell-through "empresa inteira" que ainda faltava corrigir.

const getSalesByDimension = vi.fn();
const getReturnsByDimension = vi.fn();
const latestStockSnapshots = vi.fn();
const stockSnapshotGroupBy = vi.fn();
const storeFindMany = vi.fn();
const productionOrderGroupBy = vi.fn();
const saleGroupBy = vi.fn();
const returnGroupBy = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockSnapshot: { groupBy: (...a: unknown[]) => stockSnapshotGroupBy(...a) },
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
    productionOrder: { groupBy: (...a: unknown[]) => productionOrderGroupBy(...a) },
    sale: { groupBy: (...a: unknown[]) => saleGroupBy(...a) },
    return: { groupBy: (...a: unknown[]) => returnGroupBy(...a) },
  },
}));

vi.mock("../vendas", async () => {
  const actual = await vi.importActual<typeof import("../vendas")>("../vendas");
  return {
    ...actual,
    getSalesByDimension: (...a: unknown[]) => getSalesByDimension(...a),
    getReturnsByDimension: (...a: unknown[]) => getReturnsByDimension(...a),
  };
});

vi.mock("../core", async () => {
  const actual = await vi.importActual<typeof import("../core")>("../core");
  return {
    ...actual,
    latestStockSnapshots: (...a: unknown[]) => latestStockSnapshots(...a),
  };
});

beforeEach(() => {
  getSalesByDimension.mockReset().mockResolvedValue([]);
  getReturnsByDimension.mockReset().mockResolvedValue([]);
  latestStockSnapshots.mockReset().mockResolvedValue([]);
  stockSnapshotGroupBy.mockReset().mockResolvedValue([]);
  storeFindMany.mockReset().mockResolvedValue([]);
  productionOrderGroupBy.mockReset().mockResolvedValue([]);
  saleGroupBy.mockReset().mockResolvedValue([]);
  returnGroupBy.mockReset().mockResolvedValue([]);
});

describe("getStockVsSales — sell-through 'empresa inteira' líquido de devolução", () => {
  it("desconta devolução do vendido 'empresa toda' que alimenta resolveSellThrough e o tooltip", async () => {
    // 2 chamadas a getSalesByDimension acontecem (filtro + "empresa toda") — a 2ª (empresa toda,
    // allTimeFilters) e a 3ª (empresa toda sem loja/tabela) usam o mesmo "Produto A" bruto = 100.
    getSalesByDimension.mockImplementation((filters: { storeIds?: string[] }) =>
      Promise.resolve([{ key: "Produto A", unitsSold: 100, revenue: 5000 }])
    );
    getReturnsByDimension.mockResolvedValue([{ key: "Produto A", unitsReturned: 30, value: 1500 }]);
    stockSnapshotGroupBy.mockResolvedValue([{ grupo: "Produto A", _sum: { quantidadeDisponivel: 10 } }]);
    productionOrderGroupBy.mockResolvedValue([]);

    const { getStockVsSales } = await import("../estoque");
    const rows = await getStockVsSales(
      {
        from: new Date("2026-01-01"),
        to: new Date("2026-01-31"),
        storeIds: undefined,
        marcas: undefined,
        tabelasPreco: undefined,
        grupoIn: undefined,
        tamanhoIn: undefined,
        colecaoIn: undefined,
      },
      "grupo"
    );

    const produtoA = rows.find((r) => r.key === "Produto A");
    // Líquido: 100 vendido - 30 devolvido = 70. SEM a correção, sellThroughVendido mostrava 100
    // (bruto) e sellThroughRate era calculado em cima do bruto.
    expect(produtoA?.sellThroughVendido).toBe(70);
    expect(getReturnsByDimension).toHaveBeenCalledWith(expect.anything(), "grupo");
  });

  it("produto sem nenhuma devolução não é afetado (sem regressão)", async () => {
    getSalesByDimension.mockResolvedValue([{ key: "Produto B", unitsSold: 40, revenue: 2000 }]);
    getReturnsByDimension.mockResolvedValue([]);
    stockSnapshotGroupBy.mockResolvedValue([]);

    const { getStockVsSales } = await import("../estoque");
    const rows = await getStockVsSales(
      {
        from: new Date("2026-03-01"),
        to: new Date("2026-03-31"),
        storeIds: undefined,
        marcas: undefined,
        tabelasPreco: undefined,
        grupoIn: undefined,
        tamanhoIn: undefined,
        colecaoIn: undefined,
      },
      "grupo"
    );

    const produtoB = rows.find((r) => r.key === "Produto B");
    expect(produtoB?.sellThroughVendido).toBe(40);
  });
});

describe("getStockAging — sell-through 'empresa inteira' líquido de devolução", () => {
  it("desconta devolução do vendidoEmpresaTodaByCod que alimenta resolveSellThrough", async () => {
    latestStockSnapshots.mockResolvedValue([
      { storeId: "s1", cod: "C1", produto: "Produto X", grupo: "G1", tamanho: "M", colecao: null, quantidadeDisponivel: 5 },
    ]);
    saleGroupBy.mockImplementation(({ by }: { by: string[] }) => {
      if (by.includes("storeId")) {
        return Promise.resolve([
          { storeId: "s1", cod: "C1", _min: { saleDate: new Date("2026-01-01") }, _max: { saleDate: new Date("2026-02-01") }, _sum: { quantidade: 50 } },
        ]);
      }
      // groupBy by: ["cod"] (empresa toda, bruto)
      return Promise.resolve([{ cod: "C1", _sum: { quantidade: 50 } }]);
    });
    returnGroupBy.mockResolvedValue([{ cod: "C1", _sum: { quantidade: 20 } }]);
    storeFindMany.mockResolvedValue([{ id: "s1", name: "Loja 1" }]);
    productionOrderGroupBy.mockResolvedValue([]);

    const { getStockAging } = await import("../estoque");
    const rows = await getStockAging({ storeIds: undefined, grupoIn: undefined, tabelasPreco: undefined });

    // Líquido: 50 vendido - 20 devolvido = 30; estoque "empresa toda" = 5 (mesmo mock de
    // latestStockSnapshots, sem produção) -> resolveSellThrough cai pro cálculo por estoque:
    // 30 / (30 + 5) * 100 = 85.71...%. SEM a correção, seria 50 / (50 + 5) * 100 = 90,9...%
    // (bruto, mais alto — mesma direção de viés já documentada nos outros módulos corrigidos).
    expect(returnGroupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ cod: { in: ["C1"] } }) })
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].sellThroughRate).toBeCloseTo(85.71, 1);
  });
});

// Valor imobilizado (missão "evolução completa", Pilar II, item #4 da matriz de priorização,
// 2026-12) — unifica estoque parado (dias/giro, já existia) com valor em R$ numa tela só.
describe("getStockAging — valorImobilizado", () => {
  it("valorImobilizado = valorCusto × quantidadeDisponivel quando o StockSnapshot tem custo cadastrado", async () => {
    latestStockSnapshots.mockResolvedValue([
      { storeId: "s1", cod: "C1", produto: "Produto X", grupo: "G1", tamanho: "M", colecao: null, quantidadeDisponivel: 5, valorCusto: 12.5 },
    ]);
    saleGroupBy.mockResolvedValue([]);
    returnGroupBy.mockResolvedValue([]);
    storeFindMany.mockResolvedValue([{ id: "s1", name: "Loja 1" }]);
    productionOrderGroupBy.mockResolvedValue([]);

    const { getStockAging } = await import("../estoque");
    const rows = await getStockAging({ storeIds: undefined, grupoIn: undefined, tabelasPreco: undefined });

    expect(rows[0].valorImobilizado).toBe(5 * 12.5);
  });

  it("valorImobilizado é null quando valorCusto não foi cadastrado — nunca assume R$0", async () => {
    latestStockSnapshots.mockResolvedValue([
      { storeId: "s1", cod: "C2", produto: "Produto Y", grupo: "G1", tamanho: "M", colecao: null, quantidadeDisponivel: 8, valorCusto: null },
    ]);
    saleGroupBy.mockResolvedValue([]);
    returnGroupBy.mockResolvedValue([]);
    storeFindMany.mockResolvedValue([{ id: "s1", name: "Loja 1" }]);
    productionOrderGroupBy.mockResolvedValue([]);

    const { getStockAging } = await import("../estoque");
    const rows = await getStockAging({ storeIds: undefined, grupoIn: undefined, tabelasPreco: undefined });

    expect(rows[0].valorImobilizado).toBeNull();
  });
});

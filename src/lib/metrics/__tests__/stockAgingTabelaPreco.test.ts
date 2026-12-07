import { describe, it, expect, vi, beforeEach } from "vitest";

// Bug corrigido 2026-12-07 (achado da auditoria "evolução completa"): getStockAging filtrava
// tabelaPreco estrito no saleAgg (1ª/última venda, total vendido por linha de Envelhecimento) —
// sem o OR-com-null que saleWhere() exige (null = dado ainda não inferido, nunca "tabela
// proibida"). Filtrar Envelhecimento por Tabela de Preço perdia vendas reais com tabelaPreco=null.

const saleGroupBy = vi.fn();
const returnGroupBy = vi.fn();
const productionOrderGroupBy = vi.fn();
const storeFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    sale: { groupBy: (...a: unknown[]) => saleGroupBy(...a) },
    return: { groupBy: (...a: unknown[]) => returnGroupBy(...a) },
    productionOrder: { groupBy: (...a: unknown[]) => productionOrderGroupBy(...a) },
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
  },
}));

const latestStockSnapshots = vi.fn();
vi.mock("../core", async (importActual) => {
  const actual = await importActual<typeof import("../core")>();
  return { ...actual, latestStockSnapshots: (...a: unknown[]) => latestStockSnapshots(...a) };
});

describe("getStockAging — filtro de Tabela de Preço no saleAgg por linha", () => {
  beforeEach(() => {
    saleGroupBy.mockReset().mockResolvedValue([]);
    returnGroupBy.mockReset().mockResolvedValue([]);
    productionOrderGroupBy.mockReset().mockResolvedValue([]);
    storeFindMany.mockReset().mockResolvedValue([{ id: "store-leblon", name: "Leblon" }]);
    latestStockSnapshots.mockReset().mockResolvedValue([
      { storeId: "store-leblon", cod: "COD-1", produto: "Classic Azul", grupo: "Camisetas", colecao: "Verão 27", tamanho: "M", quantidadeDisponivel: 10, valorCusto: 50 },
    ]);
  });

  it("tabelasPreco entra no where via OR-com-null, não estrito", async () => {
    const { getStockAging } = await import("../estoque");
    await getStockAging({ storeIds: undefined, grupoIn: undefined, tabelasPreco: ["Tabela varejo"] });

    const whereUsado = saleGroupBy.mock.calls[0][0].where;
    expect(whereUsado.OR).toEqual(
      expect.arrayContaining([{ tabelaPreco: { in: ["Tabela varejo"] } }, { tabelaPreco: null }])
    );
  });

  it("sem filtro de tabela, não adiciona OR nenhum (comportamento anterior preservado)", async () => {
    const { getStockAging } = await import("../estoque");
    await getStockAging({ storeIds: undefined, grupoIn: undefined, tabelasPreco: undefined });

    expect(saleGroupBy.mock.calls[0][0].where).not.toHaveProperty("OR");
  });
});

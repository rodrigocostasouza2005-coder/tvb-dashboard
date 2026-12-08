import { describe, it, expect, vi, beforeEach } from "vitest";

// Mesmo bug corrigido em getAtacadoCidades/getAtacadoClientes: groupBy por cidade/estado com
// _count:{dapicVendaId} conta toda LINHA/item como 1 pedido, inflando quando um pedido tem várias
// peças. Aqui storeId é constante (só a loja CD) — não precisa entrar no "by", mas dapicVendaId
// precisa pra colapsar por pedido de verdade antes de agregar por cidade/estado.

const storeFindFirst = vi.fn();
const saleGroupBy = vi.fn();
const returnAggregate = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findFirst: (...a: unknown[]) => storeFindFirst(...a) },
    sale: { groupBy: (...a: unknown[]) => saleGroupBy(...a) },
    return: { aggregate: (...a: unknown[]) => returnAggregate(...a) },
  },
}));

const FROM = new Date("2026-10-01T00:00:00Z");
const TO = new Date("2026-10-31T23:59:59Z");
const baseFilters = {
  from: FROM,
  to: TO,
  storeIds: undefined,
  marcas: undefined,
  tabelasPreco: undefined,
  grupoIn: undefined,
  tamanhoIn: undefined,
  colecaoIn: undefined,
};

describe("getSiteVarejoCidades — contagem de pedidos por cidade/estado", () => {
  beforeEach(() => {
    storeFindFirst.mockReset().mockResolvedValue({ id: "store-cd", code: "CD" });
    saleGroupBy.mockReset();
    returnAggregate.mockReset().mockResolvedValue({ _sum: { valorTotal: 0 } });
  });

  it("1 pedido com várias linhas conta 1 pedido, não 1 por linha", async () => {
    saleGroupBy.mockResolvedValueOnce([
      { cidade: "São Paulo", estado: "SP", dapicVendaId: 200, _sum: { quantidade: 4, valorTotalLiquido: 400 } },
    ]);

    const { getSiteVarejoCidades } = await import("../vendas");
    const result = await getSiteVarejoCidades(baseFilters);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].pedidos).toBe(1);
    expect(result.rows[0].unidades).toBe(4);
    expect(result.rows[0].receita).toBe(400);
  });

  it("2 pedidos distintos na mesma cidade somam pedidos=2", async () => {
    saleGroupBy.mockResolvedValueOnce([
      { cidade: "São Paulo", estado: "SP", dapicVendaId: 1, _sum: { quantidade: 1, valorTotalLiquido: 100 } },
      { cidade: "São Paulo", estado: "SP", dapicVendaId: 2, _sum: { quantidade: 2, valorTotalLiquido: 200 } },
    ]);

    const { getSiteVarejoCidades } = await import("../vendas");
    const result = await getSiteVarejoCidades(baseFilters);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].pedidos).toBe(2);
    expect(result.rows[0].receita).toBe(300);
  });

  it("ordena por receita desc e expõe totalDevolucao do Return agregado", async () => {
    saleGroupBy.mockResolvedValueOnce([
      { cidade: "Rio de Janeiro", estado: "RJ", dapicVendaId: 1, _sum: { quantidade: 1, valorTotalLiquido: 50 } },
      { cidade: "São Paulo", estado: "SP", dapicVendaId: 2, _sum: { quantidade: 2, valorTotalLiquido: 500 } },
    ]);
    returnAggregate.mockResolvedValueOnce({ _sum: { valorTotal: 30 } });

    const { getSiteVarejoCidades } = await import("../vendas");
    const result = await getSiteVarejoCidades(baseFilters);

    expect(result.rows.map((r) => r.cidade)).toEqual(["São Paulo", "Rio de Janeiro"]);
    expect(result.totalDevolucao).toBe(30);
  });
});

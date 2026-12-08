import { describe, it, expect, vi, beforeEach } from "vitest";

// Mesmo bug corrigido em getAtacadoClientes (ver atacadoClientesNovo.test.ts), achado pela
// auditoria da missão "evolução completa" (2026-12) mas nunca corrigido aqui: getAtacadoCidades
// fazia groupBy por cidade/estado com _count:{dapicVendaId} — isso conta toda LINHA/item como 1
// pedido (inflando quando um pedido tem várias peças) e ainda colide pedidos de lojas diferentes
// com o mesmo número de dapicVendaId (Atacado soma CD+ATACADO, @@unique só é storeId+dapicVendaId+
// itemIndex). Corrigido incluindo storeId+dapicVendaId no "by" do groupBy, colapsando em JS.

const storeFindMany = vi.fn();
const saleFindMany = vi.fn();
const saleGroupBy = vi.fn();
const queryRaw = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
    sale: {
      findMany: (...a: unknown[]) => saleFindMany(...a),
      groupBy: (...a: unknown[]) => saleGroupBy(...a),
    },
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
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

describe("getAtacadoCidades — contagem de pedidos por cidade/estado", () => {
  beforeEach(() => {
    storeFindMany.mockReset().mockResolvedValue([{ id: "store-cd" }, { id: "store-atacado" }]);
    saleFindMany.mockReset().mockResolvedValue([]); // getB2BClienteNomes (distinct "Tabela atacado")
    queryRaw.mockReset().mockResolvedValue([]); // getB2BClienteNomes (join CNPJ)
    saleGroupBy.mockReset();
  });

  it("1 pedido com várias linhas conta 1 pedido, não 1 por linha", async () => {
    saleGroupBy.mockResolvedValueOnce([
      { cidade: "Touros", estado: "RN", storeId: "store-atacado", dapicVendaId: 100, _sum: { quantidade: 6, valorTotalLiquido: 600 } },
    ]);

    const { getAtacadoCidades } = await import("../atacado");
    const result = await getAtacadoCidades(baseFilters);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].pedidos).toBe(1);
    expect(result.rows[0].unidades).toBe(6);
    expect(result.rows[0].receita).toBe(600);
  });

  it("mesmo dapicVendaId em lojas diferentes (CD vs ATACADO) conta como 2 pedidos, não 1", async () => {
    // Achado real já documentado no código (Etapa 8, 2026-12-02): dapicVendaId só é único JUNTO
    // com storeId — o mesmo número pode calhar nas duas lojas de atacado (CD e ATACADO).
    saleGroupBy.mockResolvedValueOnce([
      { cidade: "Touros", estado: "RN", storeId: "store-cd", dapicVendaId: 55, _sum: { quantidade: 2, valorTotalLiquido: 200 } },
      { cidade: "Touros", estado: "RN", storeId: "store-atacado", dapicVendaId: 55, _sum: { quantidade: 3, valorTotalLiquido: 300 } },
    ]);

    const { getAtacadoCidades } = await import("../atacado");
    const result = await getAtacadoCidades(baseFilters);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].pedidos).toBe(2);
    expect(result.rows[0].unidades).toBe(5);
    expect(result.rows[0].receita).toBe(500);
  });

  it("2 cidades diferentes somam pedidos separadamente e ordenam por receita desc", async () => {
    saleGroupBy.mockResolvedValueOnce([
      { cidade: "Touros", estado: "RN", storeId: "store-atacado", dapicVendaId: 1, _sum: { quantidade: 1, valorTotalLiquido: 100 } },
      { cidade: "Natal", estado: "RN", storeId: "store-atacado", dapicVendaId: 2, _sum: { quantidade: 10, valorTotalLiquido: 1000 } },
      { cidade: "Natal", estado: "RN", storeId: "store-atacado", dapicVendaId: 3, _sum: { quantidade: 5, valorTotalLiquido: 500 } },
    ]);

    const { getAtacadoCidades } = await import("../atacado");
    const result = await getAtacadoCidades(baseFilters);

    expect(result.rows.map((r) => r.cidade)).toEqual(["Natal", "Touros"]);
    expect(result.rows[0].pedidos).toBe(2);
    expect(result.rows[0].receita).toBe(1500);
    expect(result.rows[1].pedidos).toBe(1);
    expect(result.totalCidades).toBe(2);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

// Achado 2026-12-07 (varredura sistemática, princípio "nunca trate custo ausente como 0
// silenciosamente" — já aplicado em compras-inteligencia.ts/getStockAging): getEstoqueAtual e
// irmãs (Por Grupo/Produto, Por Tamanho/Produto) somavam (s.valorCusto ?? 0) * quantidade sem
// nunca contar quantas linhas ficaram sem custo cadastrado — o total ficava matematicamente
// correto (linha sem custo contribui 0 mesmo), mas sem nenhum aviso de que o número está
// incompleto.

const stockSnapshotFindMany = vi.fn();
const priceCatalogFindUnique = vi.fn();
const priceCatalogFindFirst = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockSnapshot: { findMany: (...a: unknown[]) => stockSnapshotFindMany(...a) },
    priceCatalogCache: {
      findUnique: (...a: unknown[]) => priceCatalogFindUnique(...a),
      findFirst: (...a: unknown[]) => priceCatalogFindFirst(...a),
    },
  },
}));

const linhas = [
  { storeId: "s1", cod: "C1", grupo: "Camisetas", produto: "Classic Azul", tamanho: "M", colecao: null, quantidadeDisponivel: 10, estoqueMinimo: null, valorCusto: 5 },
  { storeId: "s1", cod: "C2", grupo: "Camisetas", produto: "Classic Azul", tamanho: "P", colecao: null, quantidadeDisponivel: 4, estoqueMinimo: null, valorCusto: null },
];

beforeEach(() => {
  stockSnapshotFindMany.mockReset().mockResolvedValue(linhas);
  priceCatalogFindUnique.mockReset().mockResolvedValue(null);
  priceCatalogFindFirst.mockReset().mockResolvedValue(null);
  vi.resetModules();
});

describe("getEstoqueAtual — semCustoCount conta linhas sem valorCusto, nunca some silenciosamente", () => {
  it("getEstoqueAtual: valorCusto continua correto (só soma a linha com custo), semCustoCount=1", async () => {
    const { getEstoqueAtual } = await import("../estoque");
    const rows = await getEstoqueAtual({ storeIds: undefined, grupoIn: undefined }, "produto");

    expect(rows).toHaveLength(1);
    expect(rows[0].valorCusto).toBe(50); // 10 * 5 + 4 * 0 (linha sem custo não soma)
    expect(rows[0].semCustoCount).toBe(1);
  });

  it("getEstoqueAtualPorGrupoProduto: mesmo comportamento", async () => {
    const { getEstoqueAtualPorGrupoProduto } = await import("../estoque");
    const rows = await getEstoqueAtualPorGrupoProduto({ storeIds: undefined, grupoIn: undefined });

    expect(rows).toHaveLength(1);
    expect(rows[0].valorCusto).toBe(50);
    expect(rows[0].semCustoCount).toBe(1);
  });

  it("getEstoqueAtualPorTamanhoProduto: cada tamanho é uma linha própria — só o tamanho P (sem custo) conta", async () => {
    const { getEstoqueAtualPorTamanhoProduto } = await import("../estoque");
    const rows = await getEstoqueAtualPorTamanhoProduto({ storeIds: undefined, grupoIn: undefined });

    const linhaM = rows.find((r) => r.tamanho === "M")!;
    const linhaP = rows.find((r) => r.tamanho === "P")!;
    expect(linhaM.semCustoCount).toBe(0);
    expect(linhaP.semCustoCount).toBe(1);
  });

  it("todas as linhas com custo cadastrado: semCustoCount fica 0 (sem falso positivo)", async () => {
    stockSnapshotFindMany.mockResolvedValueOnce([
      { storeId: "s1", cod: "C1", grupo: "Camisetas", produto: "Classic Azul", tamanho: "M", colecao: null, quantidadeDisponivel: 10, estoqueMinimo: null, valorCusto: 5 },
    ]);
    const { getEstoqueAtual } = await import("../estoque");
    const rows = await getEstoqueAtual({ storeIds: undefined, grupoIn: undefined }, "produto");

    expect(rows[0].semCustoCount).toBe(0);
  });
});

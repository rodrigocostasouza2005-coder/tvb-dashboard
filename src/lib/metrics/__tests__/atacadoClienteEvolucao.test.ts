import { describe, it, expect, vi, beforeEach } from "vitest";

// Bugs corrigidos 2026-12-07 (achados da auditoria "evolução completa"):
// 1. getAtacadoClienteEvolucao não aplicava canalWhere("b2b") — pegava TODA venda do cliente nas
//    lojas CD/ATACADO, inclusive linhas com tabelaPreco="Tabela varejo" explícito, que
//    canalWhere("b2b") corretamente exclui.
// 2. pedidoKey usava só dapicVendaId, sem storeId — mesmo risco de colisão do resto do atacado.ts
//    (CD e ATACADO são lojas distintas; dapicVendaId só é único JUNTO com storeId).

const storeFindMany = vi.fn();
const saleFindMany = vi.fn();
const queryRaw = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
    sale: { findMany: (...a: unknown[]) => saleFindMany(...a) },
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
  },
}));

const REF_DATE = new Date("2026-12-07T12:00:00Z");

describe("getAtacadoClienteEvolucao — canalWhere(b2b) e pedidoKey qualificado por loja", () => {
  beforeEach(() => {
    storeFindMany.mockReset().mockResolvedValue([{ id: "store-cd" }, { id: "store-atacado" }]);
    saleFindMany.mockReset();
    queryRaw.mockReset();
    vi.resetModules();
  });

  it("só considera venda b2b — tabelaPreco='Tabela varejo' explícita fica fora da evolução do cliente atacado", async () => {
    queryRaw
      .mockResolvedValueOnce([{ nome: "Cliente Misto Ltda" }]) // variantRows
      .mockResolvedValueOnce([]); // getB2BClienteNomes (CNPJ join)
    saleFindMany
      .mockResolvedValueOnce([]) // getB2BClienteNomes (distinct "Tabela atacado")
      .mockResolvedValueOnce([
        // Venda de atacado de verdade (tabelaPreco null, cliente sem histórico de "Tabela atacado"
        // batido — aqui simplificado: canalWhere("b2b") é mockado via Prisma onde a venda em si
        // decide; como getB2BClienteNomes devolve set vazio, só tabelaPreco="Tabela atacado"
        // explícito passa).
        { saleDate: REF_DATE, storeId: "store-atacado", dapicVendaId: 1, grupo: "Camisetas", produto: "Classic Azul", quantidade: 10, valorTotalLiquido: 1000 },
      ]);

    const { getAtacadoClienteEvolucao } = await import("../atacado");
    const result = await getAtacadoClienteEvolucao("Cliente Misto Ltda", {}, REF_DATE);

    // O importante aqui é que a query real (2º findMany) recebeu o AND com a condição b2b — não
    // dá pra simular o filtro do Postgres no mock, então o teste de integridade real é o script de
    // validação contra o dev; este teste garante que o `where` montado INCLUI a condição.
    const whereUsado = saleFindMany.mock.calls[1][0].where;
    expect(JSON.stringify(whereUsado.AND)).toContain("Tabela atacado");
    expect(result?.totalAtual.unidades).toBe(10);
  });

  it("mesmo dapicVendaId em lojas diferentes (CD vs ATACADO) conta como 2 pedidos, não 1", async () => {
    queryRaw.mockResolvedValueOnce([{ nome: "Cliente Dual Ltda" }]).mockResolvedValueOnce([]);
    saleFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { saleDate: REF_DATE, storeId: "store-cd", dapicVendaId: 42, grupo: "Camisetas", produto: "A", quantidade: 1, valorTotalLiquido: 100 },
        { saleDate: REF_DATE, storeId: "store-atacado", dapicVendaId: 42, grupo: "Camisetas", produto: "B", quantidade: 1, valorTotalLiquido: 100 },
      ]);

    const { getAtacadoClienteEvolucao } = await import("../atacado");
    const result = await getAtacadoClienteEvolucao("Cliente Dual Ltda", {}, REF_DATE);

    expect(result?.totalAtual.pedidos).toBe(2);
  });

  it("cliente sem nenhuma venda retorna null (não inventa evolução vazia)", async () => {
    queryRaw.mockResolvedValueOnce([]); // variantRows vazio

    const { getAtacadoClienteEvolucao } = await import("../atacado");
    const result = await getAtacadoClienteEvolucao("Ninguem Ltda", {}, REF_DATE);

    expect(result).toBeNull();
  });
});

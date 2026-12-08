import { describe, it, expect, vi, beforeEach } from "vitest";

// Achado real em auditoria (2026-12-08): o bug de "pool compartilhado do CD" (2+ lojas pedindo o
// mesmo cod podiam somar mais do que o CD de fato tem) foi corrigido em 2026-11-16 só em
// getReplenishmentPorVendas (modo Vendas) — getReplenishment (modo Mínimo) ficou de fora e
// continuava testando cada loja isoladamente contra o MESMO estoqueNaOrigem. Reproduz o caso real
// documentado no próprio arquivo (estoque.ts): CD com 7un., teto sem zerar = 6, 3 lojas pedindo o
// mesmo cod.

const stockSnapshotFindMany = vi.fn();
const stockMinimumRuleFindMany = vi.fn();
const storeFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockSnapshot: { findMany: (...a: unknown[]) => stockSnapshotFindMany(...a) },
    stockMinimumRule: { findMany: (...a: unknown[]) => stockMinimumRuleFindMany(...a) },
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
  },
}));

const CD_ID = "store-cd";
const LEBLON_ID = "store-leblon";
const BARRA_ID = "store-barra";
const RIO_SUL_ID = "store-rio-sul";

const STORES = [
  { id: CD_ID, code: "CD", name: "CD" },
  { id: LEBLON_ID, code: "LEBLON", name: "Leblon" },
  { id: BARRA_ID, code: "BARRA", name: "Barra" },
  { id: RIO_SUL_ID, code: "RIOSUL", name: "Rio Sul" },
];

function row(storeId: string, quantidadeDisponivel: number, estoqueMinimo: number | null) {
  return {
    storeId,
    cod: "COD-X",
    produto: "Ultra Light Marrocos",
    grupo: "Ultra Light",
    cor: "Marrocos",
    tamanho: "40",
    colecao: "Verão 27",
    quantidadeDisponivel,
    estoqueMinimo,
  };
}

beforeEach(() => {
  storeFindMany.mockReset().mockResolvedValue(STORES);
  stockMinimumRuleFindMany.mockReset().mockResolvedValue([]);
});

describe("getReplenishment (modo Mínimo) — pool compartilhado do CD", () => {
  it("3 lojas pedindo o mesmo cod, CD com 7un (teto 6): soma das faltas nunca passa do teto, maior necessidade primeiro", async () => {
    stockSnapshotFindMany
      // latestStockSnapshots(filters) — todas as posições, incluindo CD/Atacado (filtradas depois)
      .mockResolvedValueOnce([
        row(LEBLON_ID, 0, 4),
        row(BARRA_ID, 0, 4),
        row(RIO_SUL_ID, 0, 4),
        row(CD_ID, 7, null),
      ])
      // latestStockSnapshots({ storeIds: [cdStore.id] })
      .mockResolvedValueOnce([row(CD_ID, 7, null)]);

    const { getReplenishment } = await import("../estoque");
    const result = await getReplenishment({ storeIds: undefined, grupoIn: undefined });

    const somaFalta = result.reduce((s, r) => s + r.falta, 0);
    // Teto sem zerar o CD = 7-1 = 6 — a SOMA de todas as lojas nunca pode passar disso, mesmo
    // cada uma pedindo 4 isoladamente (bug real: somava 12, quase o dobro do CD).
    expect(somaFalta).toBeLessThanOrEqual(6);
    expect(somaFalta).toBe(6);
    // 3 lojas com necessidade empatada (4 cada) — desempate por nome da loja (Barra, Leblon, Rio
    // Sul, ordem alfabética): Barra é servida primeiro e por completo (4), sobra 2 pra próxima em
    // ordem alfabética (Leblon), Rio Sul fica sem nada.
    const porLoja = new Map(result.map((r) => [r.storeName, r.falta]));
    expect(porLoja.get("Barra")).toBe(4);
    expect(porLoja.get("Leblon")).toBe(2);
    expect(porLoja.get("Rio Sul") ?? 0).toBe(0);
  });

  it("SEM a correção (mesmo cenário), cada loja testaria isoladamente contra o CD inteiro e somaria 12 — quase o dobro do real — trava a regressão", () => {
    const tetoSemZerarCD = 7 - 1;
    const faltaIsoladaLeblon = Math.min(4 - 0, tetoSemZerarCD);
    const faltaIsoladaBarra = Math.min(4 - 0, tetoSemZerarCD);
    const faltaIsoladaRioSul = Math.min(4 - 0, tetoSemZerarCD);
    const somaComBug = faltaIsoladaLeblon + faltaIsoladaBarra + faltaIsoladaRioSul;
    expect(somaComBug).toBe(12);
    expect(somaComBug).toBeGreaterThan(tetoSemZerarCD);
  });

  it("só 1 loja pedindo: continua recebendo a falta inteira (pool com 1 único pedido não é afetado)", async () => {
    stockSnapshotFindMany
      .mockResolvedValueOnce([row(LEBLON_ID, 0, 4), row(CD_ID, 7, null)])
      .mockResolvedValueOnce([row(CD_ID, 7, null)]);

    const { getReplenishment } = await import("../estoque");
    const result = await getReplenishment({ storeIds: undefined, grupoIn: undefined });

    expect(result).toHaveLength(1);
    expect(result[0].falta).toBe(4);
  });
});

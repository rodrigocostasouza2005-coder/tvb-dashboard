import { describe, it, expect, vi, beforeEach } from "vitest";

// Gate de escrita da aba Estoque Mínimo Manual · Best Seller (pedido do Rodrigo, 2026-12-03): a
// proteção não pode ser só visual (a listagem já vem filtrada por colecaoIn=BESTSELLER) — a action
// precisa barrar também uma tentativa direta de gravar mínimo de um cod que não é Best Seller.
const sessionUser = { role: "GESTAO", email: "gestao@tvb.com" };

vi.mock("@/lib/auth", () => ({
  getSessionUser: vi.fn(async () => sessionUser),
}));

const atualizarEstoqueMinimoManual = vi.fn();
const getColecaoDoCod = vi.fn();

vi.mock("@/lib/metrics", () => ({
  atualizarEstoqueMinimoManual: (...a: unknown[]) => atualizarEstoqueMinimoManual(...a),
  getColecaoDoCod: (...a: unknown[]) => getColecaoDoCod(...a),
  // Pura de verdade (sem Prisma) — reimplementação idêntica à de estoque-minimo-manual.ts, só
  // porque vi.mock substitui o módulo inteiro e não dá pra "importActual" parcial aqui sem puxar
  // o Prisma real junto.
  codEhBestSeller: (colecao: string | null) => colecao === "BESTSELLER",
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

function formData(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

describe("atualizarEstoqueMinimoManualBestSellerAction", () => {
  beforeEach(() => {
    atualizarEstoqueMinimoManual.mockReset();
    getColecaoDoCod.mockReset();
  });

  it("grava normalmente quando o cod é Best Seller (colecao === BESTSELLER)", async () => {
    getColecaoDoCod.mockResolvedValue("BESTSELLER");

    const { atualizarEstoqueMinimoManualBestSellerAction } = await import("../classificacao-actions");
    await atualizarEstoqueMinimoManualBestSellerAction(formData({ cod: "BS-1", valor: "40" }));

    expect(getColecaoDoCod).toHaveBeenCalledWith("BS-1");
    expect(atualizarEstoqueMinimoManual).toHaveBeenCalledWith("BS-1", 40, "gestao@tvb.com");
  });

  it("rejeita e NÃO grava quando o cod pertence a outra coleção", async () => {
    getColecaoDoCod.mockResolvedValue("Drop1 Inverno.26");

    const { atualizarEstoqueMinimoManualBestSellerAction } = await import("../classificacao-actions");
    await expect(
      atualizarEstoqueMinimoManualBestSellerAction(formData({ cod: "NAO-BS-1", valor: "40" }))
    ).rejects.toThrow(/Best Seller/);

    expect(atualizarEstoqueMinimoManual).not.toHaveBeenCalled();
  });

  it("rejeita quando a coleção do cod é null — nunca assume Best Seller por omissão de dado", async () => {
    getColecaoDoCod.mockResolvedValue(null);

    const { atualizarEstoqueMinimoManualBestSellerAction } = await import("../classificacao-actions");
    await expect(
      atualizarEstoqueMinimoManualBestSellerAction(formData({ cod: "SEM-COLECAO", valor: "10" }))
    ).rejects.toThrow(/Best Seller/);

    expect(atualizarEstoqueMinimoManual).not.toHaveBeenCalled();
  });

  it("valor em branco remove o mínimo (null), continua respeitando o gate de Best Seller", async () => {
    getColecaoDoCod.mockResolvedValue("BESTSELLER");

    const { atualizarEstoqueMinimoManualBestSellerAction } = await import("../classificacao-actions");
    await atualizarEstoqueMinimoManualBestSellerAction(formData({ cod: "BS-1", valor: "" }));

    expect(atualizarEstoqueMinimoManual).toHaveBeenCalledWith("BS-1", null, "gestao@tvb.com");
  });

  it("exige sessão ADMIN/GESTAO — VENDEDOR é rejeitado antes de checar a coleção", async () => {
    vi.resetModules();
    vi.doMock("@/lib/auth", () => ({ getSessionUser: vi.fn(async () => ({ role: "VENDEDOR", email: "v@tvb.com" })) }));

    const { atualizarEstoqueMinimoManualBestSellerAction } = await import("../classificacao-actions");
    await expect(
      atualizarEstoqueMinimoManualBestSellerAction(formData({ cod: "BS-1", valor: "40" }))
    ).rejects.toThrow("Sem permissão.");
    expect(getColecaoDoCod).not.toHaveBeenCalled();

    // Restaura o mock original (GESTAO) pros testes seguintes.
    vi.resetModules();
    vi.doMock("@/lib/auth", () => ({ getSessionUser: vi.fn(async () => sessionUser) }));
  });
});

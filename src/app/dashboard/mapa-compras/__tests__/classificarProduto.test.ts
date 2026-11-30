import { describe, it, expect, vi, beforeEach } from "vitest";

// Mesmo padrão de mock de classificarProdutoEmLote.test.ts — classificarProdutoAction é a action
// usada na fila de revisão (alertas-view.tsx), que só lista cods SEM nenhuma linha em
// ClassificacaoProduto ainda: por definição esta action é sempre CRIAÇÃO. Desde 2026-11-19/23
// também resolve `cor` sempre pela fonte real (Sale/StockSnapshot), nunca do formulário, e grava
// por produtoCor — ver prisma/schema.prisma e o comentário em classificacao-actions.ts. E desde
// 2026-11-19 exige dataLancamento (decisão do Rodrigo, obrigatória só pra classificação NOVA, que
// é sempre o caso aqui).
const sessionUser = { role: "GESTAO", email: "gestao@tvb.com" };

vi.mock("@/lib/auth", () => ({
  getSessionUser: vi.fn(async () => sessionUser),
}));

const saleFindMany = vi.fn();
const stockSnapshotFindMany = vi.fn();
const classificacaoProdutoUpsert = vi.fn();
const classificacaoProdutoFindUnique = vi.fn();
const classificacaoProdutoHistoricoCreateMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    sale: { findMany: (...a: unknown[]) => saleFindMany(...a) },
    stockSnapshot: { findMany: (...a: unknown[]) => stockSnapshotFindMany(...a) },
    classificacaoProduto: {
      upsert: (...a: unknown[]) => classificacaoProdutoUpsert(...a),
      findUnique: (...a: unknown[]) => classificacaoProdutoFindUnique(...a),
    },
    classificacaoProdutoHistorico: { createMany: (...a: unknown[]) => classificacaoProdutoHistoricoCreateMany(...a) },
  },
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

function formData(fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

function formDataClassificar(overrides: Record<string, string> = {}) {
  return formData({
    cod: overrides.cod ?? "COD-1",
    produto: overrides.produto ?? "Camisa Polo",
    grupo: overrides.grupo ?? "Polos",
    tipoCompra: overrides.tipoCompra ?? "BEST_SELLER",
    statusComercial: overrides.statusComercial ?? "ATIVO",
    possibilidadeReposicao: overrides.possibilidadeReposicao ?? "SIM",
    dataLancamento: overrides.dataLancamento !== undefined ? overrides.dataLancamento : "2026-11-19",
  });
}

describe("classificarProdutoAction", () => {
  beforeEach(() => {
    saleFindMany.mockReset().mockResolvedValue([{ produto: "Camisa Polo", grupo: "Polos", cor: "Azul" }]);
    stockSnapshotFindMany.mockReset().mockResolvedValue([]);
    classificacaoProdutoUpsert.mockReset();
    classificacaoProdutoFindUnique.mockReset().mockResolvedValue(null); // fila de revisão = sempre sem classificação ainda
    classificacaoProdutoHistoricoCreateMany.mockReset();
  });

  it("resolve a cor pela fonte real (nunca do formulário, que nem manda cor) e grava por produtoCor", async () => {
    const { classificarProdutoAction } = await import("../classificacao-actions");
    await classificarProdutoAction(formDataClassificar({ cod: "COD-AZUL-P" }));

    expect(classificacaoProdutoUpsert).toHaveBeenCalledTimes(1);
    const create = (classificacaoProdutoUpsert.mock.calls[0][0] as { create: { produtoCor: string; cor: string } }).create;
    expect(create.produtoCor).toBe("Camisa Polo::Azul");
    expect(create.cor).toBe("Azul");
  });

  // Decisão do Rodrigo (2026-11-19): instituir preenchimento sistemático de dataLancamento daqui
  // pra frente, sem retroagir aos ~2681 cods já classificados sem essa data (cobertura real hoje:
  // 0,04%). A fila de revisão só classifica cod NOVO, então aqui a exigência vale sempre.
  it("classifica normalmente quando dataLancamento é informada", async () => {
    classificacaoProdutoUpsert.mockResolvedValue({ id: "cls-1", produtoCor: "Camisa Polo::Azul" });

    const { classificarProdutoAction } = await import("../classificacao-actions");
    await classificarProdutoAction(formDataClassificar());

    expect(classificacaoProdutoUpsert).toHaveBeenCalledTimes(1);
    const create = (classificacaoProdutoUpsert.mock.calls[0][0] as { create: { dataLancamento: Date | null } }).create;
    expect(create.dataLancamento).toBeInstanceOf(Date);
  });

  it("rejeita a classificação quando dataLancamento não foi informada — nenhum upsert acontece", async () => {
    const { classificarProdutoAction } = await import("../classificacao-actions");
    await classificarProdutoAction(formDataClassificar({ dataLancamento: "" }));

    expect(classificacaoProdutoUpsert).not.toHaveBeenCalled();
  });

  it("rejeita quando dataLancamento é uma data inválida", async () => {
    const { classificarProdutoAction } = await import("../classificacao-actions");
    await classificarProdutoAction(formDataClassificar({ dataLancamento: "não-é-uma-data" }));

    expect(classificacaoProdutoUpsert).not.toHaveBeenCalled();
  });

  it("cod inexistente (sem Sale/StockSnapshot) -> nenhum upsert fabricado", async () => {
    saleFindMany.mockResolvedValue([]);
    stockSnapshotFindMany.mockResolvedValue([]);

    const { classificarProdutoAction } = await import("../classificacao-actions");
    await classificarProdutoAction(formDataClassificar({ cod: "COD-FANTASMA" }));

    expect(classificacaoProdutoUpsert).not.toHaveBeenCalled();
  });

  it("produto do formulário não bate com o produto real do cod -> rejeita, nenhum upsert", async () => {
    saleFindMany.mockResolvedValue([{ produto: "Jaqueta Drop", grupo: "Jaquetas", cor: "Preta" }]);

    const { classificarProdutoAction } = await import("../classificacao-actions");
    await classificarProdutoAction(formDataClassificar());

    expect(classificacaoProdutoUpsert).not.toHaveBeenCalled();
  });

  it("exige sessão com role ADMIN/GESTAO — rejeita VENDEDOR, nenhum upsert acontece", async () => {
    vi.resetModules();
    vi.doMock("@/lib/auth", () => ({ getSessionUser: vi.fn(async () => ({ role: "VENDEDOR", email: "v@tvb.com" })) }));

    const { classificarProdutoAction } = await import("../classificacao-actions");
    await expect(classificarProdutoAction(formDataClassificar())).rejects.toThrow("Sem permissão.");
    expect(classificacaoProdutoUpsert).not.toHaveBeenCalled();

    // Restaura o mock original (GESTAO) pros testes seguintes — mesmo cuidado de
    // classificarProdutoEmLote.test.ts (doUnmock sozinho quebraria os testes seguintes).
    vi.resetModules();
    vi.doMock("@/lib/auth", () => ({ getSessionUser: vi.fn(async () => sessionUser) }));
  });
});

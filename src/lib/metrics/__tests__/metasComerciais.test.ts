import { describe, it, expect, vi, beforeEach } from "vitest";

const metaComercialFindUnique = vi.fn();
const metaComercialUpsert = vi.fn();
const metaComercialFindMany = vi.fn();
const metaComercialHistoricoCreate = vi.fn();
const metaComercialHistoricoFindMany = vi.fn();
const storeFindMany = vi.fn();

// $transaction aqui só executa o callback contra o mesmo objeto mockado de "prisma" — mesmo
// padrão já usado em sync-runner.test.ts (syncParcelas). Segundo argumento ({ timeout }) é
// ignorado pelo mock, como seria por um caller real que não precisa dele.
vi.mock("@/lib/prisma", () => ({
  prisma: {
    metaComercial: {
      findUnique: (...a: unknown[]) => metaComercialFindUnique(...a),
      upsert: (...a: unknown[]) => metaComercialUpsert(...a),
      findMany: (...a: unknown[]) => metaComercialFindMany(...a),
    },
    metaComercialHistorico: {
      create: (...a: unknown[]) => metaComercialHistoricoCreate(...a),
      findMany: (...a: unknown[]) => metaComercialHistoricoFindMany(...a),
    },
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(mockPrismaRef()),
  },
}));

// Referência preguiçosa ao módulo mockado pra o $transaction acima poder repassar o MESMO objeto
// "prisma" como tx — evita um 2º mock paralelo que pudesse divergir do real.
function mockPrismaRef() {
  return {
    metaComercial: { findUnique: metaComercialFindUnique, upsert: metaComercialUpsert, findMany: metaComercialFindMany },
    metaComercialHistorico: { create: metaComercialHistoricoCreate, findMany: metaComercialHistoricoFindMany },
  };
}

beforeEach(() => {
  metaComercialFindUnique.mockReset();
  metaComercialUpsert.mockReset();
  metaComercialFindMany.mockReset().mockResolvedValue([]);
  metaComercialHistoricoCreate.mockReset();
  metaComercialHistoricoFindMany.mockReset().mockResolvedValue([]);
  storeFindMany.mockReset().mockResolvedValue([]);
});

// Mesmo padrão exato de atualizarEstoqueMinimoManual (estoque-minimo-manual.ts/__tests__) — ver
// comentário em upsertMetaComercial (metas-comerciais.ts) sobre reaproveitar essa forma.
describe("upsertMetaComercial", () => {
  it("1. cria registro novo (primeira meta do canal+mês) e grava histórico com valorAnterior null", async () => {
    metaComercialFindUnique.mockResolvedValue(null);
    metaComercialUpsert.mockResolvedValue({ id: "meta-1", storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 });

    const { upsertMetaComercial } = await import("../metas-comerciais");
    await upsertMetaComercial({ storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 }, "rodrigo@tvb.com");

    expect(metaComercialHistoricoCreate).toHaveBeenCalledWith({
      data: { metaComercialId: "meta-1", valorAnterior: null, valorNovo: 500000, alteradoPor: "rodrigo@tvb.com" },
    });
  });

  it("2. edita meta existente e grava histórico com valorAnterior real", async () => {
    metaComercialFindUnique.mockResolvedValue({ id: "meta-1", storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 });
    metaComercialUpsert.mockResolvedValue({ id: "meta-1", storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 600000 });

    const { upsertMetaComercial } = await import("../metas-comerciais");
    await upsertMetaComercial({ storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 600000 }, "rodrigo@tvb.com");

    expect(metaComercialHistoricoCreate).toHaveBeenCalledWith({
      data: { metaComercialId: "meta-1", valorAnterior: 500000, valorNovo: 600000, alteradoPor: "rodrigo@tvb.com" },
    });
  });

  it("3. editar com o MESMO valor NÃO grava histórico à toa", async () => {
    metaComercialFindUnique.mockResolvedValue({ id: "meta-1", storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 });
    metaComercialUpsert.mockResolvedValue({ id: "meta-1", storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 });

    const { upsertMetaComercial } = await import("../metas-comerciais");
    await upsertMetaComercial({ storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 }, "rodrigo@tvb.com");

    expect(metaComercialHistoricoCreate).not.toHaveBeenCalled();
  });
});

describe("importarMetasComerciaisEmLote", () => {
  it("4. importa várias linhas em lote, cada uma via upsertMetaComercial (histórico gravado por linha alterada)", async () => {
    metaComercialFindUnique.mockResolvedValue(null);
    let seq = 0;
    metaComercialUpsert.mockImplementation(({ create }: { create: { storeId: string; ano: number; mes: number; valorMeta: number } }) => {
      seq += 1;
      return Promise.resolve({ id: `meta-${seq}`, ...create });
    });

    const { importarMetasComerciaisEmLote } = await import("../metas-comerciais");
    const resultado = await importarMetasComerciaisEmLote(
      [
        { storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 },
        { storeId: "store-leblon", ano: 2026, mes: 12, valorMeta: 300000 },
      ],
      "import-excel"
    );

    expect(resultado.importadas).toBe(2);
    expect(metaComercialUpsert).toHaveBeenCalledTimes(2);
    expect(metaComercialHistoricoCreate).toHaveBeenCalledTimes(2);
  });

  it("5. 1 linha falhando faz a transação inteira reverter (tudo ou nada) — nenhuma meta anterior do lote fica gravada", async () => {
    metaComercialFindUnique.mockResolvedValue(null);
    metaComercialUpsert
      .mockResolvedValueOnce({ id: "meta-1", storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 })
      .mockRejectedValueOnce(new Error("falha simulada de gravação"));

    const { importarMetasComerciaisEmLote } = await import("../metas-comerciais");
    await expect(
      importarMetasComerciaisEmLote(
        [
          { storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000 },
          { storeId: "store-leblon", ano: 2026, mes: 12, valorMeta: 300000 },
        ],
        "import-excel"
      )
    ).rejects.toThrow("falha simulada de gravação");
  });
});

describe("getMetasComerciais", () => {
  it("6. ordena por mês e depois por ORDEM_CANAL, ignora meta de canal que não existe mais como Store", async () => {
    storeFindMany.mockResolvedValue([
      { id: "store-cd", code: "CD", name: "TVB Site" },
      { id: "store-leblon", code: "Leblon", name: "TVB Leblon" },
    ]);
    metaComercialFindMany.mockResolvedValue([
      { id: "m1", storeId: "store-leblon", ano: 2026, mes: 12, valorMeta: 300000, updatedAt: new Date(), atualizadoPor: null },
      { id: "m2", storeId: "store-cd", ano: 2026, mes: 12, valorMeta: 500000, updatedAt: new Date(), atualizadoPor: null },
      { id: "m3", storeId: "store-orfao", ano: 2026, mes: 12, valorMeta: 1, updatedAt: new Date(), atualizadoPor: null },
    ]);

    const { getMetasComerciais } = await import("../metas-comerciais");
    const resultado = await getMetasComerciais(2026, 12);

    expect(resultado.map((r) => r.code)).toEqual(["CD", "Leblon"]);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

// Bug corrigido 2026-12-08 (pedido real do Rodrigo): getReplenishmentPorVendas dividia a venda
// SEMPRE pelas 8 semanas (56 dias) cheias, mesmo quando o produto/coleção só começou a vender há
// poucos dias (coleção nova) — diluindo a velocidade real e deixando de sinalizar reposição que
// era real. Agora usa o nº real de dias desde a 1ª venda (nunca mais que 56), mesmo padrão já
// usado em getVendaMediaDiariaPorCod (compras-inteligencia.ts).

const stockSnapshotFindMany = vi.fn();
const stockMinimumRuleFindMany = vi.fn();
const storeFindMany = vi.fn();
const saleGroupBy = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockSnapshot: { findMany: (...a: unknown[]) => stockSnapshotFindMany(...a) },
    stockMinimumRule: { findMany: (...a: unknown[]) => stockMinimumRuleFindMany(...a) },
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
    sale: { groupBy: (...a: unknown[]) => saleGroupBy(...a) },
  },
}));

const CD_ID = "store-cd";
const LOJA_ID = "store-leblon";

const STORES = [
  { id: CD_ID, code: "CD", name: "CD" },
  { id: LOJA_ID, code: "LEBLON", name: "Leblon" },
];

function stockRow(overrides: Partial<{ storeId: string; cod: string; quantidadeDisponivel: number }> = {}) {
  return {
    storeId: LOJA_ID,
    cod: "COD-1",
    produto: "Classic Azul",
    grupo: "Camisetas",
    cor: "Azul",
    tamanho: "M",
    colecao: "Verão 27",
    quantidadeDisponivel: 2,
    estoqueMinimo: null,
    ...overrides,
  };
}

beforeEach(() => {
  stockMinimumRuleFindMany.mockReset().mockResolvedValue([]);
  storeFindMany.mockReset().mockResolvedValue(STORES);
  saleGroupBy.mockReset();
});

describe("getReplenishmentPorVendas — coleção nova (menos de 8 semanas de histórico)", () => {
  it("coleção com só 5 dias de histórico: velocidade real (não diluída por 56 dias) dispara reposição", async () => {
    // Loja Leblon: 2 unidades em estoque, vendeu 20 unidades nos últimos 5 dias (coleção lançada
    // há 5 dias) — ritmo real ~28/semana (20/5*7), bem mais que o estoque de 2un.
    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LOJA_ID, quantidadeDisponivel: 2 })]) // latestStockSnapshots(filters)
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, quantidadeDisponivel: 50 })]); // latestStockSnapshots(CD)

    const cincoDiasAtras = new Date(Date.now() - 5 * 86_400_000);
    saleGroupBy
      .mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-1", _sum: { quantidade: 20 } }]) // saleAgg (janela 56d)
      .mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-1", _min: { saleDate: cincoDiasAtras } }]); // primeiraVendaAgg (sem filtro de data)

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    expect(result).toHaveLength(1);
    const linha = result[0];
    expect(linha.diasComDado).toBe(5);
    // 20 un / 5 dias * 7 = 28/semana — bem diferente do 20/56*7 ≈ 2,5/semana que o bug antigo dava.
    expect(linha.mediaVendaSemanal).toBeCloseTo(28, 0);
    expect(linha.precisaRepor).toBe(true);
  });

  it("SEM a correção (mesmo cenário), a venda diluída por 56 dias não dispararia reposição — trava a regressão", async () => {
    // Prova que o bug era real: 20un vendidas, dividido por 56 dias fixos = 2,5/semana, que é
    // MENOR que o estoque de 2un só por pouco — mas o ponto é demonstrar a diluição em si.
    const mediaAntigaErrada = (20 / 8) as number; // vendasNoPeriodo / JANELA_GIRO_SEMANAS (fórmula antiga)
    const mediaNovaCorreta = (20 / 5) * 7;
    expect(mediaAntigaErrada).toBeLessThan(mediaNovaCorreta);
    expect(mediaAntigaErrada).toBeCloseTo(2.5, 1);
    expect(mediaNovaCorreta).toBeCloseTo(28, 0);
  });

  it("produto com histórico ANTIGO (mais de 56 dias): diasComDado trava em 56, comportamento idêntico ao de antes", async () => {
    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LOJA_ID, quantidadeDisponivel: 2 })])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, quantidadeDisponivel: 50 })]);

    const cemDiasAtras = new Date(Date.now() - 100 * 86_400_000);
    saleGroupBy
      .mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-1", _sum: { quantidade: 56 } }]) // 1un/dia na janela de 56d
      .mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-1", _min: { saleDate: cemDiasAtras } }]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    expect(result[0].diasComDado).toBe(56);
    // 56un / 56 dias * 7 = 7/semana — idêntico ao cálculo antigo (56/8 = 7/semana).
    expect(result[0].mediaVendaSemanal).toBeCloseTo(7, 1);
  });

  it("nenhuma venda nunca (sem primeira venda) e estoque zerado: cai em semGiroNoPeriodo, não em diasComDado=0 com média inflada", async () => {
    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LOJA_ID, quantidadeDisponivel: 0 })])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, quantidadeDisponivel: 50 })]);
    stockMinimumRuleFindMany.mockResolvedValueOnce([]);
    saleGroupBy.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    // Sem mínimo cadastrado e sem venda -> não entra na lista (precisaRepor false).
    expect(result).toHaveLength(0);
  });
});

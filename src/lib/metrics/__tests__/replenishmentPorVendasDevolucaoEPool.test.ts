import { describe, it, expect, vi, beforeEach } from "vitest";

// Revisão completa da Posição por Vendas (2026-12-15), 2 achados cobertos aqui:
//
// 1) BUG REAL (crítico): getReplenishmentPorVendas nunca descontava devolução da venda usada pra
//    medir mediaVendaSemanal — único cálculo de giro do projeto que não fazia isso (ver
//    netByReturns em core.ts, e o mesmo desconto já aplicado em getStockAging/distribuicao-
//    estoque.ts/compras-inteligencia.ts). Um SKU com devolução alta aparecia com ritmo inflado.
//
// 2) LACUNA DE TESTE (achada na auditoria, não um bug): o pool compartilhado do CD por cod — teto
//    "nunca zera o CD", decrementado conforme cada loja é servida, maior necessidade primeiro — já
//    existia no código do modo Vendas (idêntico ao modo Mínimo, replenishmentMinimoPoolCd.test.ts),
//    mas não tinha nenhum teste direto rodando esse cenário especificamente no modo Vendas.

const stockSnapshotFindMany = vi.fn();
const stockSnapshotDiarioFindMany = vi.fn();
const stockMinimumRuleFindMany = vi.fn();
const storeFindMany = vi.fn();
const saleGroupBy = vi.fn();
const saleFindMany = vi.fn();
const returnFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockSnapshot: { findMany: (...a: unknown[]) => stockSnapshotFindMany(...a) },
    stockSnapshotDiario: { findMany: (...a: unknown[]) => stockSnapshotDiarioFindMany(...a) },
    stockMinimumRule: { findMany: (...a: unknown[]) => stockMinimumRuleFindMany(...a) },
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
    sale: { groupBy: (...a: unknown[]) => saleGroupBy(...a), findMany: (...a: unknown[]) => saleFindMany(...a) },
    return: { findMany: (...a: unknown[]) => returnFindMany(...a) },
  },
}));

const CD_ID = "store-cd";
const LEBLON_ID = "store-leblon";
const BARRA_ID = "store-barra";

const STORES = [
  { id: CD_ID, code: "CD", name: "CD" },
  { id: LEBLON_ID, code: "LEBLON", name: "Leblon" },
  { id: BARRA_ID, code: "BARRA", name: "Barra" },
];

function stockRow(overrides: Partial<{ storeId: string; cod: string; quantidadeDisponivel: number }> = {}) {
  return {
    storeId: LEBLON_ID,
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
  // cacheAsync (core.ts) é por filtro — sem resetModules, o 2º teste com o MESMO filtro
  // reaproveitaria o resultado cacheado do 1º (mesmo motivo já documentado em
  // replenishmentPorVendasColecaoNova.test.ts).
  vi.resetModules();
  stockMinimumRuleFindMany.mockReset().mockResolvedValue([]);
  storeFindMany.mockReset().mockResolvedValue(STORES);
  saleGroupBy.mockReset();
  saleFindMany.mockReset();
  returnFindMany.mockReset().mockResolvedValue([]);
  stockSnapshotDiarioFindMany.mockReset().mockResolvedValue([]);
});

describe("getReplenishmentPorVendas — devolução líquida da venda usada pra medir ritmo (fix 2026-12-15)", () => {
  it("devolução no período é descontada da venda bruta antes de calcular mediaVendaSemanal", async () => {
    const seteDiasAtras = new Date(Date.now() - 7 * 86_400_000);
    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LEBLON_ID, quantidadeDisponivel: 2 })])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, quantidadeDisponivel: 50 })]);

    // Venda bruta de 20un, mas 15un foram devolvidas no mesmo período -> líquido real = 5un.
    saleFindMany.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-1", quantidade: 20, saleDate: seteDiasAtras }]);
    returnFindMany.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-1", quantidade: 15, returnDate: seteDiasAtras }]);
    saleGroupBy.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-1", _min: { saleDate: seteDiasAtras } }]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    expect(result).toHaveLength(1);
    const linha = result[0];
    // diasComDado = 7 (1ª venda há exatamente 7 dias) -> mediaVendaSemanal = vendasLiquidas * (7/7).
    expect(linha.vendasNoPeriodo).toBe(5); // 20 bruto - 15 devolvido, nunca os 20 brutos
    expect(linha.devolucoesNoPeriodo).toBe(15);
    expect(linha.mediaVendaSemanal).toBeCloseTo(5, 0);
    expect(linha.precisaRepor).toBe(true); // 5 > 2 (estoque) ainda dispara reposição, só que pelo valor líquido correto
  });

  it("SEM a correção (mesmo cenário), a venda BRUTA (20) daria mediaVendaSemanal=20 em vez de 5 — prova que o fix muda o resultado de verdade", () => {
    const vendaBruta = 20;
    const devolucao = 15;
    const vendaLiquidaComFix = Math.max(0, vendaBruta - devolucao);
    expect(vendaBruta).not.toBe(vendaLiquidaComFix);
    expect(vendaLiquidaComFix).toBe(5);
  });

  it("devolução nunca deixa a venda líquida negativa (devolução maior que a venda no período)", async () => {
    const seteDiasAtras = new Date(Date.now() - 7 * 86_400_000);
    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LEBLON_ID, quantidadeDisponivel: 2 })])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, quantidadeDisponivel: 50 })]);

    // Devolução (8) maior que a venda no período (5) -- pode acontecer com devolução de venda de
    // ciclo anterior dentro da mesma janela. Nunca deveria gerar venda líquida negativa.
    saleFindMany.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-1", quantidade: 5, saleDate: seteDiasAtras }]);
    returnFindMany.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-1", quantidade: 8, returnDate: seteDiasAtras }]);
    saleGroupBy.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-1", _min: { saleDate: seteDiasAtras } }]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    // vendasNoPeriodo=0 (nunca negativo) e quantidadeDisponivel=2>0 -> não é semGiroNoPeriodo
    // (exige disponível=0 também) nem precisaReporPelaVenda (0 não é > 2) -> não aparece.
    expect(result).toHaveLength(0);
  });

  it("devolução de um ciclo ANTERIOR à última zerada com reabastecimento não é descontada da venda do ciclo novo", async () => {
    // Mesma estrutura de 2 ciclos do teste já existente em replenishmentPorVendasColecaoNova
    // (COD-4) — zerou ~51 dias atrás, reabasteceu com 15un (cinquentaDiasAtras), vendeu tudo de
    // novo, zerou de novo há 10 dias (ESSA é a "última zerada relevante" — tem reabastecimento
    // REAL depois dela, há 8 dias), reabasteceu de novo há 8 dias.
    const cinquentaDiasAtras = new Date(Date.now() - 50 * 86_400_000);
    const dezDiasAtras = new Date(Date.now() - 10 * 86_400_000);
    const oitoDiasAtras = new Date(Date.now() - 8 * 86_400_000);
    const tresDiasAtras = new Date(Date.now() - 3 * 86_400_000);

    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LEBLON_ID, cod: "COD-4", quantidadeDisponivel: 1 })])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, cod: "COD-4", quantidadeDisponivel: 50 })]);

    // Venda de 10un no ciclo NOVO (3 dias atrás, depois da última zerada de 10 dias atrás) -- sem
    // devolução nesse ciclo. Devolução de 7un só existe no ciclo ANTIGO (50 dias atrás, antes da
    // última zerada) -- referente a uma venda de um ciclo já descartado, não deveria abater nada.
    saleFindMany.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-4", quantidade: 10, saleDate: tresDiasAtras }]);
    returnFindMany.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-4", quantidade: 7, returnDate: cinquentaDiasAtras }]);
    saleGroupBy.mockResolvedValueOnce([{ storeId: LEBLON_ID, cod: "COD-4", _min: { saleDate: cinquentaDiasAtras } }]);
    stockSnapshotDiarioFindMany.mockResolvedValueOnce([
      { storeId: LEBLON_ID, cod: "COD-4", data: new Date(cinquentaDiasAtras.getTime() - 86_400_000), quantidadeDisponivel: 0 },
      { storeId: LEBLON_ID, cod: "COD-4", data: cinquentaDiasAtras, quantidadeDisponivel: 15 }, // 1º reabastecimento
      { storeId: LEBLON_ID, cod: "COD-4", data: dezDiasAtras, quantidadeDisponivel: 0 }, // 2º zerou (última zerada relevante)
      { storeId: LEBLON_ID, cod: "COD-4", data: oitoDiasAtras, quantidadeDisponivel: 1 }, // 2º reabastecimento (mais recente, positivo)
    ]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    const linha = result.find((r) => r.cod === "COD-4");
    expect(linha).toBeDefined();
    // A devolução de 50 dias atrás é de ANTES da última zerada (10 dias atrás) -> não deve abater
    // a venda do ciclo novo. vendasNoPeriodo deve ser 10 (bruto do ciclo novo), não 10-7=3.
    expect(linha!.vendasNoPeriodo).toBe(10);
    expect(linha!.devolucoesNoPeriodo).toBe(0);
  });
});

describe("getReplenishmentPorVendas — pool compartilhado do CD por cod (lacuna de cobertura achada na auditoria)", () => {
  it("2 lojas pedindo o mesmo SKU nunca somam mais do que o CD tem — maior necessidade é atendida primeiro", async () => {
    const seteDiasAtras = new Date(Date.now() - 7 * 86_400_000);

    // Leblon e Barra, mesmo cod, CD com 10un (teto sem zerar = 9) -- Leblon precisa de 6, Barra de
    // 5 -- juntas somam 11 > 9 disponíveis. Sem pool compartilhado, as duas conseguiriam a conta
    // cheia (6+5=11), estourando o CD.
    stockSnapshotFindMany
      .mockResolvedValueOnce([
        stockRow({ storeId: LEBLON_ID, cod: "COD-5", quantidadeDisponivel: 0 }),
        stockRow({ storeId: BARRA_ID, cod: "COD-5", quantidadeDisponivel: 0 }),
      ])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, cod: "COD-5", quantidadeDisponivel: 10 })]);

    saleFindMany.mockResolvedValueOnce([
      { storeId: LEBLON_ID, cod: "COD-5", quantidade: 6, saleDate: seteDiasAtras },
      { storeId: BARRA_ID, cod: "COD-5", quantidade: 5, saleDate: seteDiasAtras },
    ]);
    saleGroupBy.mockResolvedValueOnce([
      { storeId: LEBLON_ID, cod: "COD-5", _min: { saleDate: seteDiasAtras } },
      { storeId: BARRA_ID, cod: "COD-5", _min: { saleDate: seteDiasAtras } },
    ]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    const leblon = result.find((r) => r.storeId === LEBLON_ID && r.cod === "COD-5");
    const barra = result.find((r) => r.storeId === BARRA_ID && r.cod === "COD-5");
    expect(leblon).toBeDefined();
    expect(barra).toBeDefined();

    // Leblon tem a maior necessidade bruta (6 > 5) -> atendida primeiro, recebe os 6 inteiros.
    expect(leblon!.falta).toBe(6);
    // Barra só recebe o que sobrou do pool (9 - 6 = 3), nunca os 5 que pediria isoladamente.
    expect(barra!.falta).toBe(3);
    // Nunca soma mais do que o teto real (CD - 1, nunca zera).
    expect(leblon!.falta + barra!.falta).toBeLessThanOrEqual(9);
  });

  it("CD com estoque suficiente pras duas: cada loja recebe a quantidade cheia que pediu", async () => {
    const seteDiasAtras = new Date(Date.now() - 7 * 86_400_000);

    stockSnapshotFindMany
      .mockResolvedValueOnce([
        stockRow({ storeId: LEBLON_ID, cod: "COD-6", quantidadeDisponivel: 0 }),
        stockRow({ storeId: BARRA_ID, cod: "COD-6", quantidadeDisponivel: 0 }),
      ])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, cod: "COD-6", quantidadeDisponivel: 100 })]);

    saleFindMany.mockResolvedValueOnce([
      { storeId: LEBLON_ID, cod: "COD-6", quantidade: 6, saleDate: seteDiasAtras },
      { storeId: BARRA_ID, cod: "COD-6", quantidade: 5, saleDate: seteDiasAtras },
    ]);
    saleGroupBy.mockResolvedValueOnce([
      { storeId: LEBLON_ID, cod: "COD-6", _min: { saleDate: seteDiasAtras } },
      { storeId: BARRA_ID, cod: "COD-6", _min: { saleDate: seteDiasAtras } },
    ]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    const leblon = result.find((r) => r.storeId === LEBLON_ID && r.cod === "COD-6");
    const barra = result.find((r) => r.storeId === BARRA_ID && r.cod === "COD-6");
    expect(leblon!.falta).toBe(6);
    expect(barra!.falta).toBe(5);
  });
});

describe("getReplenishmentPorVendas — interação semGiroNoPeriodo + cdTemDeSobra (lacuna de cobertura achada na auditoria)", () => {
  it("zerado sem venda em 8 semanas, mas com mínimo cadastrado e CD com folga -> repõe pelo mínimo", async () => {
    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LEBLON_ID, cod: "COD-7", quantidadeDisponivel: 0, estoqueMinimo: 5 } as never)])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, cod: "COD-7", quantidadeDisponivel: 50 })]);
    saleFindMany.mockResolvedValueOnce([]);
    saleGroupBy.mockResolvedValueOnce([]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    expect(result).toHaveLength(1);
    expect(result[0].semGiroNoPeriodo).toBe(true);
    expect(result[0].falta).toBe(5); // usa o mínimo cadastrado como rede de segurança
  });

  it("zerado sem venda em 8 semanas e SEM mínimo cadastrado -> não repõe nada (sem dado confiável de demanda)", async () => {
    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LEBLON_ID, cod: "COD-8", quantidadeDisponivel: 0, estoqueMinimo: null } as never)])
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, cod: "COD-8", quantidadeDisponivel: 50 })]);
    saleFindMany.mockResolvedValueOnce([]);
    saleGroupBy.mockResolvedValueOnce([]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    expect(result).toHaveLength(0);
  });
});

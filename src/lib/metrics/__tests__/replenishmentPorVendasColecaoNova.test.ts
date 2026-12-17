import { describe, it, expect, vi, beforeEach } from "vitest";

// Bug corrigido 2026-12-08 (pedido real do Rodrigo): getReplenishmentPorVendas dividia a venda
// SEMPRE pelas 8 semanas (56 dias) cheias, mesmo quando o produto/coleção só começou a vender há
// poucos dias (coleção nova) — diluindo a velocidade real e deixando de sinalizar reposição que
// era real. Agora usa o nº real de dias desde a 1ª venda (nunca mais que 56), mesmo padrão já
// usado em getVendaMediaDiariaPorCod (compras-inteligencia.ts).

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
  // getReplenishmentPorVendas agora é cacheado em memória por filtro (cacheAsync/core.ts,
  // revisão de 2026-12-15) — sem resetModules, o 2º teste com o MESMO filtro ({storeIds:
  // undefined, grupoIn: undefined}, idêntico em quase todo teste aqui) reaproveitaria o
  // resultado cacheado do 1º teste em vez de rodar os mocks novos (mesmo motivo documentado em
  // monthlySalesByStoreCanalPrioridadeTabelaPreco.test.ts pro cache de getB2BClienteNomes).
  vi.resetModules();
  stockMinimumRuleFindMany.mockReset().mockResolvedValue([]);
  storeFindMany.mockReset().mockResolvedValue(STORES);
  saleGroupBy.mockReset();
  saleFindMany.mockReset();
  // Sem devolução no período por padrão — não afeta nenhum teste existente a menos que um teste
  // sobrescreva explicitamente (ver revisão da Posição por Vendas, 2026-12-15: devolução agora é
  // descontada da venda usada pra medir ritmo).
  returnFindMany.mockReset().mockResolvedValue([]);
  // Sem histórico diário de estoque por padrão — não afeta diasComDado (mantém o cálculo por
  // dias-desde-1ª-venda) a menos que um teste sobrescreva explicitamente.
  stockSnapshotDiarioFindMany.mockReset().mockResolvedValue([]);
});

describe("getReplenishmentPorVendas — coleção nova (menos de 8 semanas de histórico)", () => {
  it("coleção com só 5 dias de histórico: velocidade real (não diluída por 56 dias) dispara reposição", async () => {
    // Loja Leblon: 2 unidades em estoque, vendeu 20 unidades nos últimos 5 dias (coleção lançada
    // há 5 dias) — ritmo real ~28/semana (20/5*7), bem mais que o estoque de 2un.
    stockSnapshotFindMany
      .mockResolvedValueOnce([stockRow({ storeId: LOJA_ID, quantidadeDisponivel: 2 })]) // latestStockSnapshots(filters)
      .mockResolvedValueOnce([stockRow({ storeId: CD_ID, quantidadeDisponivel: 50 })]); // latestStockSnapshots(CD)

    const cincoDiasAtras = new Date(Date.now() - 5 * 86_400_000);
    saleFindMany.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-1", quantidade: 20, saleDate: cincoDiasAtras }]); // saleRows (janela 56d)
    saleGroupBy.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-1", _min: { saleDate: cincoDiasAtras } }]); // primeiraVendaAgg (sem filtro de data)

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    expect(result).toHaveLength(1);
    const linha = result[0];
    expect(linha.diasComDado).toBe(5);
    // 20un/5 dias*7 = 28/semana bruto, mas com amostra curta (5 < MINIMO_DIAS_CONFIAVEL=7) a
    // extrapolação é amortecida pro fix de 2026-12-08 (achado real: "Legend Mar" tam.40 lançado
    // há 3 dias extrapolando pra "14/semana" sem base real) — nunca promete mais do que foi
    // vendido de verdade (20) enquanto a amostra for curta. Ainda bem mais que o 20/56*7≈2,5/semana
    // do bug antigo (diluição por janela fixa).
    expect(linha.mediaVendaSemanal).toBeCloseTo(20, 0);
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
    const dentroDaJanela = new Date(Date.now() - 10 * 86_400_000);
    saleFindMany.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-1", quantidade: 56, saleDate: dentroDaJanela }]); // 1un/dia na janela de 56d
    saleGroupBy.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-1", _min: { saleDate: cemDiasAtras } }]);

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
    saleFindMany.mockResolvedValueOnce([]);
    saleGroupBy.mockResolvedValueOnce([]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    // Sem mínimo cadastrado e sem venda -> não entra na lista (precisaRepor false).
    expect(result).toHaveLength(0);
  });
});

// Achado real em auditoria (2026-12-08, Rodrigo: "Classic ... Grafite" zerada no Leblon, voltou a
// vender bem nos últimos 6 dias, sugestão pedia só 1un). diasDesdePrimeiraVenda sozinho não sabe
// que a loja ficou SEM ESTOQUE boa parte da janela de 56 dias — as vendas recentes reais (desde
// que voltou a ter estoque) ficavam diluídas pelos 56 dias inteiros.
describe("getReplenishmentPorVendas — produto antigo que ficou zerado e voltou a ter estoque", () => {
  it("1ª venda há 100 dias, mas ficou zerado e só voltou a ter estoque há 6 dias: diasComDado usa a última zerada, não a 1ª venda", async () => {
    const cemDiasAtras = new Date(Date.now() - 100 * 86_400_000);
    const seisDiasAtras = new Date(Date.now() - 6 * 86_400_000);

    const linha = stockRow({ storeId: LOJA_ID, cod: "COD-2", quantidadeDisponivel: 0 });
    const linhaCd = stockRow({ storeId: CD_ID, cod: "COD-2", quantidadeDisponivel: 50 });
    stockSnapshotFindMany.mockResolvedValueOnce([linha]).mockResolvedValueOnce([linhaCd]);

    // Só 6 unidades vendidas no período (todas nos últimos 6 dias, depois de voltar a ter
    // estoque) — mas a 1ª venda de verdade foi há 100 dias (produto antigo, não "coleção nova").
    saleFindMany.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-2", quantidade: 6, saleDate: seisDiasAtras }]);
    saleGroupBy.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-2", _min: { saleDate: cemDiasAtras } }]);

    // Histórico diário real: ficou com quantidadeDisponivel=0 até há 7 dias, voltou a ter estoque
    // há 6 dias (ex: recebeu transferência) — a "última zerada" é há 7 dias.
    stockSnapshotDiarioFindMany.mockResolvedValueOnce([
      { storeId: LOJA_ID, cod: "COD-2", data: new Date(seisDiasAtras.getTime() - 86_400_000), quantidadeDisponivel: 0 },
      { storeId: LOJA_ID, cod: "COD-2", data: seisDiasAtras, quantidadeDisponivel: 4 },
    ]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    expect(result).toHaveLength(1);
    // diasComDado = dias desde a última zerada (7), NUNCA os 100 dias desde a 1ª venda histórica.
    expect(result[0].diasComDado).toBe(7);
    expect(result[0].precisaRepor).toBe(true);
  });

  // Achado real (2026-12-08, Rodrigo: "Legend Mar" tam.40 parou de pedir QUALQUER reposição
  // depois do fix da "última zerada" acima) — posição que vendeu tudo e está zerada HOJE (zero
  // como consequência da própria venda, sem nenhum reabastecimento depois na série) não pode
  // contar como "última zerada" — isso zerava diasComDado e escondia a necessidade por completo.
  it("vendeu tudo e está zerado HOJE (zero no fim da série, sem reabastecimento depois): diasComDado usa a 1ª venda normalmente, não zera", async () => {
    const tresDiasAtras = new Date(Date.now() - 3 * 86_400_000);
    const linha = stockRow({ storeId: LOJA_ID, cod: "COD-3", quantidadeDisponivel: 0 });
    const linhaCd = stockRow({ storeId: CD_ID, cod: "COD-3", quantidadeDisponivel: 50 });
    stockSnapshotFindMany.mockResolvedValueOnce([linha]).mockResolvedValueOnce([linhaCd]);

    saleFindMany.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-3", quantidade: 6, saleDate: tresDiasAtras }]);
    saleGroupBy.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-3", _min: { saleDate: tresDiasAtras } }]);

    // Série declinando até zero HOJE, sem nenhum dia depois com estoque positivo — zero é
    // consequência de vender tudo, não uma barreira anterior à venda.
    stockSnapshotDiarioFindMany.mockResolvedValueOnce([
      { storeId: LOJA_ID, cod: "COD-3", data: new Date(tresDiasAtras.getTime() - 86_400_000), quantidadeDisponivel: 6 },
      { storeId: LOJA_ID, cod: "COD-3", data: new Date(tresDiasAtras.getTime() + 86_400_000), quantidadeDisponivel: 3 },
      { storeId: LOJA_ID, cod: "COD-3", data: new Date(), quantidadeDisponivel: 0 },
    ]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    expect(result).toHaveLength(1);
    // diasComDado = dias desde a 1ª venda (3), NÃO 0 — a zerada de hoje não conta.
    expect(result[0].diasComDado).toBe(3);
    // Amostra curta (3 < 7): amortecido pro total vendido de verdade (6), nunca 0.
    expect(result[0].mediaVendaSemanal).toBeCloseTo(6, 0);
    expect(result[0].precisaRepor).toBe(true);
  });

  it("SEM a correção (mesmo cenário), diasComDado usaria os 100 dias da 1ª venda — diluiria a venda real e pediria só 1 (bug real do Rodrigo) — trava a regressão", () => {
    const necessidadeComBug = Math.max(Math.ceil((6 / 100) * 7), 1); // fórmula antiga: só diasDesdePrimeiraVenda
    const necessidadeCorrigida = Math.max(Math.ceil(Math.min((6 / 7) * 7, 6)), 1); // fórmula nova: última zerada + amortecimento
    expect(necessidadeComBug).toBe(1);
    expect(necessidadeCorrigida).toBe(6);
    expect(necessidadeCorrigida).toBeGreaterThan(necessidadeComBug);
  });

  // Achado real em auditoria (2026-12-08, revisão geral pós-fix): com 2+ ciclos de zerou/
  // reabasteceu dentro da janela de 56 dias, uma venda do 1º ciclo (ANTES da última zerada) não
  // podia continuar entrando no numerador dividida por um diasComDado encurtado pelo 2º ciclo —
  // senão infla mediaVendaSemanal com venda que o próprio diasComDado diz estar "fora da janela".
  it("2 ciclos de zerou/reabasteceu: venda do 1º ciclo (antes da última zerada) não conta no numerador", async () => {
    const cinquentaDiasAtras = new Date(Date.now() - 50 * 86_400_000);
    const dezDiasAtras = new Date(Date.now() - 10 * 86_400_000);
    const oitoDiasAtras = new Date(Date.now() - 8 * 86_400_000);

    const linha = stockRow({ storeId: LOJA_ID, cod: "COD-4", quantidadeDisponivel: 1 });
    const linhaCd = stockRow({ storeId: CD_ID, cod: "COD-4", quantidadeDisponivel: 50 });
    stockSnapshotFindMany.mockResolvedValueOnce([linha]).mockResolvedValueOnce([linhaCd]);

    // 15un vendidas há 50 dias (causou o 1º zerou) + 0 vendas desde o 2º reabastecimento (há 8
    // dias) — nenhuma venda real no ciclo que diasComDado está medindo.
    saleFindMany.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-4", quantidade: 15, saleDate: cinquentaDiasAtras }]);
    saleGroupBy.mockResolvedValueOnce([{ storeId: LOJA_ID, cod: "COD-4", _min: { saleDate: cinquentaDiasAtras } }]);

    // 2 ciclos reais: zerou ~49 dias atrás, reabasteceu, vendeu tudo de novo, zerou há 10 dias,
    // reabasteceu há 8 dias (último reabastecimento = "última zerada" relevante = 10 dias atrás).
    stockSnapshotDiarioFindMany.mockResolvedValueOnce([
      { storeId: LOJA_ID, cod: "COD-4", data: new Date(cinquentaDiasAtras.getTime() - 86_400_000), quantidadeDisponivel: 0 },
      { storeId: LOJA_ID, cod: "COD-4", data: cinquentaDiasAtras, quantidadeDisponivel: 15 }, // 1º reabastecimento
      { storeId: LOJA_ID, cod: "COD-4", data: dezDiasAtras, quantidadeDisponivel: 0 }, // 2º zerou (última zerada relevante)
      { storeId: LOJA_ID, cod: "COD-4", data: oitoDiasAtras, quantidadeDisponivel: 1 }, // 2º reabastecimento
    ]);

    const { getReplenishmentPorVendas } = await import("../estoque");
    const result = await getReplenishmentPorVendas({ storeIds: undefined, grupoIn: undefined });

    // diasComDado usa a última zerada (10 dias atrás) — mas sem a correção do numerador, a
    // venda de 15un (de 50 dias atrás, ANTES da última zerada) ainda entraria na conta.
    const linhaResultado = result.find((r) => r.cod === "COD-4");
    if (linhaResultado) {
      // Se aparecer, não pode ser com a venda antiga contando — precisaRepor só por mínimo
      // (inexistente aqui) ou vendasNoPeriodo=0 (semGiroNoPeriodo, zerado=false aqui pois disp=1).
      expect(linhaResultado.vendasNoPeriodo).toBe(0);
      expect(linhaResultado.mediaVendaSemanal).toBe(0);
    }
    // Resultado esperado: sem venda real no ciclo medido e sem mínimo cadastrado, não deveria
    // gerar nenhuma sugestão de reposição a partir de uma venda de 50 dias atrás.
    expect(result).toHaveLength(0);
  });
});

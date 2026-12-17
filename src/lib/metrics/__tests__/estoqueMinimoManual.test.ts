import { describe, it, expect, vi, beforeEach } from "vitest";
import type { VariantePorLoja } from "../distribuicao-estoque";

const getComparacaoCompleta = vi.fn();
const getVendaMediaDiariaPorCod = vi.fn();
// ClassificacaoProduto é por produto+cor desde 2026-11-19/23 — estoque-minimo-manual.ts não lê
// mais prisma.classificacaoProduto direto, usa getClassificacaoPorCods (compras-inteligencia.ts,
// já mockado em bloco aqui), que devolve um Map<cod, linha>.
const getClassificacaoPorCods = vi.fn();
const estoqueMinimoManualFindMany = vi.fn();
const productionOrderFindMany = vi.fn();
const estoqueMinimoManualFindUnique = vi.fn();
const estoqueMinimoManualUpsert = vi.fn();
const estoqueMinimoManualHistoricoCreate = vi.fn();

// getComparacaoCompleta é mockada (camada de DADO) — o teste nunca recalcula a lógica dela, só
// controla o que ela devolve. Mesmo padrão de planejamentoDistribuicao.test.ts.
vi.mock("../distribuicao-estoque", async (importActual) => {
  const actual = await importActual<typeof import("../distribuicao-estoque")>();
  return {
    ...actual,
    getComparacaoCompleta: (...a: unknown[]) => getComparacaoCompleta(...a),
  };
});

vi.mock("../compras-inteligencia", () => ({
  getVendaMediaDiariaPorCod: (...a: unknown[]) => getVendaMediaDiariaPorCod(...a),
  getClassificacaoPorCods: (...a: unknown[]) => getClassificacaoPorCods(...a),
}));

const stockSnapshotFindFirst = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    estoqueMinimoManual: {
      findMany: (...a: unknown[]) => estoqueMinimoManualFindMany(...a),
      findUnique: (...a: unknown[]) => estoqueMinimoManualFindUnique(...a),
      upsert: (...a: unknown[]) => estoqueMinimoManualUpsert(...a),
    },
    estoqueMinimoManualHistorico: { create: (...a: unknown[]) => estoqueMinimoManualHistoricoCreate(...a) },
    productionOrder: { findMany: (...a: unknown[]) => productionOrderFindMany(...a) },
    stockSnapshot: { findFirst: (...a: unknown[]) => stockSnapshotFindFirst(...a) },
  },
}));

function loja(overrides: Partial<VariantePorLoja> = {}): VariantePorLoja {
  return {
    storeId: "loja-a",
    storeCode: "A",
    storeName: "Loja A",
    tipoPosicao: "loja",
    estoqueAtual: 0,
    vendasDias30: 0,
    vendasDias60: 0,
    vendasDias90: 0,
    velocidadeDiaria: 0,
    coberturaDias: null,
    estoqueMinimo: null,
    diagnostico: "sem_dado",
    ...overrides,
  };
}

function cd(overrides: Partial<VariantePorLoja> = {}): VariantePorLoja {
  return loja({ storeId: "cd", storeCode: "CD", storeName: "CD/Site", tipoPosicao: "cd_site", ...overrides });
}

function variante(overrides: Record<string, unknown> = {}) {
  return {
    cod: "COD-1",
    produto: "Camisa Polo",
    grupo: "Polos",
    cor: "Azul",
    tamanho: "M",
    colecao: null,
    tipoCompra: null,
    vendasSite90: 0,
    porLoja: [loja()],
    ...overrides,
  };
}

beforeEach(() => {
  getComparacaoCompleta.mockReset().mockResolvedValue({ variantes: [], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
  getVendaMediaDiariaPorCod.mockReset().mockResolvedValue(new Map());
  estoqueMinimoManualFindMany.mockReset().mockResolvedValue([]);
  getClassificacaoPorCods.mockReset().mockResolvedValue(new Map());
  productionOrderFindMany.mockReset().mockResolvedValue([]);
  estoqueMinimoManualFindUnique.mockReset().mockResolvedValue(null);
  estoqueMinimoManualUpsert.mockReset();
  estoqueMinimoManualHistoricoCreate.mockReset();
  stockSnapshotFindFirst.mockReset().mockResolvedValue(null);
});

// Gate de escrita da aba Estoque Mínimo Manual · Best Seller (pedido do Rodrigo, 2026-12-03) —
// ver uso em classificacao-actions.ts (atualizarEstoqueMinimoManualBestSellerAction).
describe("codEhBestSeller (pura)", () => {
  it("true só quando colecao é exatamente BESTSELLER", async () => {
    const { codEhBestSeller } = await import("../estoque-minimo-manual");
    expect(codEhBestSeller("BESTSELLER")).toBe(true);
  });

  it("false pra qualquer outra coleção, incluindo null e string parecida", async () => {
    const { codEhBestSeller } = await import("../estoque-minimo-manual");
    expect(codEhBestSeller(null)).toBe(false);
    expect(codEhBestSeller("Drop1 Inverno.26")).toBe(false);
    expect(codEhBestSeller("bestseller")).toBe(false); // case-sensitive, mesmo valor exato do DAPIC
  });
});

describe("getColecaoDoCod (camada de dado)", () => {
  it("devolve a colecao do StockSnapshot do cod", async () => {
    stockSnapshotFindFirst.mockResolvedValue({ colecao: "BESTSELLER" });
    const { getColecaoDoCod } = await import("../estoque-minimo-manual");
    expect(await getColecaoDoCod("COD-1")).toBe("BESTSELLER");
    expect(stockSnapshotFindFirst).toHaveBeenCalledWith({ where: { cod: "COD-1" }, select: { colecao: true } });
  });

  it("devolve null quando o cod não tem nenhuma linha em StockSnapshot", async () => {
    stockSnapshotFindFirst.mockResolvedValue(null);
    const { getColecaoDoCod } = await import("../estoque-minimo-manual");
    expect(await getColecaoDoCod("COD-FANTASMA")).toBeNull();
  });
});

describe("calcularNivelAlertaMinimoManual (pura)", () => {
  it("CRITICO quando estoque consolidado < mínimo definido", async () => {
    const { calcularNivelAlertaMinimoManual } = await import("../estoque-minimo-manual");
    const nivel = calcularNivelAlertaMinimoManual({
      minimoDefinido: 100,
      estoqueConsolidado: 50,
      diasAteCruzarMinimo: null,
      tempoMedioProducaoDias: null,
    });
    expect(nivel).toBe("CRITICO");
  });

  it("SEM_MINIMO_DEFINIDO quando mínimo é null, independente do estoque", async () => {
    const { calcularNivelAlertaMinimoManual } = await import("../estoque-minimo-manual");
    const nivel = calcularNivelAlertaMinimoManual({
      minimoDefinido: null,
      estoqueConsolidado: 0,
      diasAteCruzarMinimo: null,
      tempoMedioProducaoDias: 5,
    });
    expect(nivel).toBe("SEM_MINIMO_DEFINIDO");
  });

  it("ATENCAO quando estoque >= mínimo mas diasAteCruzarMinimo <= tempoMedioProducaoDias", async () => {
    const { calcularNivelAlertaMinimoManual } = await import("../estoque-minimo-manual");
    const nivel = calcularNivelAlertaMinimoManual({
      minimoDefinido: 100,
      estoqueConsolidado: 110,
      diasAteCruzarMinimo: 5,
      tempoMedioProducaoDias: 10,
    });
    expect(nivel).toBe("ATENCAO");
  });

  it("NORMAL quando estoque confortável (diasAteCruzarMinimo bem maior que tempoMedioProducaoDias)", async () => {
    const { calcularNivelAlertaMinimoManual } = await import("../estoque-minimo-manual");
    const nivel = calcularNivelAlertaMinimoManual({
      minimoDefinido: 100,
      estoqueConsolidado: 500,
      diasAteCruzarMinimo: 200,
      tempoMedioProducaoDias: 10,
    });
    expect(nivel).toBe("NORMAL");
  });

  it("NORMAL (nunca ATENCAO inventado) quando tempoMedioProducaoDias é null, mesmo com diasAteCruzarMinimo baixo", async () => {
    const { calcularNivelAlertaMinimoManual } = await import("../estoque-minimo-manual");
    const nivel = calcularNivelAlertaMinimoManual({
      minimoDefinido: 100,
      estoqueConsolidado: 110,
      diasAteCruzarMinimo: 1,
      tempoMedioProducaoDias: null,
    });
    expect(nivel).toBe("NORMAL");
  });
});

describe("getEstoqueMinimoManual (camada de dado, tudo mockado)", () => {
  it("soma estoqueAtual de todas as posições corretamente — dobrar venda numa loja não muda o estoque consolidado", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([{ cod: "COD-1", valor: 50 }]);
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        variante({
          porLoja: [
            loja({ storeId: "loja-a", estoqueAtual: 10, vendasDias30: 5 }),
            loja({ storeId: "loja-b", estoqueAtual: 20, vendasDias30: 7 }),
            cd({ estoqueAtual: 30, vendasDias30: 9 }),
          ],
        }),
      ],
      posicoes: {},
      colunas: [],
      gradePorProdutoPosicao: {},
    });
    getVendaMediaDiariaPorCod.mockResolvedValue(new Map([["COD-1", { mediaDiaria: 2, diasComDado: 56 }]]));

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itensBase = await getEstoqueMinimoManual();
    expect(itensBase).toHaveLength(1);
    expect(itensBase[0].estoqueConsolidado).toBe(60); // 10 + 20 + 30

    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        variante({
          porLoja: [
            loja({ storeId: "loja-a", estoqueAtual: 10, vendasDias30: 10 }), // dobrou
            loja({ storeId: "loja-b", estoqueAtual: 20, vendasDias30: 7 }),
            cd({ estoqueAtual: 30, vendasDias30: 9 }),
          ],
        }),
      ],
      posicoes: {},
      colunas: [],
      gradePorProdutoPosicao: {},
    });
    const itensDepois = await getEstoqueMinimoManual();
    expect(itensDepois[0].estoqueConsolidado).toBe(60); // inalterado
  });

  it("cod sem ProductionOrder elegível tem tempoMedioProducaoDias null", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([{ cod: "COD-1", valor: 50 }]);
    getComparacaoCompleta.mockResolvedValue({
      variantes: [variante({ porLoja: [loja({ estoqueAtual: 100 })] })],
      posicoes: {},
      colunas: [],
      gradePorProdutoPosicao: {},
    });
    getVendaMediaDiariaPorCod.mockResolvedValue(new Map([["COD-1", { mediaDiaria: 1, diasComDado: 56 }]]));
    productionOrderFindMany.mockResolvedValue([]);

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual();
    expect(itens[0].tempoMedioProducaoDias).toBeNull();
  });

  it("calcula tempoMedioProducaoDias como média de (dataFinalizacaoProducao - dataEntradaCelula) por cod", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([{ cod: "COD-1", valor: 50 }]);
    getComparacaoCompleta.mockResolvedValue({
      variantes: [variante({ porLoja: [loja({ estoqueAtual: 100 })] })],
      posicoes: {},
      colunas: [],
      gradePorProdutoPosicao: {},
    });
    getVendaMediaDiariaPorCod.mockResolvedValue(new Map([["COD-1", { mediaDiaria: 1, diasComDado: 56 }]]));
    const dia = 86_400_000;
    productionOrderFindMany.mockResolvedValue([
      { cod: "COD-1", dataEntradaCelula: new Date(0), dataFinalizacaoProducao: new Date(10 * dia) },
      { cod: "COD-1", dataEntradaCelula: new Date(0), dataFinalizacaoProducao: new Date(20 * dia) },
    ]);

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual();
    expect(itens[0].tempoMedioProducaoDias).toBe(15); // média de 10 e 20
  });

  it("inclui QUALQUER SKU (não só Best Seller) — produto não classificado também aparece, sem mínimo inventado", async () => {
    // Nenhum mínimo cadastrado, nenhuma classificação — mesmo assim o cod aparece no resultado.
    getComparacaoCompleta.mockResolvedValue({
      variantes: [variante({ cod: "NAO-CLASSIFICADO-1", produto: "Produto Sem Classificação", porLoja: [loja({ estoqueAtual: 5 })] })],
      posicoes: {},
      colunas: [],
      gradePorProdutoPosicao: {},
    });

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual();
    expect(itens).toHaveLength(1);
    expect(itens[0].cod).toBe("NAO-CLASSIFICADO-1");
    expect(itens[0].tipoCompra).toBeNull();
    expect(itens[0].minimoDefinido).toBeNull();
    expect(itens[0].nivelAlerta).toBe("SEM_MINIMO_DEFINIDO");
  });

  it("expõe tipoCompra do cod (Best Seller/Drop) só como contexto, sem afetar o cálculo do mínimo", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([{ cod: "DROP-1", valor: 10 }]);
    getClassificacaoPorCods.mockResolvedValue(new Map([["DROP-1", { tipoCompra: "DROP" }]]));
    getComparacaoCompleta.mockResolvedValue({
      variantes: [variante({ cod: "DROP-1", produto: "Produto Drop", tipoCompra: "DROP", porLoja: [loja({ estoqueAtual: 20 })] })],
      posicoes: {},
      colunas: [],
      gradePorProdutoPosicao: {},
    });

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual();
    expect(itens[0].tipoCompra).toBe("DROP");
    expect(itens[0].nivelAlerta).toBe("NORMAL"); // 20 >= 10, sem relação com ser Drop
  });

  it("ordena CRITICO -> ATENCAO -> SEM_MINIMO_DEFINIDO -> NORMAL", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([
      { cod: "NORMAL-1", valor: 10 },
      { cod: "CRIT-1", valor: 100 },
      { cod: "ATENCAO-1", valor: 50 },
    ]);
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        variante({ cod: "NORMAL-1", produto: "Z Normal", porLoja: [loja({ estoqueAtual: 1000 })] }),
        variante({ cod: "SEM-MIN-1", produto: "Y SemMinimo", porLoja: [loja({ estoqueAtual: 10 })] }),
        variante({ cod: "CRIT-1", produto: "X Critico", porLoja: [loja({ estoqueAtual: 10 })] }), // < 100
        variante({ cod: "ATENCAO-1", produto: "W Atencao", porLoja: [loja({ estoqueAtual: 55 })] }), // >= 50
      ],
      posicoes: {},
      colunas: [],
      gradePorProdutoPosicao: {},
    });
    getVendaMediaDiariaPorCod.mockResolvedValue(
      new Map([
        ["NORMAL-1", { mediaDiaria: 1, diasComDado: 56 }],
        ["SEM-MIN-1", { mediaDiaria: 1, diasComDado: 56 }],
        ["CRIT-1", { mediaDiaria: 1, diasComDado: 56 }],
        ["ATENCAO-1", { mediaDiaria: 1, diasComDado: 56 }], // diasAteCruzarMinimo = 5
      ])
    );
    const dia = 86_400_000;
    productionOrderFindMany.mockResolvedValue([
      { cod: "ATENCAO-1", dataEntradaCelula: new Date(0), dataFinalizacaoProducao: new Date(10 * dia) },
    ]);

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual();

    expect(itens.map((i) => i.nivelAlerta)).toEqual(["CRITICO", "ATENCAO", "SEM_MINIMO_DEFINIDO", "NORMAL"]);
    expect(itens.map((i) => i.cod)).toEqual(["CRIT-1", "ATENCAO-1", "SEM-MIN-1", "NORMAL-1"]);
  });
});

// Aba Alertas de Estoque Mínimo (pedido do Rodrigo, 2026-12-17): a tela passou a filtrar só
// Best Seller, cobrindo as DUAS fontes que escrevem na mesma tabela EstoqueMinimoManual —
// atualizarEstoqueMinimoManualAction (Planejamento/Reposição, sem restrição) e
// atualizarEstoqueMinimoManualBestSellerAction (aba Estoque Mínimo Manual, já restrita desde
// 2026-12-03) — ver classificacao-actions.ts. Não existe campo "fonte" na tabela: as duas gravam
// a mesma linha { cod, valor } por EstoqueMinimoManual.upsert, então pro dado o teste abaixo é
// idêntico pras duas, só o nome do cod muda pra deixar claro qual fonte cada 1 representa. O
// filtro em si (colecaoIn: ["BESTSELLER"]) é passado pela página (estoque-minimo-alertas/page.tsx)
// pra dentro de ComparacaoFiltro, que getComparacaoCompleta já encaminha pra
// latestStockSnapshots — getEstoqueMinimoManual continua 100% genérica (não filtra nada sozinha),
// então o mock de getComparacaoCompleta aqui simula esse filtro real pra provar o pipeline
// completo, exatamente como a página chama.
describe("getEstoqueMinimoManual + colecaoIn BESTSELLER (filtro usado pela aba Alertas)", () => {
  function mockComparacaoFiltrandoPorColecao(
    variantes: { cod: string; produto: string; colecao: string | null; porLoja: VariantePorLoja[] }[]
  ) {
    getComparacaoCompleta.mockImplementation(async (filtro: { colecaoIn?: string[] } = {}) => {
      const lista = filtro.colecaoIn
        ? variantes.filter((v) => v.colecao != null && filtro.colecaoIn!.includes(v.colecao))
        : variantes;
      return {
        variantes: lista.map((v) => variante(v)),
        posicoes: {},
        colunas: [],
        gradePorProdutoPosicao: {},
      };
    });
  }

  it("(a) SKU Best Seller com mínimo definido via fonte Manual (Estoque Mínimo Manual) aparece", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([{ cod: "BS-MANUAL-1", valor: 50 }]);
    mockComparacaoFiltrandoPorColecao([
      { cod: "BS-MANUAL-1", produto: "Camisa Best Seller", colecao: "BESTSELLER", porLoja: [loja({ estoqueAtual: 10 })] },
    ]);

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual({ colecaoIn: ["BESTSELLER"] });

    expect(itens.map((i) => i.cod)).toEqual(["BS-MANUAL-1"]);
    expect(itens[0].nivelAlerta).toBe("CRITICO"); // 10 < 50
  });

  it("(b) SKU Best Seller com mínimo definido via fonte Planejamento/Reposição aparece", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([{ cod: "BS-REPOSICAO-1", valor: 20 }]);
    mockComparacaoFiltrandoPorColecao([
      { cod: "BS-REPOSICAO-1", produto: "Shorts Best Seller", colecao: "BESTSELLER", porLoja: [loja({ estoqueAtual: 30 })] },
    ]);

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual({ colecaoIn: ["BESTSELLER"] });

    expect(itens.map((i) => i.cod)).toEqual(["BS-REPOSICAO-1"]);
    expect(itens[0].nivelAlerta).toBe("NORMAL"); // 30 >= 20
  });

  it("(c) SKU NÃO Best Seller com mínimo definido (de qualquer fonte) NÃO aparece quando o filtro é colecaoIn=BESTSELLER", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([
      { cod: "BS-1", valor: 50 },
      { cod: "DROP-1", valor: 50 },
    ]);
    mockComparacaoFiltrandoPorColecao([
      { cod: "BS-1", produto: "Camisa Best Seller", colecao: "BESTSELLER", porLoja: [loja({ estoqueAtual: 10 })] },
      { cod: "DROP-1", produto: "Camisa Drop", colecao: "Drop Verão 26", porLoja: [loja({ estoqueAtual: 10 })] },
    ]);

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual({ colecaoIn: ["BESTSELLER"] });

    expect(itens.map((i) => i.cod)).toEqual(["BS-1"]);
  });

  it("sem o filtro (outras telas, ex. Planejamento de Estoque), continua trazendo QUALQUER coleção", async () => {
    estoqueMinimoManualFindMany.mockResolvedValue([{ cod: "DROP-1", valor: 50 }]);
    mockComparacaoFiltrandoPorColecao([
      { cod: "DROP-1", produto: "Camisa Drop", colecao: "Drop Verão 26", porLoja: [loja({ estoqueAtual: 10 })] },
    ]);

    const { getEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    const itens = await getEstoqueMinimoManual(); // sem colecaoIn
    expect(itens.map((i) => i.cod)).toEqual(["DROP-1"]);
  });
});

describe("atualizarEstoqueMinimoManual", () => {
  it("cria registro novo (primeira definição) e grava histórico com valorAnterior null", async () => {
    estoqueMinimoManualFindUnique.mockResolvedValue(null);
    estoqueMinimoManualUpsert.mockResolvedValue({ id: "id-1", cod: "COD-1", valor: 30 });

    const { atualizarEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    await atualizarEstoqueMinimoManual("COD-1", 30, "rodrigo@tvb.com");

    expect(estoqueMinimoManualHistoricoCreate).toHaveBeenCalledWith({
      data: { estoqueMinimoManualId: "id-1", valorAnterior: null, valorNovo: 30, alteradoPor: "rodrigo@tvb.com" },
    });
  });

  it("atualiza registro existente e grava histórico com valorAnterior real — nunca grava quando o valor não mudou", async () => {
    estoqueMinimoManualFindUnique.mockResolvedValue({ id: "id-1", cod: "COD-1", valor: 20 });
    estoqueMinimoManualUpsert.mockResolvedValue({ id: "id-1", cod: "COD-1", valor: 35 });

    const { atualizarEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    await atualizarEstoqueMinimoManual("COD-1", 35, "rodrigo@tvb.com");
    expect(estoqueMinimoManualHistoricoCreate).toHaveBeenCalledWith({
      data: { estoqueMinimoManualId: "id-1", valorAnterior: 20, valorNovo: 35, alteradoPor: "rodrigo@tvb.com" },
    });

    estoqueMinimoManualHistoricoCreate.mockClear();
    estoqueMinimoManualFindUnique.mockResolvedValue({ id: "id-1", cod: "COD-1", valor: 35 });
    estoqueMinimoManualUpsert.mockResolvedValue({ id: "id-1", cod: "COD-1", valor: 35 });
    await atualizarEstoqueMinimoManual("COD-1", 35, "rodrigo@tvb.com"); // mesmo valor
    expect(estoqueMinimoManualHistoricoCreate).not.toHaveBeenCalled();
  });

  it("valor=null remove o mínimo (volta a 'sem mínimo definido') sem deletar a linha, preservando histórico", async () => {
    estoqueMinimoManualFindUnique.mockResolvedValue({ id: "id-1", cod: "COD-1", valor: 35 });
    estoqueMinimoManualUpsert.mockResolvedValue({ id: "id-1", cod: "COD-1", valor: null });

    const { atualizarEstoqueMinimoManual } = await import("../estoque-minimo-manual");
    await atualizarEstoqueMinimoManual("COD-1", null, "rodrigo@tvb.com");

    expect(estoqueMinimoManualUpsert).toHaveBeenCalledWith({
      where: { cod: "COD-1" },
      create: { cod: "COD-1", valor: null, atualizadoPor: "rodrigo@tvb.com" },
      update: { valor: null, atualizadoPor: "rodrigo@tvb.com" },
    });
    expect(estoqueMinimoManualHistoricoCreate).toHaveBeenCalledWith({
      data: { estoqueMinimoManualId: "id-1", valorAnterior: 35, valorNovo: null, alteradoPor: "rodrigo@tvb.com" },
    });
  });
});

// Alerta estruturado (missão "evolução completa", Pilar IV, item #10 da matriz de priorização,
// 2026-12) — "problema + evidência + impacto + recomendação" em vez de badge solto sem contexto.
describe("construirAlertaEstoqueMinimo", () => {
  function itemBase(overrides: Partial<import("../estoque-minimo-manual").ItemMinimoManual> = {}) {
    return {
      cod: "COD-1",
      produto: "Classic Azul",
      grupo: "Camisetas",
      cor: "Azul",
      tamanho: "M",
      tipoCompra: null,
      minimoDefinido: 50,
      estoqueConsolidado: 30,
      diferenca: -20,
      percentualCobertura: 60,
      velocidadeDiariaConsolidada: 2,
      tempoMedioProducaoDias: 10,
      diasAteCruzarMinimo: 5,
      nivelAlerta: "CRITICO" as const,
      porLoja: [],
      ...overrides,
    };
  }

  it("null para NORMAL e SEM_MINIMO_DEFINIDO — não é alerta, nada a reportar", async () => {
    const { construirAlertaEstoqueMinimo } = await import("../estoque-minimo-manual");
    expect(construirAlertaEstoqueMinimo(itemBase({ nivelAlerta: "NORMAL" }))).toBeNull();
    expect(construirAlertaEstoqueMinimo(itemBase({ nivelAlerta: "SEM_MINIMO_DEFINIDO" }))).toBeNull();
  });

  it("CRITICO: problema/evidência/impacto/recomendação preenchidos com os números reais do item", async () => {
    const { construirAlertaEstoqueMinimo } = await import("../estoque-minimo-manual");
    const alerta = construirAlertaEstoqueMinimo(
      itemBase({ nivelAlerta: "CRITICO", estoqueConsolidado: 30, minimoDefinido: 50 })
    );

    expect(alerta?.severidade).toBe("critical");
    expect(alerta?.problema).toContain("Classic Azul");
    expect(alerta?.evidencia.join(" ")).toContain("30 un.");
    expect(alerta?.evidencia.join(" ")).toContain("50 un.");
    expect(alerta?.impacto).toContain("20 un."); // faltante = 50-30
    expect(alerta?.recomendacao).toMatch(/urgente/i);
    expect(alerta?.href).toBe(`/dashboard/estoque-minimo-manual?busca=${encodeURIComponent("Classic Azul")}`);
  });

  it("ATENCAO: impacto cita os dias até cruzar o mínimo e o tempo médio de produção", async () => {
    const { construirAlertaEstoqueMinimo } = await import("../estoque-minimo-manual");
    const alerta = construirAlertaEstoqueMinimo(
      itemBase({ nivelAlerta: "ATENCAO", diasAteCruzarMinimo: 5, tempoMedioProducaoDias: 10 })
    );

    expect(alerta?.severidade).toBe("warning");
    expect(alerta?.impacto).toContain("5 dia");
    expect(alerta?.impacto).toContain("10 dia");
  });

  it("ATENCAO sem tempoMedioProducaoDias/diasAteCruzarMinimo: avisa que a projeção está indisponível, nunca inventa número", async () => {
    const { construirAlertaEstoqueMinimo } = await import("../estoque-minimo-manual");
    const alerta = construirAlertaEstoqueMinimo(
      itemBase({ nivelAlerta: "ATENCAO", diasAteCruzarMinimo: null, tempoMedioProducaoDias: null })
    );

    expect(alerta?.impacto).toMatch(/indisponível/i);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

const getComparacaoCompleta = vi.fn();
const getPedidosEmAbertoPorCod = vi.fn();
const getRecomendacoesBestSeller = vi.fn();
const getRecomendacoesDrop = vi.fn();
const getDailySalesByProduto = vi.fn();
const saleGroupBy = vi.fn();
// Correção "estoque_parado" vs. "lancamento_recente" (ver planejamento-estoque.ts): novas queries
// usadas só pra decidir calcularRecemLancado. Default (beforeEach) devolve "nenhuma produção
// conhecida", que faz calcularRecemLancado sempre retornar false — ou seja, PRESERVA o
// comportamento de antes desta correção pra todo teste que não mock explicitamente o contrário.
const productionOrderGroupBy = vi.fn();
const saleAggregate = vi.fn();
const productionOrderAggregate = vi.fn();
// Achado 2026-12-08 (auditoria pós-fix de estoque.ts/distribuicao-estoque.ts): vendasDias90 por
// produto passou de groupBy(_sum) pra findMany (precisa de saleDate pra respeitar a "última
// zerada" — ver ultimaZeradaByProduto em planejamento-estoque.ts). Default (beforeEach) devolve
// [] — testes que não mockam explicitamente nenhuma venda de 90 dias continuam vendo 0, igual
// sempre viram.
const saleFindMany = vi.fn();
const stockSnapshotDiarioFindMany = vi.fn();
const returnGroupBy = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    sale: {
      groupBy: (...a: unknown[]) => saleGroupBy(...a),
      aggregate: (...a: unknown[]) => saleAggregate(...a),
      findMany: (...a: unknown[]) => saleFindMany(...a),
    },
    return: { groupBy: (...a: unknown[]) => returnGroupBy(...a) },
    productionOrder: {
      groupBy: (...a: unknown[]) => productionOrderGroupBy(...a),
      aggregate: (...a: unknown[]) => productionOrderAggregate(...a),
    },
    stockSnapshotDiario: { findMany: (...a: unknown[]) => stockSnapshotDiarioFindMany(...a) },
  },
}));

// diagnosticarVariante é função pura (sem Prisma) — mantida real, não mockada, pra testar a
// integração de verdade com a mesma régua usada no resto do Radar.
vi.mock("../distribuicao-estoque", async (importActual) => {
  const actual = await importActual<typeof import("../distribuicao-estoque")>();
  return { ...actual, getComparacaoCompleta: (...a: unknown[]) => getComparacaoCompleta(...a) };
});

vi.mock("../compras-inteligencia", () => ({
  getPedidosEmAbertoPorCod: (...a: unknown[]) => getPedidosEmAbertoPorCod(...a),
  getRecomendacoesBestSeller: (...a: unknown[]) => getRecomendacoesBestSeller(...a),
  getRecomendacoesDrop: (...a: unknown[]) => getRecomendacoesDrop(...a),
}));

vi.mock("../vendas", () => ({
  getDailySalesByProduto: (...a: unknown[]) => getDailySalesByProduto(...a),
}));

function baseVariante(overrides: Record<string, unknown> = {}) {
  return {
    cod: "COD-1",
    produto: "Camisa Polo",
    grupo: "Polos",
    cor: "Azul",
    tamanho: "M",
    colecao: null,
    tipoCompra: null,
    vendasSite90: 0,
    porLoja: [
      { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 10, vendasDias30: 3, vendasDias60: 6, vendasDias90: 9, velocidadeDiaria: 0.1, coberturaDias: 100, estoqueMinimo: null, diagnostico: "equilibrado" },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  getComparacaoCompleta.mockReset();
  getPedidosEmAbertoPorCod.mockReset().mockResolvedValue(new Map());
  getRecomendacoesBestSeller.mockReset().mockResolvedValue([]);
  getRecomendacoesDrop.mockReset().mockResolvedValue([]);
  getDailySalesByProduto.mockReset().mockResolvedValue([]);
  saleGroupBy.mockReset();
  saleFindMany.mockReset().mockResolvedValue([]);
  stockSnapshotDiarioFindMany.mockReset().mockResolvedValue([]);
  returnGroupBy.mockReset().mockResolvedValue([]);
  productionOrderGroupBy.mockReset().mockResolvedValue([]);
  saleAggregate.mockReset().mockResolvedValue({ _min: { saleDate: null } });
  productionOrderAggregate.mockReset().mockResolvedValue({ _min: { dataFinalizacaoProducao: null } });
});

describe("getProdutosPlanejamento", () => {
  it("agrega por produto (não por cod) somando estoque de todas as posições", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({ cod: "COD-1", tamanho: "P", porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 10, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] }),
        baseVariante({ cod: "COD-2", tamanho: "M", porLoja: [{ storeId: "cd", storeCode: "CD", storeName: "CD/Site", tipoPosicao: "cd_site", estoqueAtual: 5, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy.mockResolvedValue([]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const result = await getProdutosPlanejamento();

    expect(result).toHaveLength(1);
    expect(result[0].produto).toBe("Camisa Polo");
    expect(result[0].estoqueTotal).toBe(15);
    expect(result[0].estoqueLojas).toBe(10);
    expect(result[0].estoqueCD).toBe(5);
    expect(result[0].cods).toEqual(expect.arrayContaining(["COD-1", "COD-2"]));
  });

  it("NUNCA soma porLoja[].vendasDias30 (evita contar 2x a demanda que o CD/Site já embute das lojas) — vendas vêm de uma query direta por produto", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 10, vendasDias30: 100, vendasDias60: 100, vendasDias90: 100, velocidadeDiaria: 1, coberturaDias: 10, estoqueMinimo: null, diagnostico: "equilibrado" },
            { storeId: "cd", storeCode: "CD", storeName: "CD/Site", tipoPosicao: "cd_site", estoqueAtual: 20, vendasDias30: 150, vendasDias60: 150, vendasDias90: 150, velocidadeDiaria: 1, coberturaDias: 20, estoqueMinimo: null, diagnostico: "equilibrado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    // Resposta real e independente da query direta de Sale por produto — não tem relação com os
    // números (propositalmente diferentes) do mock de porLoja acima, pra provar que a função usa
    // ESTA fonte, não a soma de porLoja.
    saleGroupBy.mockImplementation(({ where }: { where: { saleDate?: { gte: Date } } }) => {
      if (!where.saleDate) return Promise.resolve([{ produto: "Camisa Polo", _min: { saleDate: new Date("2026-01-01") } }]);
      return Promise.resolve([{ produto: "Camisa Polo", _sum: { quantidade: 42 } }]);
    });

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const result = await getProdutosPlanejamento();

    expect(result[0].vendasDias30).toBe(42);
    expect(result[0].vendasDias30).not.toBe(250); // 100 + 150, a soma errada que dobraria a contagem
  });

  it("classificação MISTO quando cods do mesmo produto têm tipoCompra diferente", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({ cod: "COD-1", tipoCompra: "BEST_SELLER" }),
        baseVariante({ cod: "COD-2", tipoCompra: "DROP" }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy.mockResolvedValue([]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const result = await getProdutosPlanejamento();

    expect(result[0].classificacao).toBe("MISTO");
  });

  it("classificação NAO_CLASSIFICADO quando nenhum cod tem tipoCompra", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [baseVariante({ tipoCompra: null })], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    saleGroupBy.mockResolvedValue([]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const result = await getProdutosPlanejamento();

    expect(result[0].classificacao).toBe("NAO_CLASSIFICADO");
  });

  it("cobertura null (\"dados insuficientes\") quando histórico de venda é menor que 14 dias", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [baseVariante()], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    const hoje = new Date();
    const seteDiasAtras = new Date(hoje.getTime() - 7 * 86_400_000);
    saleGroupBy.mockImplementation(({ where }: { where: { saleDate?: unknown } }) => {
      if (!where.saleDate) return Promise.resolve([{ produto: "Camisa Polo", _min: { saleDate: seteDiasAtras } }]);
      return Promise.resolve([{ produto: "Camisa Polo", _sum: { quantidade: 20 } }]);
    });

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const result = await getProdutosPlanejamento();

    expect(result[0].confiavel).toBe(false);
    expect(result[0].coberturaDias).toBeNull();
    expect(result[0].velocidadeDiaria).toBe(0);
  });

  it("quantidade em trânsito nunca entra no estoqueTotal e expõe transitoConfiavel=false (ProductionOrder sem ETA)", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [baseVariante({ porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 7, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] })], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    saleGroupBy.mockResolvedValue([]);
    getPedidosEmAbertoPorCod.mockResolvedValue(new Map([["COD-1", [{ quantidade: 50, dataPrevista: null, confiavel: false, origem: "Ordem de produção em aberto" }]]]));

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const result = await getProdutosPlanejamento();

    expect(result[0].estoqueTotal).toBe(7);
    expect(result[0].quantidadeEmTransito).toBe(50);
    expect(result[0].transitoConfiavel).toBe(false);
  });

  it("necessidadeReposicao verdadeira só em ruptura/cobertura_critica, nunca em excesso/parado/equilibrado", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [baseVariante({ porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 0, vendasDias30: 10, vendasDias60: 10, vendasDias90: 10, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] })], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    const hoje = new Date();
    const noventaDiasAtras = new Date(hoje.getTime() - 90 * 86_400_000);
    saleGroupBy.mockImplementation(({ where }: { where: { saleDate?: unknown } }) => {
      if (!where.saleDate) return Promise.resolve([{ produto: "Camisa Polo", _min: { saleDate: noventaDiasAtras } }]);
      return Promise.resolve([{ produto: "Camisa Polo", _sum: { quantidade: 30 } }]);
    });
    saleFindMany.mockResolvedValue([{ produto: "Camisa Polo", quantidade: 30, saleDate: hoje }]); // vendasDias90

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const result = await getProdutosPlanejamento();

    expect(result[0].situacao).toBe("ruptura"); // estoqueAtual=0, vendasDias90>0
    expect(result[0].necessidadeReposicao).toBe(true);
  });
});

describe("getProdutoPlanejamentoDetalhe", () => {
  it("nunca soma tamanhos de cores diferentes na mesma linha (curva de tamanho por cor)", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({ cod: "COD-AZUL-M", cor: "Azul", tamanho: "M", porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 10, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] }),
        baseVariante({ cod: "COD-VERMELHO-M", cor: "Vermelho", tamanho: "M", porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 999, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });

    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    expect(detalhe).not.toBeNull();
    const azul = detalhe!.porCor.find((c) => c.cor === "Azul")!;
    const vermelho = detalhe!.porCor.find((c) => c.cor === "Vermelho")!;
    expect(azul.porTamanho.find((t) => t.tamanho === "M")!.estoqueTotal).toBe(10);
    expect(vermelho.porTamanho.find((t) => t.tamanho === "M")!.estoqueTotal).toBe(999);
  });

  it("devolve null quando o produto não existe nas variantes", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });

    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Produto Inexistente");

    expect(detalhe).toBeNull();
  });
});

// Reconciliação de totais (pedido explícito do Rodrigo, 2026-11-16): cenário com 2 cores × 2
// tamanhos × 2 posições (1 loja + 1 CD/Site) = 8 combinações. A soma de QUALQUER corte do
// detalhe (por cor→tamanho, por loja) tem que bater exatamente com o total do produto que
// getProdutosPlanejamento devolve na lista principal — nenhuma combinação pode sumir nem ser
// contada 2x entre os dois níveis (lista vs. detalhe).
describe("getProdutosPlanejamento × getProdutoPlanejamentoDetalhe — reconciliação de totais", () => {
  const CENARIO_8_COMBINACOES = [
    baseVariante({ cod: "AZ-P", cor: "Azul", tamanho: "P", porLoja: [
      { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 3, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
      { storeId: "cd", storeCode: "CD", storeName: "CD/Site", tipoPosicao: "cd_site", estoqueAtual: 7, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
    ] }),
    baseVariante({ cod: "AZ-M", cor: "Azul", tamanho: "M", porLoja: [
      { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 5, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
      { storeId: "cd", storeCode: "CD", storeName: "CD/Site", tipoPosicao: "cd_site", estoqueAtual: 11, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
    ] }),
    baseVariante({ cod: "VM-P", cor: "Vermelho", tamanho: "P", porLoja: [
      { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 2, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
      { storeId: "cd", storeCode: "CD", storeName: "CD/Site", tipoPosicao: "cd_site", estoqueAtual: 4, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
    ] }),
    baseVariante({ cod: "VM-M", cor: "Vermelho", tamanho: "M", porLoja: [
      { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 6, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
      { storeId: "cd", storeCode: "CD", storeName: "CD/Site", tipoPosicao: "cd_site", estoqueAtual: 8, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
    ] }),
  ];
  // Soma manual das 8 combinações (4 cods × 2 posições): 3+7+5+11+2+4+6+8 = 46.
  const TOTAL_ESPERADO = 46;

  beforeEach(() => {
    getComparacaoCompleta.mockResolvedValue({ variantes: CENARIO_8_COMBINACOES, posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    saleGroupBy.mockResolvedValue([]);
  });

  it("soma por cor→tamanho do detalhe bate com o estoqueTotal da lista principal", async () => {
    const { getProdutosPlanejamento, getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const [listaProduto] = await getProdutosPlanejamento();
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    expect(listaProduto.estoqueTotal).toBe(TOTAL_ESPERADO);

    const somaDoDetalhePorCorTamanho = detalhe!.porCor.reduce(
      (soma, c) => soma + c.porTamanho.reduce((s, t) => s + t.estoqueTotal, 0),
      0
    );
    expect(somaDoDetalhePorCorTamanho).toBe(TOTAL_ESPERADO);
  });

  it("soma por loja/CD do detalhe bate com o estoqueTotal da lista principal, e CD+lojas bate com estoqueCD+estoqueLojas", async () => {
    const { getProdutosPlanejamento, getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const [listaProduto] = await getProdutosPlanejamento();
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    const somaPorLoja = detalhe!.porLoja.reduce((s, l) => s + l.estoqueAtual, 0);
    expect(somaPorLoja).toBe(TOTAL_ESPERADO);

    const cd = detalhe!.porLoja.find((l) => l.tipoPosicao === "cd_site")!;
    const loja = detalhe!.porLoja.find((l) => l.tipoPosicao === "loja")!;
    expect(cd.estoqueAtual).toBe(listaProduto.estoqueCD);
    expect(loja.estoqueAtual).toBe(listaProduto.estoqueLojas);
    expect(listaProduto.estoqueCD + listaProduto.estoqueLojas).toBe(TOTAL_ESPERADO);
  });

  it("cada cor individual soma certo (Azul = 3+7+5+11 = 26, Vermelho = 2+4+6+8 = 20) — nenhum SKU vaza pra cor errada", async () => {
    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    const totalPorCor = (cor: string) =>
      detalhe!.porCor.find((c) => c.cor === cor)!.porTamanho.reduce((s, t) => s + t.estoqueTotal, 0);

    expect(totalPorCor("Azul")).toBe(26);
    expect(totalPorCor("Vermelho")).toBe(20);
    expect(totalPorCor("Azul") + totalPorCor("Vermelho")).toBe(TOTAL_ESPERADO);
  });
});

// Fase 2 (2026-11-16): tendência, demanda possivelmente mascarada, e a correção de
// coberturaDias/diagnostico por loja (antes vinha do primeiro cod visto, agora é o agregado real).
describe("getProdutosPlanejamento — Fase 2 (tendência, demanda mascarada)", () => {
  const hoje = new Date();
  const confiavelDesde = new Date(hoje.getTime() - 30 * 86_400_000); // 30 dias de histórico, >= 14 (confiável)

  function mockVendas(v30: number, v60: number, v90: number) {
    saleGroupBy
      .mockReset()
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: v30 } }]) // janela 30d
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: v60 } }]) // janela 60d
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _min: { saleDate: confiavelDesde } }]); // histórico
    // janela 90d — findMany (não groupBy/_sum), ver ultimaZeradaByProduto em planejamento-estoque.ts.
    saleFindMany.mockReset().mockResolvedValue(v90 > 0 ? [{ produto: "Camisa Polo", quantidade: v90, saleDate: hoje }] : []);
  }

  it("tendência 'crescimento' quando vendasDias30 supera a janela anterior em mais de 20%", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [baseVariante()], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    mockVendas(30, 40, 50); // janela anterior (60-30) = 10; 30 > 10*1.2

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.tendencia).toBe("crescimento");
  });

  it("tendência 'desaceleracao' quando vendasDias30 cai mais de 20% da janela anterior", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [baseVariante()], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    mockVendas(5, 55, 60); // janela anterior (60-30) = 50; 5 < 50*0.8

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.tendencia).toBe("desaceleracao");
  });

  it("tendência 'estavel' quando a variação fica dentro de 20% pra cima ou pra baixo", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [baseVariante()], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    mockVendas(20, 40, 60); // janela anterior (60-20) = 20; 20 == 20 (dentro da faixa 0.8x-1.2x)

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.tendencia).toBe("estavel");
  });

  it("tendência 'sem_dado' quando não confiável (menos de 14 dias de histórico), nunca força crescimento/desaceleração sem base", async () => {
    getComparacaoCompleta.mockResolvedValue({ variantes: [baseVariante()], posicoes: {}, colunas: [], gradePorProdutoPosicao: {} });
    const seteDiasAtras = new Date(hoje.getTime() - 7 * 86_400_000);
    saleGroupBy
      .mockReset()
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 100 } }])
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 10 } }])
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _min: { saleDate: seteDiasAtras } }]);
    saleFindMany.mockReset().mockResolvedValue([{ produto: "Camisa Polo", quantidade: 10, saleDate: hoje }]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.tendencia).toBe("sem_dado");
  });

  it("demandaPossivelmenteMascarada é true em ruptura/cobertura_critica e NUNCA inventa um número de demanda — só o aviso booleano", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [baseVariante({ porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 0, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] })],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    mockVendas(0, 0, 10); // vendeu nos 90d, estoque zerado agora -> ruptura

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.situacao).toBe("ruptura");
    expect(r.demandaPossivelmenteMascarada).toBe(true);
    expect(typeof r.demandaPossivelmenteMascarada).toBe("boolean"); // nunca um número fabricado
  });

  it("demandaPossivelmenteMascarada é false quando a situação é equilibrada/excesso (estoque não é o fator limitante)", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [baseVariante({ porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 1000, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] })],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    mockVendas(10, 20, 30);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.situacao).toBe("cobertura_excessiva");
    expect(r.demandaPossivelmenteMascarada).toBe(false);
  });
});

describe("getProdutoPlanejamentoDetalhe — Fase 2: correção da cobertura/diagnóstico por loja", () => {
  it("agrega vendasDias30/90 de TODOS os cods do produto por loja antes de calcular cobertura/diagnóstico (não usa mais o valor do primeiro cod visto)", async () => {
    // Produto com 2 cods na MESMA loja: o 1º tem vendasDias90=0 (pareceria ruptura isolado), o
    // 2º tem vendasDias90 alto e bastante estoque. Se o bug antigo (pegar só o 1º cod) ainda
    // existisse, o diagnóstico da loja sairia da leitura isolada do 1º cod; agregado correto, o
    // estoque do 2º cod garante cobertura saudável.
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({ cod: "COD-1", cor: "Azul", porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 0, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }] }),
        baseVariante({ cod: "COD-2", cor: "Vermelho", porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 900, vendasDias30: 3, vendasDias60: 6, vendasDias90: 9, velocidadeDiaria: 0.1, coberturaDias: 9000, estoqueMinimo: null, diagnostico: "cobertura_excessiva" }] }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    // Produto com histórico ANTIGO (>90 dias) — preserva o cenário original do teste (agregação
    // por loja, não a correção de diluição de 2026-12-08, que é testada em describe próprio
    // abaixo). Sem isso, o default de beforeEach (_min.saleDate: null = "nunca vendeu") faria
    // confiavelVelocidade=false e o diagnóstico cair pra "sem_dado", quebrando o que este teste
    // realmente quer verificar (agregação).
    saleAggregate.mockResolvedValueOnce({ _min: { saleDate: new Date(Date.now() - 200 * 86_400_000) } });
    // vendasDias90Efetivo da loja (achado 2026-12-08: recalculado por loja, não herdado direto
    // de porLoja) — mesmo total agregado (9) que o cenário original já esperava.
    saleFindMany.mockResolvedValue([{ storeId: "loja-a", quantidade: 9, saleDate: new Date() }]);

    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    const loja = detalhe!.porLoja.find((l) => l.posicaoId === "loja-a")!;
    expect(loja.estoqueAtual).toBe(900); // 0 + 900, agregado
    expect(loja.vendasDias30).toBe(3); // 0 + 3, agregado
    expect(loja.vendasDias90).toBe(9); // 0 + 9, agregado
    expect(loja.diagnostico).toBe("cobertura_excessiva"); // reflete o AGREGADO, não o 1º cod (que seria "sem_dado")
  });
});

// Correção 2026-12-08 (pedido real do Rodrigo): "Reposição por Vendas" (getReplenishmentPorVendas,
// estoque.ts) tinha o mesmo bug — venda real dividida pelos 90/56 dias CHEIOS mesmo quando o
// produto só tem alguns dias de histórico, diluindo a velocidade. Aqui trava a correção espelhada
// em getProdutosPlanejamento/getProdutoPlanejamentoDetalhe (planejamento-estoque.ts).
describe("getProdutosPlanejamento — velocidadeDiaria não dilui produto com histórico parcial (<90 dias, mas confiável)", () => {
  it("produto com 20 dias de histórico vendendo 60un/90d-janela: velocidade usa os 20 dias reais, não 90 fixos", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 100, vendasDias30: 60, vendasDias60: 60, vendasDias90: 60, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy
      .mockReset()
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 60 } }]) // v30
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 60 } }]) // v60
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _min: { saleDate: new Date(Date.now() - 20 * 86_400_000) } }]); // histórico
    saleFindMany.mockReset().mockResolvedValue([{ produto: "Camisa Polo", quantidade: 60, saleDate: new Date() }]); // v90
    productionOrderGroupBy.mockResolvedValue([]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.diasHistoricoDisponivel).toBe(20);
    expect(r.confiavel).toBe(true);
    // 60un / 20 dias reais = 3/dia — NUNCA 60/90 ≈ 0,67/dia (bug antigo, diluído).
    expect(r.velocidadeDiaria).toBeCloseTo(3, 1);
  });

  it("produto com histórico ANTIGO (>90 dias): velocidade continua idêntica a antes (divide por 90, sem mudança de comportamento)", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 100, vendasDias30: 30, vendasDias60: 60, vendasDias90: 90, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy
      .mockReset()
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 30 } }])
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 60 } }])
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _min: { saleDate: new Date(Date.now() - 365 * 86_400_000) } }]);
    saleFindMany.mockReset().mockResolvedValue([{ produto: "Camisa Polo", quantidade: 90, saleDate: new Date() }]);
    productionOrderGroupBy.mockResolvedValue([]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.diasHistoricoDisponivel).toBeGreaterThan(90);
    // 90un / 90 dias (travado no teto) = 1/dia — mesmo valor que a fórmula antiga (90/90) dava.
    expect(r.velocidadeDiaria).toBeCloseTo(1, 1);
  });

  it("produto com só 5 dias de histórico (abaixo do mínimo confiável de 14): velocidadeDiaria fica 0, não extrapola de amostra mínima", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 20, vendasDias30: 10, vendasDias60: 10, vendasDias90: 10, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy
      .mockReset()
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 10 } }])
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 10 } }])
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _min: { saleDate: new Date(Date.now() - 5 * 86_400_000) } }]);
    saleFindMany.mockReset().mockResolvedValue([{ produto: "Camisa Polo", quantidade: 10, saleDate: new Date() }]);
    productionOrderGroupBy.mockResolvedValue([]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.confiavel).toBe(false);
    expect(r.velocidadeDiaria).toBe(0);
  });
});

// Achado real em auditoria (2026-12-08): "dias de histórico" sozinho não sabe se o produto teve
// ESTOQUE DISPONÍVEL durante esse tempo todo — mesma classe de bug já corrigida em
// getReplenishmentPorVendas (estoque.ts) e distribuicao-estoque.ts, nunca antes aplicada aqui
// (este arquivo não usava StockSnapshotDiario).
describe("getProdutosPlanejamento — produto que ficou zerado no meio da janela e reabasteceu", () => {
  it("1ª venda há 80 dias (10un), ficou zerado 70 dias, reabasteceu há 10 dias e vendeu 5un: velocidade usa só os 10 dias reais e só a venda pós-reabastecimento", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          cod: "COD-1",
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 5, vendasDias30: 5, vendasDias60: 5, vendasDias90: 15, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    const oitentaDiasAtras = new Date(Date.now() - 80 * 86_400_000);
    const onzeDiasAtras = new Date(Date.now() - 11 * 86_400_000);
    const dezDiasAtras = new Date(Date.now() - 10 * 86_400_000);

    saleGroupBy
      .mockReset()
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 5 } }]) // v30 (só a venda recente)
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _sum: { quantidade: 5 } }]) // v60
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _min: { saleDate: oitentaDiasAtras } }]); // histórico real
    // v90: 10un de 80 dias atrás (antes de zerar) + 5un de 10 dias atrás (depois de reabastecer).
    saleFindMany.mockReset().mockResolvedValue([
      { produto: "Camisa Polo", quantidade: 10, saleDate: oitentaDiasAtras },
      { produto: "Camisa Polo", quantidade: 5, saleDate: dezDiasAtras },
    ]);
    // Zerou 11 dias atrás, reabasteceu 10 dias atrás (reabastecimento real, com estoque positivo
    // depois na série).
    stockSnapshotDiarioFindMany.mockReset().mockResolvedValue([
      { cod: "COD-1", data: onzeDiasAtras, quantidadeDisponivel: 0 },
      { cod: "COD-1", data: dezDiasAtras, quantidadeDisponivel: 5 },
    ]);
    productionOrderGroupBy.mockResolvedValue([]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    // diasComDado90 = dias desde o DIA ZERADO em si (11), NUNCA os 80 dias desde a 1ª venda.
    // vendasDias90 = só a venda pós-reabastecimento (5), NUNCA a venda antiga de 80 dias atrás.
    // velocidadeDiaria = 5/11 ≈ 0,45/dia — NUNCA 15/80 ≈ 0,19/dia (bug antigo, diluído por
    // período zerado + venda antiga fora da janela que o próprio diasComDado afirma medir).
    expect(r.velocidadeDiaria).toBeCloseTo(5 / 11, 2);
  });
});

describe("getProdutoPlanejamentoDetalhe — velocidadeDiaria por loja não dilui histórico parcial", () => {
  it("produto com 20 dias de histórico: velocidade da loja usa os 20 dias reais, não 90 fixos", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 100, vendasDias30: 60, vendasDias60: 60, vendasDias90: 60, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleAggregate.mockResolvedValueOnce({ _min: { saleDate: new Date(Date.now() - 20 * 86_400_000) } });
    saleFindMany.mockResolvedValue([{ storeId: "loja-a", quantidade: 60, saleDate: new Date() }]);

    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    const loja = detalhe!.porLoja.find((l) => l.posicaoId === "loja-a")!;
    // 60un / 20 dias reais -> cobertura = 100/(60/20) ≈ 33,3 dias, não 100/(60/90) ≈ 150 dias
    // (que mascararia uma cobertura real muito mais curta).
    expect(loja.coberturaDias).toBeCloseTo(100 / (60 / 20), 0);
  });

  it("produto com só 5 dias de histórico (abaixo do mínimo confiável): coberturaDias fica null, não extrapola", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 20, vendasDias30: 10, vendasDias60: 10, vendasDias90: 10, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleAggregate.mockResolvedValueOnce({ _min: { saleDate: new Date(Date.now() - 5 * 86_400_000) } });

    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    const loja = detalhe!.porLoja.find((l) => l.posicaoId === "loja-a")!;
    expect(loja.coberturaDias).toBeNull();
  });

  // Achado real em auditoria (2026-12-08): a loja específica pode ter ficado zerada no meio da
  // janela e reabastecido, mesmo o PRODUTO como um todo sendo antigo (1ª venda há muito tempo,
  // possivelmente noutra loja) — mesma classe de bug já corrigida no agregado por produto acima,
  // agora também aplicada por loja.
  it("loja específica zerou e reabasteceu há poucos dias (produto antigo): velocidade da loja usa a última zerada dela, não os dias desde a 1ª venda do produto", async () => {
    const duzentosDiasAtras = new Date(Date.now() - 200 * 86_400_000);
    const onzeDiasAtras = new Date(Date.now() - 11 * 86_400_000);
    const dezDiasAtras = new Date(Date.now() - 10 * 86_400_000);

    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          cod: "COD-1",
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 5, vendasDias30: 5, vendasDias60: 5, vendasDias90: 15, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    // Produto antigo (1ª venda há 200 dias, bem acima de 90) — confiavelVelocidade=true,
    // diasComDado90Detalhe travado em 90 (teto da janela).
    saleAggregate.mockResolvedValueOnce({ _min: { saleDate: duzentosDiasAtras } });
    // 10un de 80 dias atrás (antes da loja zerar) + 5un de 10 dias atrás (depois do reabastecimento).
    saleFindMany.mockResolvedValue([
      { storeId: "loja-a", quantidade: 10, saleDate: new Date(Date.now() - 80 * 86_400_000) },
      { storeId: "loja-a", quantidade: 5, saleDate: dezDiasAtras },
    ]);
    // Loja A zerou 11 dias atrás, reabasteceu 10 dias atrás (reabastecimento real).
    stockSnapshotDiarioFindMany.mockResolvedValue([
      { storeId: "loja-a", data: onzeDiasAtras, quantidadeDisponivel: 0 },
      { storeId: "loja-a", data: dezDiasAtras, quantidadeDisponivel: 5 },
    ]);

    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    const loja = detalhe!.porLoja.find((l) => l.posicaoId === "loja-a")!;
    // vendasDias90 efetivo = só a venda pós-reabastecimento (5), nunca a venda antiga de 80 dias.
    expect(loja.vendasDias90).toBe(5);
    // diasComDadoEfetivo = min(90, 11) = 11 (última zerada da LOJA, não os 200 dias do produto).
    // velocidadeDiaria = 5/11 ≈ 0,4545/dia -> coberturaDias = 5/(5/11) = 11.
    expect(loja.coberturaDias).toBeCloseTo(11, 0);
  });
});

// Correção "estoque_parado" vs. "lancamento_recente" (Reformulação do Planejamento de Estoque,
// 2026-11-23 — achado §3.1 da auditoria): estoque>0 + vendasDias90=0 não pode mais virar
// incondicionalmente "estoque_parado" quando o produto nunca vendeu E a produção mais antiga
// conhecida é recente. Ver calcularRecemLancado/diagnosticarVariante em distribuicao-estoque.ts.
describe("getProdutosPlanejamento — correção estoque_parado vs. lancamento_recente", () => {
  const hoje = new Date();

  it("estoque>0, nunca vendeu, produção finalizada há 20 dias (<=90) -> lancamento_recente, NUNCA estoque_parado", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 50, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy
      .mockReset()
      .mockResolvedValueOnce([]) // v30: nunca vendeu
      .mockResolvedValueOnce([]) // v60
      .mockResolvedValueOnce([]) // v90
      .mockResolvedValueOnce([]); // histórico (_min saleDate) — sem linha = nunca vendeu
    productionOrderGroupBy.mockResolvedValue([
      { produto: "Camisa Polo", _min: { dataFinalizacaoProducao: new Date(hoje.getTime() - 20 * 86_400_000) } },
    ]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.situacao).toBe("lancamento_recente");
  });

  it("estoque>0, nunca vendeu, produção finalizada há 200 dias (>90) -> continua estoque_parado (sem dado de 'ainda muito novo')", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 50, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    productionOrderGroupBy.mockResolvedValue([
      { produto: "Camisa Polo", _min: { dataFinalizacaoProducao: new Date(hoje.getTime() - 200 * 86_400_000) } },
    ]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.situacao).toBe("estoque_parado");
  });

  it("estoque>0, JÁ VENDEU antes (mesmo há muito tempo) e tem produção recente (ex.: reposição) -> continua estoque_parado, nunca lancamento_recente", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 50, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      // histórico: já vendeu há 400 dias (fora da janela de 90d usada pros totais, mas prova
      // que o produto é CONHECIDO do mercado, não um lançamento)
      .mockResolvedValueOnce([{ produto: "Camisa Polo", _min: { saleDate: new Date(hoje.getTime() - 400 * 86_400_000) } }]);
    saleFindMany.mockReset().mockResolvedValue([]); // vendasDias90 = 0
    // Produção "recente" (reposição) não deveria importar: já vendeu antes é suficiente pra NUNCA
    // ser lancamento_recente (ver calcularRecemLancado: primeiraVenda != null -> sempre false).
    productionOrderGroupBy.mockResolvedValue([
      { produto: "Camisa Polo", _min: { dataFinalizacaoProducao: new Date(hoje.getTime() - 5 * 86_400_000) } },
    ]);

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.situacao).toBe("estoque_parado");
  });

  it("sem NENHUM dado de ProductionOrder pro produto -> preserva o comportamento antigo (estoque_parado), nunca assume lançamento recente por omissão", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [
            { storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 50, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" },
          ],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleGroupBy.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    productionOrderGroupBy.mockResolvedValue([]); // sem nenhuma ordem de produção conhecida

    const { getProdutosPlanejamento } = await import("../planejamento-estoque");
    const [r] = await getProdutosPlanejamento();

    expect(r.situacao).toBe("estoque_parado");
  });
});

describe("getProdutoPlanejamentoDetalhe — correção estoque_parado vs. lancamento_recente (por loja)", () => {
  it("produto nunca vendeu e produção finalizada há 10 dias -> diagnóstico por loja é lancamento_recente", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 40, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleAggregate.mockResolvedValue({ _min: { saleDate: null } });
    productionOrderAggregate.mockResolvedValue({ _min: { dataFinalizacaoProducao: new Date(Date.now() - 10 * 86_400_000) } });

    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    const loja = detalhe!.porLoja.find((l) => l.posicaoId === "loja-a")!;
    expect(loja.diagnostico).toBe("lancamento_recente");
  });

  it("produto já vendeu antes -> diagnóstico por loja continua estoque_parado mesmo com produção recente", async () => {
    getComparacaoCompleta.mockResolvedValue({
      variantes: [
        baseVariante({
          porLoja: [{ storeId: "loja-a", storeCode: "A", storeName: "Loja A", tipoPosicao: "loja", estoqueAtual: 40, vendasDias30: 0, vendasDias60: 0, vendasDias90: 0, velocidadeDiaria: 0, coberturaDias: null, estoqueMinimo: null, diagnostico: "sem_dado" }],
        }),
      ],
      posicoes: {}, colunas: [], gradePorProdutoPosicao: {},
    });
    saleAggregate.mockResolvedValue({ _min: { saleDate: new Date(Date.now() - 365 * 86_400_000) } });
    productionOrderAggregate.mockResolvedValue({ _min: { dataFinalizacaoProducao: new Date(Date.now() - 5 * 86_400_000) } });

    const { getProdutoPlanejamentoDetalhe } = await import("../planejamento-estoque");
    const detalhe = await getProdutoPlanejamentoDetalhe("Camisa Polo");

    const loja = detalhe!.porLoja.find((l) => l.posicaoId === "loja-a")!;
    expect(loja.diagnostico).toBe("estoque_parado");
  });
});

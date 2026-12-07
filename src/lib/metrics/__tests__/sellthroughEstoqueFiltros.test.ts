import { describe, it, expect, vi, beforeEach } from "vitest";

// Auditoria 2026-11-25: Sell-through/Cohort/Cobertura/Estoque×Vendas tinham numerador e
// denominador respeitando filtros diferentes (Loja, Tabela de Preço, Marca) — essa suíte trava o
// comportamento corrigido: mesmo universo de filtro nos dois lados, exceto onde o schema não
// permite (documentado caso a caso).

const saleGroupBy = vi.fn();
const giftGroupBy = vi.fn();
const stockSnapshotGroupBy = vi.fn();
const returnGroupBy = vi.fn();
const saleFindMany = vi.fn();
const queryRaw = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    sale: {
      groupBy: (...a: unknown[]) => saleGroupBy(...a),
      findMany: (...a: unknown[]) => saleFindMany(...a),
    },
    gift: { groupBy: (...a: unknown[]) => giftGroupBy(...a) },
    stockSnapshot: { groupBy: (...a: unknown[]) => stockSnapshotGroupBy(...a) },
    return: { groupBy: (...a: unknown[]) => returnGroupBy(...a) },
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
  },
}));

beforeEach(() => {
  saleGroupBy.mockReset().mockResolvedValue([]);
  giftGroupBy.mockReset().mockResolvedValue([]);
  stockSnapshotGroupBy.mockReset().mockResolvedValue([]);
  returnGroupBy.mockReset().mockResolvedValue([]);
  saleFindMany.mockReset().mockResolvedValue([]);
  queryRaw.mockReset().mockResolvedValue([]);
});

describe("getSellthroughByColecao — filtro de Loja e Tabela de Preço", () => {
  it("storeIds entra no where de Sale, Gift, Stock e Return quando fornecido", async () => {
    const { getSellthroughByColecao } = await import("../sellthrough");
    await getSellthroughByColecao({ storeIds: ["loja-1"], marcas: undefined, grupoIn: undefined, tabelasPreco: undefined });

    expect(saleGroupBy.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["loja-1"] } });
    expect(giftGroupBy.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["loja-1"] } });
    expect(stockSnapshotGroupBy.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["loja-1"] } });
    expect(returnGroupBy.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["loja-1"] } });
  });

  it("tabelasPreco entra no where de Sale (com OR-null), mas NUNCA no de Stock (StockSnapshot não tem esse campo)", async () => {
    const { getSellthroughByColecao } = await import("../sellthrough");
    await getSellthroughByColecao({ storeIds: undefined, marcas: undefined, grupoIn: undefined, tabelasPreco: ["VAREJO"] });

    // Correção 2026-12-07: tabelaPreco entra via OR-com-null (null = dado ainda não inferido,
    // nunca "tabela proibida"), não mais estrito — ver saleWhere() em core.ts, mesma regra.
    const condicoes = saleGroupBy.mock.calls[0][0].where.AND as Record<string, unknown>[];
    const condTabela = condicoes.find((c) => "OR" in c) as { OR: Record<string, unknown>[] };
    expect(condTabela.OR).toEqual(expect.arrayContaining([{ tabelaPreco: { in: ["VAREJO"] } }, { tabelaPreco: null }]));
    expect(stockSnapshotGroupBy.mock.calls[0][0].where).not.toHaveProperty("tabelaPreco");
    // Gift tampouco tem tabelaPreco no schema.
    expect(giftGroupBy.mock.calls[0][0].where).not.toHaveProperty("tabelaPreco");
  });

  it("marca também entra via OR-com-null (mesmo achado/regra de tabelaPreco)", async () => {
    const { getSellthroughByColecao } = await import("../sellthrough");
    await getSellthroughByColecao({ storeIds: undefined, marcas: ["TVBSHORTS"], grupoIn: undefined, tabelasPreco: undefined });

    const condicoes = saleGroupBy.mock.calls[0][0].where.AND as Record<string, unknown>[];
    const condMarca = condicoes.find((c) => "OR" in c) as { OR: Record<string, unknown>[] };
    expect(condMarca.OR).toEqual(expect.arrayContaining([{ marca: { in: ["TVBSHORTS"] } }, { marca: null }]));
  });

  it("sem filtro nenhum, nenhum where extra de storeId/AND é adicionado (comportamento anterior preservado)", async () => {
    const { getSellthroughByColecao } = await import("../sellthrough");
    await getSellthroughByColecao({ storeIds: undefined, marcas: undefined, grupoIn: undefined, tabelasPreco: undefined });

    expect(saleGroupBy.mock.calls[0][0].where).not.toHaveProperty("storeId");
    expect(saleGroupBy.mock.calls[0][0].where).not.toHaveProperty("AND");
  });
});

describe("getSellthroughColecaoDetalhe — mesmos filtros do nível coleção", () => {
  it("storeIds e tabelasPreco entram no where de Sale; storeIds entra no de Return e Stock; tabelasPreco nunca entra no de Stock", async () => {
    const { getSellthroughColecaoDetalhe } = await import("../sellthrough");
    await getSellthroughColecaoDetalhe(
      { storeIds: ["loja-1"], marcas: undefined, grupoIn: undefined, tabelasPreco: ["VAREJO"] },
      "Verão 27"
    );

    expect(saleGroupBy.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["loja-1"] } });
    // Correção 2026-12-07: tabelaPreco via OR-com-null, mesma regra de getSellthroughByColecao.
    const condicoes = saleGroupBy.mock.calls[0][0].where.AND as Record<string, unknown>[];
    const condTabela = condicoes.find((c) => "OR" in c) as { OR: Record<string, unknown>[] };
    expect(condTabela.OR).toEqual(expect.arrayContaining([{ tabelaPreco: { in: ["VAREJO"] } }, { tabelaPreco: null }]));
    expect(returnGroupBy.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["loja-1"] } });
    expect(stockSnapshotGroupBy.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["loja-1"] } });
    expect(stockSnapshotGroupBy.mock.calls[0][0].where).not.toHaveProperty("tabelaPreco");
  });
});

// Extrai os fragmentos Prisma.Sql interpolados numa chamada de $queryRaw tagged-template (mesmo
// helper já usado em salesByDayPerStore.test.ts para esse padrão no projeto).
function sqlDeTodosOsFragmentos(call: unknown[]): string {
  return call
    .filter((v): v is { sql: string } => typeof v === "object" && v !== null && "sql" in v)
    .map((v) => v.sql)
    .join(" | ");
}

describe("getColecaoCurvaVida — numerador (venda diária) respeita filtro de Loja", () => {
  it('inclui AND "storeId" = ANY quando storeIds é fornecido', async () => {
    queryRaw.mockResolvedValueOnce([]);
    const { getColecaoCurvaVida } = await import("../sellthrough");
    await getColecaoCurvaVida(
      { storeIds: ["loja-1"], marcas: undefined, grupoIn: undefined },
      [{ colecao: "Verão 27", produzido: 100 }]
    );

    const sql = sqlDeTodosOsFragmentos(queryRaw.mock.calls[0]);
    expect(sql).toContain('"storeId" = ANY');
  });

  it("sem storeIds, não filtra por loja (comportamento anterior preservado)", async () => {
    queryRaw.mockResolvedValueOnce([]);
    const { getColecaoCurvaVida } = await import("../sellthrough");
    await getColecaoCurvaVida(
      { storeIds: undefined, marcas: undefined, grupoIn: undefined },
      [{ colecao: "Verão 27", produzido: 100 }]
    );

    const sql = sqlDeTodosOsFragmentos(queryRaw.mock.calls[0]);
    expect(sql).not.toContain('"storeId" = ANY');
  });

  // Correção 2026-12-07 (achado da auditoria "evolução completa"): tabelasPreco nem estava no
  // tipo da função — numerador (venda diária) ignorava completamente o filtro de Tabela de Preço
  // enquanto o denominador (produzido, via getSellthroughByColecao) já respeitava.
  it('inclui AND ("tabelaPreco" = ANY ... OR "tabelaPreco" IS NULL) quando tabelasPreco é fornecido', async () => {
    queryRaw.mockResolvedValueOnce([]);
    const { getColecaoCurvaVida } = await import("../sellthrough");
    await getColecaoCurvaVida(
      { storeIds: undefined, marcas: undefined, grupoIn: undefined, tabelasPreco: ["Tabela varejo"] },
      [{ colecao: "Verão 27", produzido: 100 }]
    );

    const sql = sqlDeTodosOsFragmentos(queryRaw.mock.calls[0]);
    expect(sql).toContain('"tabelaPreco" = ANY');
    expect(sql).toContain('"tabelaPreco" IS NULL');
  });

  it('marca entra com OR-com-null ("marca" = ANY ... OR "marca" IS NULL), não estrito', async () => {
    queryRaw.mockResolvedValueOnce([]);
    const { getColecaoCurvaVida } = await import("../sellthrough");
    await getColecaoCurvaVida(
      { storeIds: undefined, marcas: ["TVBSHORTS"], grupoIn: undefined },
      [{ colecao: "Verão 27", produzido: 100 }]
    );

    const sql = sqlDeTodosOsFragmentos(queryRaw.mock.calls[0]);
    expect(sql).toContain('"marca" = ANY');
    expect(sql).toContain('"marca" IS NULL');
  });
});

describe("getSellthroughHierarquico — Sale/Gift/Return respeitam filtro de Loja (denominador por grupo/produto)", () => {
  it("storeIds entra no where de Sale e Return", async () => {
    const { getSellthroughHierarquico } = await import("../sellthrough");
    await getSellthroughHierarquico({ storeIds: ["loja-1"], marcas: undefined, grupoIn: undefined }, ["Verão 27"]);

    expect(saleGroupBy.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["loja-1"] } });
    const returnCall = returnGroupBy.mock.calls[0][0];
    expect(returnCall.where).toMatchObject({ storeId: { in: ["loja-1"] } });
  });

  // Correção 2026-12-07 (achado da auditoria "evolução completa"): tipo nem aceitava
  // tabelasPreco; marca era estrita no where de Sale/Gift.
  it("tabelasPreco entra no where de Sale (OR-com-null), mas NUNCA no de Gift (sem esse campo no schema)", async () => {
    const { getSellthroughHierarquico } = await import("../sellthrough");
    await getSellthroughHierarquico(
      { storeIds: undefined, marcas: undefined, grupoIn: undefined, tabelasPreco: ["Tabela varejo"] },
      ["Verão 27"]
    );

    const condicoes = saleGroupBy.mock.calls[0][0].where.AND as Record<string, unknown>[];
    const condTabela = condicoes.find((c) => "OR" in c && JSON.stringify(c).includes("tabelaPreco")) as {
      OR: Record<string, unknown>[];
    };
    expect(condTabela.OR).toEqual(expect.arrayContaining([{ tabelaPreco: { in: ["Tabela varejo"] } }, { tabelaPreco: null }]));
    expect(giftGroupBy.mock.calls[0][0].where).not.toHaveProperty("tabelaPreco");
    expect(giftGroupBy.mock.calls[0][0].where).not.toHaveProperty("AND");
  });

  it("marca entra via OR-com-null em Sale E em Gift", async () => {
    const { getSellthroughHierarquico } = await import("../sellthrough");
    await getSellthroughHierarquico({ storeIds: undefined, marcas: ["TVBSHORTS"], grupoIn: undefined }, ["Verão 27"]);

    const condicoesSale = saleGroupBy.mock.calls[0][0].where.AND as Record<string, unknown>[];
    const condMarcaSale = condicoesSale.find((c) => "OR" in c) as { OR: Record<string, unknown>[] };
    expect(condMarcaSale.OR).toEqual(expect.arrayContaining([{ marca: { in: ["TVBSHORTS"] } }, { marca: null }]));

    expect(giftGroupBy.mock.calls[0][0].where.OR).toEqual(
      expect.arrayContaining([{ marca: { in: ["TVBSHORTS"] } }, { marca: null }])
    );
  });
});

describe("getCurvaVidaGrupoEProduto — numerador por grupo/produto respeita filtro de Loja", () => {
  it('inclui AND "storeId" = ANY no SQL quando storeIds é fornecido (parâmetro existia na assinatura mas nunca era usado na query)', async () => {
    // getCurvaVidaGrupoEProduto chama getSellthroughHierarquico (groupBy) e depois $queryRaw —
    // precisa de retorno não-vazio no groupBy de Sale pra alcançar a query raw.
    saleGroupBy.mockResolvedValueOnce([{ colecao: "Verão 27", grupo: "Camisetas", produto: "X", _sum: { quantidade: 1, valorTotalLiquido: 1 } }]);
    queryRaw.mockResolvedValueOnce([]);

    const { getCurvaVidaGrupoEProduto } = await import("../sellthrough");
    await getCurvaVidaGrupoEProduto(
      { storeIds: ["loja-1"], marcas: undefined, grupoIn: undefined },
      ["Verão 27"],
      90
    );

    const sql = sqlDeTodosOsFragmentos(queryRaw.mock.calls[0]);
    expect(sql).toContain('"storeId" = ANY');
  });

  // Correção 2026-12-07 (achado da auditoria "evolução completa", severidade ALTA): numerador por
  // grupo/produto ignorava Tabela de Preço inteiramente e filtrava marca estrito — validado contra
  // o dev, inflava a curva de vida sempre que filtrada por Tabela de Preço.
  it('inclui AND ("tabelaPreco" = ANY ... OR "tabelaPreco" IS NULL) e marca com OR-null', async () => {
    saleGroupBy.mockResolvedValueOnce([{ colecao: "Verão 27", grupo: "Camisetas", produto: "X", _sum: { quantidade: 1, valorTotalLiquido: 1 } }]);
    queryRaw.mockResolvedValueOnce([]);

    const { getCurvaVidaGrupoEProduto } = await import("../sellthrough");
    await getCurvaVidaGrupoEProduto(
      { storeIds: undefined, marcas: ["TVBSHORTS"], grupoIn: undefined, tabelasPreco: ["Tabela varejo"] },
      ["Verão 27"],
      90
    );

    const sql = sqlDeTodosOsFragmentos(queryRaw.mock.calls[0]);
    expect(sql).toContain('"tabelaPreco" = ANY');
    expect(sql).toContain('"tabelaPreco" IS NULL');
    expect(sql).toContain('"marca" = ANY');
    expect(sql).toContain('"marca" IS NULL');
  });
});

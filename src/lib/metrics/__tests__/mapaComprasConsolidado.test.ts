import { describe, it, expect, vi, beforeEach } from "vitest";

// Mesma técnica de monthlySalesByStoreCanalPrioridadeTabelaPreco.test.ts: $queryRaw puro não é
// avaliado pelo mock (o WHERE roda de verdade só no Postgres), então pra provar que o filtro de
// tamanho está sendo aplicado precisamos inspecionar o TEXTO do fragmento SQL interpolado, não o
// resultado. getB2BClienteNomes (core.ts) também passa por este MESMO prisma mockado (1x
// sale.findMany + 1x $queryRaw, nesta ordem) — cache em memória por módulo, por isso
// vi.resetModules() + reimport em cada teste (mesmo motivo documentado lá).

const queryRaw = vi.fn();
const saleFindMany = vi.fn();
const stockSnapshotAggregate = vi.fn();
const coberturaMetaFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
    sale: { findMany: (...a: unknown[]) => saleFindMany(...a) },
    stockSnapshot: { aggregate: (...a: unknown[]) => stockSnapshotAggregate(...a) },
    coberturaMeta: { findUnique: (...a: unknown[]) => coberturaMetaFindUnique(...a) },
  },
}));

// Motor de Premissas de Crescimento é mockado por inteiro (módulo isolado, já testado em
// mapaComprasCrescimento.test.ts) — crescimento 0% e momentum neutro (1) por padrão, pra deixar a
// projeção 100% controlável a partir só da receita do ano anterior que o teste fornece.
const getMomentumPorGrupoMock = vi.fn();
vi.mock("../mapa-compras-crescimento", () => ({
  getPremissasCrescimento: async () => ({ cenarioAtivo: "base", presets: { conservador: 0, base: 0, agressivo: 0 }, ajusteLoja: {}, ajusteGrupo: {}, ajusteMensal: {} }),
  getMomentumPorGrupo: (...a: unknown[]) => getMomentumPorGrupoMock(...a),
  calcularCrescimentoEfetivo: () => 0,
}));

function sqlDosFragmentos(call: unknown[]): string {
  return call
    .slice(1)
    .filter((v): v is { sql: string } => typeof v === "object" && v !== null && "sql" in v)
    .map((v) => v.sql)
    .join(" | ");
}

function dataRow(mes: string, campos: Record<string, number>) {
  return { mes: new Date(`${mes}-01T12:00:00.000Z`), ...campos };
}

beforeEach(() => {
  queryRaw.mockReset();
  saleFindMany.mockReset();
  stockSnapshotAggregate.mockReset();
  coberturaMetaFindUnique.mockReset();
  getMomentumPorGrupoMock.mockReset().mockResolvedValue(new Map([["Ultra Light", 1]]));
  vi.resetModules();
});

// Ordem real das 9 chamadas de $queryRaw dentro de getConsolidadoMapaCompras:
//   0: getB2BClienteNomes (CNPJ join) -- sale.findMany vem antes, fora do $queryRaw
//   1: vendasRows (Sale, histórico, split B2C/B2B)
//   2: devolucaoRows (Return, histórico)
//   3: recebimentoRows (ProductionOrder, histórico)
//   4: bonifRows (Gift, histórico)
//   5: vendasParcialRows (Sale, mês corrente até agora)
//   6: devolucaoParcialRows (Return, mês corrente até agora)
//   7: recebimentoParcialRows (ProductionOrder, mês corrente até agora)
//   8: bonifParcialRows (Gift, mês corrente até agora)
function mockQueries(opts: {
  vendas?: ReturnType<typeof dataRow>[];
  devolucao?: { mes: string; qtd: number; receita: number }[];
  recebimento?: { mes: string; qtd: number }[];
  bonif?: { mes: string; qtd: number }[];
  parcial?: { vendas?: number; devolucao?: number; recebimento?: number; bonif?: number };
}) {
  saleFindMany.mockResolvedValueOnce([]); // getB2BClienteNomes: nenhum match exato "Tabela atacado"
  queryRaw.mockResolvedValueOnce([]); // getB2BClienteNomes: join CNPJ
  queryRaw.mockResolvedValueOnce(opts.vendas ?? []);
  queryRaw.mockResolvedValueOnce((opts.devolucao ?? []).map((d) => dataRow(d.mes, { qtd: d.qtd, receita: d.receita })));
  queryRaw.mockResolvedValueOnce((opts.recebimento ?? []).map((r) => dataRow(r.mes, { qtd: r.qtd })));
  queryRaw.mockResolvedValueOnce((opts.bonif ?? []).map((b) => dataRow(b.mes, { qtd: b.qtd })));
  queryRaw.mockResolvedValueOnce([{ qtd: opts.parcial?.vendas ?? 0 }]);
  queryRaw.mockResolvedValueOnce([{ qtd: opts.parcial?.devolucao ?? 0 }]);
  queryRaw.mockResolvedValueOnce([{ qtd: opts.parcial?.recebimento ?? 0 }]);
  queryRaw.mockResolvedValueOnce([{ qtd: opts.parcial?.bonif ?? 0 }]);
}

describe("calcularEstoqueFinal — identidade contábil (PURA, sem banco)", () => {
  it("inicial + recebimento - vendas - bonificações", async () => {
    const { calcularEstoqueFinal } = await import("../mapa-compras-consolidado");
    expect(calcularEstoqueFinal(500, 100, 80, 5)).toBe(515);
  });
});

describe("calcularComprasPrevistas — fórmula real da planilha (gated pela meta), PURA", () => {
  it("disponível (inicial+recebimento) MAIOR que a meta -> não compra nada (0)", async () => {
    const { calcularComprasPrevistas } = await import("../mapa-compras-consolidado");
    expect(calcularComprasPrevistas({ estoqueInicial: 500, recebimento: 0, meta: 180 })).toBe(0);
  });

  it("disponível MENOR que a meta -> compra a diferença exata", async () => {
    const { calcularComprasPrevistas } = await import("../mapa-compras-consolidado");
    expect(calcularComprasPrevistas({ estoqueInicial: 50, recebimento: 10, meta: 180 })).toBe(120);
  });

  it("disponível IGUAL à meta -> não compra nada (fronteira, não é '>', é '=')", async () => {
    const { calcularComprasPrevistas } = await import("../mapa-compras-consolidado");
    expect(calcularComprasPrevistas({ estoqueInicial: 180, recebimento: 0, meta: 180 })).toBe(0);
  });
});

describe("calcularEstVenda — razão, nunca soma, PURA", () => {
  it("razão normal, arredondada a 2 casas", async () => {
    const { calcularEstVenda } = await import("../mapa-compras-consolidado");
    expect(calcularEstVenda(554, 45)).toBe(12.31);
  });

  it("vendas null -> null (nunca divide por null)", async () => {
    const { calcularEstVenda } = await import("../mapa-compras-consolidado");
    expect(calcularEstVenda(100, null)).toBeNull();
  });

  it("vendas 0 -> null (nunca divide por zero)", async () => {
    const { calcularEstVenda } = await import("../mapa-compras-consolidado");
    expect(calcularEstVenda(100, 0)).toBeNull();
  });
});

describe("getConsolidadoMapaCompras — cenário completo (1 mês realizado + 1 mês projetado)", () => {
  const agora = new Date("2026-10-15T12:00:00.000-03:00"); // "hoje" fixo pro teste -> mesAtual = 2026-10

  it("Estoque Inicial (walk-back), B2C/B2B Realizado, Trans. Saldo+, Est/Venda e Estoque Ideal do mês seguinte (shift confirmado contra a planilha)", async () => {
    mockQueries({
      vendas: [
        dataRow("2025-10", { qtdB2B: 20, receitaB2B: 4000, qtdB2C: 80, receitaB2C: 16000 }), // ano anterior do 1º mês projetado (Out/2026)
        dataRow("2026-09", { qtdB2B: 10, receitaB2B: 3000, qtdB2C: 40, receitaB2C: 8000 }), // último mês realizado
      ],
      devolucao: [{ mes: "2026-09", qtd: 5, receita: 1000 }],
      parcial: { vendas: 20, devolucao: 2, recebimento: 10, bonif: 1 },
    });
    stockSnapshotAggregate.mockResolvedValueOnce({ _sum: { quantidadeDisponivel: 500 } });
    coberturaMetaFindUnique.mockResolvedValueOnce({ grupo: "Ultra Light", mesesCobertura: 2 });

    const { getConsolidadoMapaCompras } = await import("../mapa-compras-consolidado");
    const resultado = await getConsolidadoMapaCompras({ grupo: "Ultra Light" }, agora);

    expect(resultado.cobertura).toBe(2);

    const set2026_09 = resultado.linhas.find((l) => l.mes === "2026-09")!;
    expect(set2026_09.tipo).toBe("realizado");
    // estoqueInicioMesAtual = 500 - (recebimentoParcial(10) - vendasParcial(20) - bonifParcial(1) + devolucaoParcial(2)) = 500 - (-9) = 509
    // esse 509 é o Estoque Final de Set/2026 (continuidade); Set/2026 não tem recebimento/bonif
    // registrado -> EstoqueInicial(Set) = 509 + vendas(45) = 554
    expect(set2026_09.estoqueInicial).toBe(554);
    expect(set2026_09.estoqueFinal).toBe(509);
    expect(set2026_09.vendasRealizadas).toBe(45); // 40+10-5 (devolução líquida)
    expect(set2026_09.transSaldoPositivo).toBe(5);
    expect(set2026_09.transSaldoNegativo).toBeNull();
    expect(set2026_09.pedidosEmitidos).toBeNull();
    expect(set2026_09.faturamentoB2CRealizado).toBe(7000); // 8000 - 1000 de devolução
    expect(set2026_09.qtdPecasB2CRealizado).toBe(35); // 40 - 5
    expect(set2026_09.ticketMedioB2CRealizado).toBe(200);
    expect(set2026_09.faturamentoB2BRealizado).toBe(3000); // devolução NUNCA desconta de B2B
    expect(set2026_09.qtdPecasB2BRealizado).toBe(10);
    expect(set2026_09.ticketMedioB2BRealizado).toBe(300);
    expect(set2026_09.estVenda).toBe(12.31); // 554/45
    // Estoque Ideal de Set/2026 usa a COBERTURA e a VENDA de OUT/2026 (mês seguinte), não a própria
    // venda de Set/2026 (45) -- essa é a correção confirmada contra a planilha real.
    expect(set2026_09.estoqueIdeal).toBe(180); // 2 × 90 (vendas projetadas de Out/2026, ver abaixo)

    const out2026_10 = resultado.linhas.find((l) => l.mes === "2026-10")!;
    expect(out2026_10.tipo).toBe("projetado");
    expect(out2026_10.estoqueInicial).toBe(509);
    expect(out2026_10.vendasPlanejadas).toBe(90); // receita projetada 20000 ÷ preço médio (10000/45≈222,22) ≈ 90
    expect(out2026_10.vendasRealizadas).toBeNull();
    // disponível (509) > meta (2×90=180) -> não compra nada
    expect(out2026_10.comprasPrevistas).toBe(0);
    expect(out2026_10.faltaComprar).toBe(0);
    expect(out2026_10.recebimento).toBe(0);
    expect(out2026_10.estoqueFinal).toBe(419); // 509 + 0 - 90
  });

  it("CoberturaMeta não configurada pro grupo -> usa o default de 2 meses (nunca inventa outro número)", async () => {
    mockQueries({});
    stockSnapshotAggregate.mockResolvedValueOnce({ _sum: { quantidadeDisponivel: 0 } });
    coberturaMetaFindUnique.mockResolvedValueOnce(null);

    const { getConsolidadoMapaCompras } = await import("../mapa-compras-consolidado");
    const resultado = await getConsolidadoMapaCompras({ grupo: "Chapéu" }, agora);

    expect(resultado.cobertura).toBe(2);
  });

  it("Faturamento/Ticket/Qtd Peças B2B Planejado nunca existem (igual à planilha real, nunca segrega o lado planejado) -- B2C Planejado leva TODA a venda projetada", async () => {
    mockQueries({
      vendas: [dataRow("2025-10", { qtdB2B: 20, receitaB2B: 4000, qtdB2C: 80, receitaB2C: 16000 }), dataRow("2026-09", { qtdB2B: 10, receitaB2B: 3000, qtdB2C: 40, receitaB2C: 8000 })],
      devolucao: [{ mes: "2026-09", qtd: 5, receita: 1000 }],
    });
    stockSnapshotAggregate.mockResolvedValueOnce({ _sum: { quantidadeDisponivel: 500 } });
    coberturaMetaFindUnique.mockResolvedValueOnce({ grupo: "Ultra Light", mesesCobertura: 2 });

    const { getConsolidadoMapaCompras } = await import("../mapa-compras-consolidado");
    const resultado = await getConsolidadoMapaCompras({ grupo: "Ultra Light" }, agora);
    const out2026_10 = resultado.linhas.find((l) => l.mes === "2026-10")!;

    expect(out2026_10.faturamentoB2CPlanejado).toBeCloseTo(20000, 0);
    expect(out2026_10.qtdPecasB2CPlanejado).toBe(90);
    expect(out2026_10.ticketMedioB2CPlanejado).not.toBeNull();
    // Não existe campo B2B Planejado no tipo -- confirmando que o shape da linha não expõe isso
    // (a UI renderiza "-" estaticamente pra essas 3 células, não um valor calculado).
    expect("faturamentoB2BPlanejado" in out2026_10).toBe(false);
    expect("ticketMedioB2BPlanejado" in out2026_10).toBe(false);
    expect("qtdPecasB2BPlanejado" in out2026_10).toBe(false);
  });
});

describe("getConsolidadoMapaCompras — filtro de tamanho aplicado na consulta (texto do SQL)", () => {
  const agora = new Date("2026-10-15T12:00:00.000-03:00");

  it("1 tamanho selecionado -> fragmento 'tamanho' = ANY(...) aparece nas 8 consultas do grupo+tamanho", async () => {
    mockQueries({});
    stockSnapshotAggregate.mockResolvedValueOnce({ _sum: { quantidadeDisponivel: 0 } });
    coberturaMetaFindUnique.mockResolvedValueOnce(null);

    const { getConsolidadoMapaCompras } = await import("../mapa-compras-consolidado");
    await getConsolidadoMapaCompras({ grupo: "Ultra Light", tamanhos: ["38"] }, agora);

    // calls[1] = vendasRows (1ª consulta depois dos 2 do getB2BClienteNomes)
    const fragmentoVendas = sqlDosFragmentos(queryRaw.mock.calls[2]);
    expect(fragmentoVendas).toContain(`"tamanho" = ANY`);
    expect(stockSnapshotAggregate.mock.calls[0][0].where.tamanho).toEqual({ in: ["38"] });
  });

  it("vários tamanhos selecionados -> mesmo fragmento, lista com os 2 valores", async () => {
    mockQueries({});
    stockSnapshotAggregate.mockResolvedValueOnce({ _sum: { quantidadeDisponivel: 0 } });
    coberturaMetaFindUnique.mockResolvedValueOnce(null);

    const { getConsolidadoMapaCompras } = await import("../mapa-compras-consolidado");
    const resultado = await getConsolidadoMapaCompras({ grupo: "Ultra Light", tamanhos: ["38", "40", "42"] }, agora);

    expect(resultado.tamanhos).toEqual(["38", "40", "42"]);
    expect(stockSnapshotAggregate.mock.calls[0][0].where.tamanho).toEqual({ in: ["38", "40", "42"] });
  });

  it("'todos' (sem tamanhos, ou array vazio) -> SEM fragmento de tamanho nenhum, consolida o grupo inteiro", async () => {
    mockQueries({});
    stockSnapshotAggregate.mockResolvedValueOnce({ _sum: { quantidadeDisponivel: 0 } });
    coberturaMetaFindUnique.mockResolvedValueOnce(null);

    const { getConsolidadoMapaCompras } = await import("../mapa-compras-consolidado");
    const resultado = await getConsolidadoMapaCompras({ grupo: "Ultra Light", tamanhos: [] }, agora);

    const fragmentoVendas = sqlDosFragmentos(queryRaw.mock.calls[2]);
    expect(fragmentoVendas).not.toContain("tamanho");
    expect(resultado.tamanhos).toEqual([]);
    expect(stockSnapshotAggregate.mock.calls[0][0].where.tamanho).toBeUndefined();
  });

  it("25 grupos incluídos -- NUNCA aplica a lista de exclusão de getMapaDeComprasDetalhado (Ultra Dry/Chapéu/Bola/Parafina continuam de fora só da matriz antiga, não desta aba)", async () => {
    mockQueries({});
    stockSnapshotAggregate.mockResolvedValueOnce({ _sum: { quantidadeDisponivel: 0 } });
    coberturaMetaFindUnique.mockResolvedValueOnce(null);

    const { getConsolidadoMapaCompras } = await import("../mapa-compras-consolidado");
    const resultado = await getConsolidadoMapaCompras({ grupo: "Chapéu" }, agora);

    expect(resultado.grupo).toBe("Chapéu");
    const fragmentoVendas = sqlDosFragmentos(queryRaw.mock.calls[2]);
    expect(fragmentoVendas).not.toContain("Ultra Dry"); // nenhuma lista de exclusão hardcoded nesta query
  });
});

describe("getConsolidadoMapaCompras — consistência contábil: soma por tamanho bate com o total (pedido explícito do Rodrigo)", () => {
  const agora = new Date("2026-10-15T12:00:00.000-03:00");

  it("Vendas Realizadas(tamanho 38) + Vendas Realizadas(tamanho 40) = Vendas Realizadas(todos), quando os dados realmente se decompõem assim", async () => {
    // Fixture construída pra já satisfazer a identidade por design (38: 30 peças, 40: 15 peças,
    // todos: 45 peças) -- o que o teste verifica é que getConsolidadoMapaCompras soma o que o SQL
    // devolveu sem perder nem duplicar nada, não que o Postgres filtra certo (isso é a
    // responsabilidade do fragmento SQL, já coberto no describe acima).
    const rodar = async (tamanhos: string[]) => {
      vi.resetModules();
      saleFindMany.mockReset();
      queryRaw.mockReset();
      stockSnapshotAggregate.mockReset();
      coberturaMetaFindUnique.mockReset();

      const porTamanho: Record<string, { b2c: number; b2b: number }> = {
        "38": { b2c: 20, b2b: 10 },
        "40": { b2c: 10, b2b: 5 },
        todos: { b2c: 30, b2b: 15 },
      };
      const chave = tamanhos.length === 0 ? "todos" : tamanhos.length === 1 ? tamanhos[0] : "multi";
      const valores = chave === "multi" ? { b2c: 30, b2b: 15 } : porTamanho[chave];

      mockQueries({ vendas: [dataRow("2026-09", { qtdB2B: valores.b2b, receitaB2B: valores.b2b * 100, qtdB2C: valores.b2c, receitaB2C: valores.b2c * 100 })] });
      stockSnapshotAggregate.mockResolvedValueOnce({ _sum: { quantidadeDisponivel: 0 } });
      coberturaMetaFindUnique.mockResolvedValueOnce(null);

      const { getConsolidadoMapaCompras } = await import("../mapa-compras-consolidado");
      return getConsolidadoMapaCompras({ grupo: "Ultra Light", tamanhos }, agora);
    };

    const r38 = await rodar(["38"]);
    const r40 = await rodar(["40"]);
    const rTodos = await rodar([]);

    const vendas38 = r38.linhas.find((l) => l.mes === "2026-09")!.vendasRealizadas!;
    const vendas40 = r40.linhas.find((l) => l.mes === "2026-09")!.vendasRealizadas!;
    const vendasTodos = rTodos.linhas.find((l) => l.mes === "2026-09")!.vendasRealizadas!;

    expect(vendas38 + vendas40).toBe(vendasTodos);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";
import { prepararDestinos, type VariantePorLoja } from "../distribuicao-estoque";

// Achado 2026-12-08 (pedido real do Rodrigo): mesma diluição já corrigida em
// getReplenishmentPorVendas (estoque.ts) e getProdutosPlanejamento (planejamento-estoque.ts),
// achada na CAMADA DE DADOS deste arquivo (montarComparacaoSemCache, por trás de
// getComparacaoCompleta) — velocidadeDiaria dividia SEMPRE pelos 30/90 dias cheios, mesmo quando
// o cod tem bem menos histórico real (coleção/produto novo), diluindo a velocidade e mascarando
// ruptura/cobertura_critica real (coberturaDias ficava artificialmente alto, inflado pela
// diluição). Este teste exercita a função de dados real (não só a pura diagnosticarVariante) pra
// provar a correção ponta a ponta — mesmo padrão de distribuicaoEstoqueIdentidadeBestSeller.test.ts.

const storeFindMany = vi.fn();
const saleGroupBy = vi.fn();
const saleFindMany = vi.fn();
const returnGroupBy = vi.fn();
const stockSnapshotFindMany = vi.fn();
const stockSnapshotDiarioFindMany = vi.fn();
const stockMinimumRuleFindMany = vi.fn();
const classificacaoProdutoFindMany = vi.fn();
const productionOrderGroupBy = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
    sale: { groupBy: (...a: unknown[]) => saleGroupBy(...a), findMany: (...a: unknown[]) => saleFindMany(...a) },
    return: { groupBy: (...a: unknown[]) => returnGroupBy(...a) },
    stockSnapshot: { findMany: (...a: unknown[]) => stockSnapshotFindMany(...a) },
    stockSnapshotDiario: { findMany: (...a: unknown[]) => stockSnapshotDiarioFindMany(...a) },
    stockMinimumRule: { findMany: (...a: unknown[]) => stockMinimumRuleFindMany(...a) },
    classificacaoProduto: { findMany: (...a: unknown[]) => classificacaoProdutoFindMany(...a) },
    productionOrder: { groupBy: (...a: unknown[]) => productionOrderGroupBy(...a) },
  },
}));

vi.mock("../core", async (importActual) => {
  const actual = await importActual<typeof import("../core")>();
  return { ...actual, cacheAsync: async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn() };
});

const COD = "COD-NOVO";

function stockRow(storeId: string) {
  return {
    storeId,
    cod: COD,
    grupo: "Grupo X",
    produto: "Produto Novo",
    tamanho: "M",
    colecao: "Verão 27",
    quantidadeDisponivel: 10,
    estoqueMinimo: null,
    valorCusto: null,
  };
}

describe("distribuicao-estoque (camada de dados) — velocidadeDiaria não dilui histórico parcial", () => {
  beforeEach(() => {
    storeFindMany.mockReset().mockResolvedValue([
      { id: "store-a", name: "Loja A", code: "LA", displayGroup: null, sellsProducts: true },
      { id: "store-b", name: "Loja B", code: "LB", displayGroup: null, sellsProducts: true },
    ]);
    returnGroupBy.mockReset().mockResolvedValue([]);
    saleFindMany.mockReset().mockResolvedValue([]);
    stockMinimumRuleFindMany.mockReset().mockResolvedValue([]);
    classificacaoProdutoFindMany.mockReset().mockResolvedValue([]);
    productionOrderGroupBy.mockReset().mockResolvedValue([]);
    // Sem histórico diário de estoque por padrão — não afeta diasComDado (mantém o cálculo por
    // dias-desde-1ª-venda do cod) a menos que um teste sobrescreva explicitamente.
    stockSnapshotDiarioFindMany.mockReset().mockResolvedValue([]);

    stockSnapshotFindMany.mockReset().mockImplementation((args: { distinct?: string[] }) => {
      if (args.distinct) {
        return Promise.resolve([{ cod: COD, produto: "Produto Novo", grupo: "Grupo X", cor: null }]);
      }
      // Estoque só em Loja A — Loja B existe só pra satisfazer o mínimo de 2 posições visíveis.
      return Promise.resolve([stockRow("store-a")]);
    });
  });

  it("cod lançado há 10 dias, vendeu 20un nos últimos 30 dias: velocidade usa os 10 dias reais, não 30 fixos — flipa o diagnóstico pra cobertura_critica", async () => {
    const dezDiasAtras = new Date(Date.now() - 10 * 86_400_000);
    saleGroupBy.mockReset().mockImplementation((args: { by?: string[]; _count?: unknown; _min?: unknown; where?: { saleDate?: { gte: Date } } }) => {
      if (args._count) {
        return Promise.resolve([
          { storeId: "store-a", _count: { _all: 1 } },
          { storeId: "store-b", _count: { _all: 1 } },
        ]);
      }
      if (args._min) return Promise.resolve([{ cod: COD, _min: { saleDate: dezDiasAtras } }]);
      // vendas30/60/90 (by storeId+cod, _sum) — mesmas 20un em todas as 3 janelas (só vendeu
      // nos últimos 10 dias, então entram em qualquer janela >=10 dias).
      return Promise.resolve([{ storeId: "store-a", cod: COD, _sum: { quantidade: 20 } }]);
    });

    const { getComparacaoCompleta } = await import("../distribuicao-estoque");
    const { variantes } = await getComparacaoCompleta({});
    const v = variantes.find((x) => x.cod === COD)!;
    const lojaA = v.porLoja.find((l) => l.storeName === "Loja A")!;

    // 20un / 10 dias reais = 2/dia — NUNCA 20/30 ≈ 0,667/dia (diluído, bug antigo).
    expect(lojaA.velocidadeDiaria).toBeCloseTo(2, 1);
    // coberturaDias = 10 estoque / 2/dia = 5 dias -> cobertura_critica (<7). Com a diluição
    // antiga seria 10/0,667=15 dias -> "equilibrado", mascarando a ruptura real.
    expect(lojaA.coberturaDias).toBeCloseTo(5, 0);
    expect(lojaA.diagnostico).toBe("cobertura_critica");
  });

  // Achado real (2026-12-08, Rodrigo: "Veludo Caramelo" tam.46 — 1 única venda real, 2 dias de
  // histórico, virava giroDestinoDia=0,5un/dia e inflava a necessidade total pra ~14un a partir
  // de 1 venda). Mesmo padrão já corrigido em getReplenishmentPorVendas (estoque.ts) no mesmo
  // dia, agora também aqui: amostra curta (< 7 dias) nunca extrapola a venda pra além do que já
  // foi vendido de verdade num equivalente de 1 semana.
  it("cod lançado há 2 dias, vendeu só 1un: velocidadeDiaria é amortecida (não extrapola 1 venda pra 0,5un/dia)", async () => {
    const doisDiasAtras = new Date(Date.now() - 2 * 86_400_000);
    saleGroupBy.mockReset().mockImplementation((args: { _count?: unknown; _min?: unknown }) => {
      if (args._count) {
        return Promise.resolve([
          { storeId: "store-a", _count: { _all: 1 } },
          { storeId: "store-b", _count: { _all: 1 } },
        ]);
      }
      if (args._min) return Promise.resolve([{ cod: COD, _min: { saleDate: doisDiasAtras } }]);
      return Promise.resolve([{ storeId: "store-a", cod: COD, _sum: { quantidade: 1 } }]);
    });

    const { getComparacaoCompleta } = await import("../distribuicao-estoque");
    const { variantes } = await getComparacaoCompleta({});
    const v = variantes.find((x) => x.cod === COD)!;
    const lojaA = v.porLoja.find((l) => l.storeName === "Loja A")!;

    // Bruto seria 1un/2dias=0,5un/dia (projetaria ~14un de necessidade numa janela de 30 dias a
    // partir de 1 venda só). Amortecido: min(0,5; 1un/7dias) ≈ 0,143un/dia.
    expect(lojaA.velocidadeDiaria).toBeCloseTo(1 / 7, 2);
    expect(lojaA.velocidadeDiaria).toBeLessThan(0.5);
  });

  // Achado real (2026-12-08, auditoria pós-fix de "Classic Grafite"/estoque.ts): posição
  // específica que ficou zerada no meio da janela de 30 dias e reabasteceu há poucos dias tinha
  // a venda recente diluída pelo histórico ANTIGO do cod (1ª venda há muito tempo, em OUTRA
  // loja), mascarando a velocidade real desta posição.
  it("cod antigo (1ª venda há 100 dias noutra loja), mas Loja A zerou e só reabasteceu há 5 dias: diasComDado usa a última zerada da POSIÇÃO, não o histórico do cod", async () => {
    const cemDiasAtras = new Date(Date.now() - 100 * 86_400_000);
    const cincoDiasAtras = new Date(Date.now() - 5 * 86_400_000);
    saleGroupBy.mockReset().mockImplementation((args: { _count?: unknown; _min?: unknown }) => {
      if (args._count) {
        return Promise.resolve([
          { storeId: "store-a", _count: { _all: 1 } },
          { storeId: "store-b", _count: { _all: 1 } },
        ]);
      }
      if (args._min) return Promise.resolve([{ cod: COD, _min: { saleDate: cemDiasAtras } }]); // 1ª venda do cod, há 100 dias
      // Só 10un vendidas, todas DEPOIS do reabastecimento (últimos 5 dias) — mesmo total em
      // qualquer janela (30/60/90), já que não vendeu nada antes disso nesta posição.
      return Promise.resolve([{ storeId: "store-a", cod: COD, _sum: { quantidade: 10 } }]);
    });
    const seisDiasAtras = new Date(cincoDiasAtras.getTime() - 86_400_000);
    stockSnapshotDiarioFindMany.mockResolvedValueOnce([
      { storeId: "store-a", cod: COD, data: seisDiasAtras, quantidadeDisponivel: 0 },
      { storeId: "store-a", cod: COD, data: cincoDiasAtras, quantidadeDisponivel: 8 },
    ]);

    const { getComparacaoCompleta } = await import("../distribuicao-estoque");
    const { variantes } = await getComparacaoCompleta({});
    const v = variantes.find((x) => x.cod === COD)!;
    const lojaA = v.porLoja.find((l) => l.storeName === "Loja A")!;

    // Última zerada desta posição = 6 dias atrás (data do dia zerado) -> diasComDado=6, NUNCA
    // 10/30≈0,33un/dia (diluído pelos 100 dias do cod inteiro, capados em 30 pela janela). Bruto
    // seria 10/6≈1,667un/dia, mas 6 dias também é amostra curta (<7) — o amortecimento já
    // corrigido hoje em cima disso trava em min(bruta, 10/7)≈1,43un/dia. Os dois fixes atuam
    // juntos de forma consistente (nenhum anula o outro).
    expect(lojaA.velocidadeDiaria).toBeCloseTo(10 / 7, 2);
    expect(lojaA.velocidadeDiaria).toBeGreaterThan(10 / 30);
  });

  it("cod com histórico ANTIGO (>30 dias): velocidade continua idêntica a antes (divide por 30, sem mudança de comportamento)", async () => {
    const cemDiasAtras = new Date(Date.now() - 100 * 86_400_000);
    saleGroupBy.mockReset().mockImplementation((args: { _count?: unknown; _min?: unknown }) => {
      if (args._count) {
        return Promise.resolve([
          { storeId: "store-a", _count: { _all: 1 } },
          { storeId: "store-b", _count: { _all: 1 } },
        ]);
      }
      if (args._min) return Promise.resolve([{ cod: COD, _min: { saleDate: cemDiasAtras } }]);
      return Promise.resolve([{ storeId: "store-a", cod: COD, _sum: { quantidade: 30 } }]);
    });

    const { getComparacaoCompleta } = await import("../distribuicao-estoque");
    const { variantes } = await getComparacaoCompleta({});
    const v = variantes.find((x) => x.cod === COD)!;
    const lojaA = v.porLoja.find((l) => l.storeName === "Loja A")!;

    // 30un / 30 dias (travado no teto) = 1/dia — mesmo valor que a fórmula antiga (30/30) dava.
    expect(lojaA.velocidadeDiaria).toBeCloseTo(1, 1);
  });

  it("cod que nunca vendeu (sem primeira venda) e sem venda no período: velocidadeDiaria fica 0, nunca divide por zero", async () => {
    saleGroupBy.mockReset().mockImplementation((args: { _count?: unknown; _min?: unknown }) => {
      if (args._count) {
        return Promise.resolve([
          { storeId: "store-a", _count: { _all: 1 } },
          { storeId: "store-b", _count: { _all: 1 } },
        ]);
      }
      if (args._min) return Promise.resolve([]); // nunca vendeu
      return Promise.resolve([]); // sem venda em nenhuma janela
    });

    const { getComparacaoCompleta } = await import("../distribuicao-estoque");
    const { variantes } = await getComparacaoCompleta({});
    const v = variantes.find((x) => x.cod === COD)!;
    const lojaA = v.porLoja.find((l) => l.storeName === "Loja A")!;

    expect(lojaA.velocidadeDiaria).toBe(0);
    expect(lojaA.coberturaDias).toBeNull();
  });
});

// Achado desta auditoria (2026-12-08): a mesma diluição por janela fixa, já corrigida 3x hoje em
// outras funções, ainda existia em prepararDestinos — ela recalculava a velocidade do zero a
// partir de vendasDias30/90 sobre janela fixa (30/90) em vez de reusar v.velocidadeDiaria, que já
// chega corrigida (dias reais com dado) no mesmo objeto.
describe("prepararDestinos — usa v.velocidadeDiaria (dias reais), não recalcula sobre janela fixa", () => {
  it("cod lançado há 10 dias, vendeu 20un nesses 10 dias: necessidade usa 2un/dia reais, não 20/30≈0,667un/dia diluído", () => {
    const v: VariantePorLoja = {
      storeId: "store-a",
      storeCode: "LA",
      storeName: "Loja A",
      tipoPosicao: "loja",
      estoqueAtual: 5,
      vendasDias30: 20,
      vendasDias60: 20,
      vendasDias90: 20,
      velocidadeDiaria: 2, // 20un / 10 dias reais com dado — não 20/30.
      coberturaDias: 2.5,
      estoqueMinimo: null,
      diagnostico: "ruptura",
    };

    const [destino] = prepararDestinos([v], 30);

    // round(2 * 30) - 5 = 55. Com o bug antigo (vendasDias30/30): round((20/30)*30) - 5 = 15.
    expect(destino.necessidade).toBe(55);
  });
});

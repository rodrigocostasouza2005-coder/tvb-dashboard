import { describe, it, expect, vi, beforeEach } from "vitest";

// Regressão pra um bug sistêmico achado por auditoria em 2026-12-08: várias funções em
// src/lib/metrics/*.ts montavam `where: { ...saleWhere(filters), ..., AND: [algumaCondicaoDeCanal] }`
// — a chave "AND" literal escrita DEPOIS no objeto SOBRESCREVIA (não fundia) o AND de
// marca/tabela que vem do spread de saleWhere() (regra do JS: última chave escrita vence).
// Resultado: toda vez que a função também aplicava canal (b2b/b2c) ou um AND fixo (ex: b2bWhere),
// a restrição de marca/tabela do vendedor desaparecia do filtro mandado pro Prisma — vazamento de
// dado entre marcas/tabelas de preço pra vendedor restrito.
//
// Cada teste abaixo chama a função real (mockando só o Prisma) com filters.marcas definido E a
// condição de canal/AND adicional também ativa (o cenário que disparava o bug), e verifica que o
// `where` de pelo menos UMA consulta real feita ao Prisma contém SIMULTANEAMENTE: (1) a condição
// OR de marca vinda de saleWhere() e (2) outra condição no mesmo array AND (prova de que foi
// FUNDIDO, não sobrescrito). Antes do fix, (1) nunca aparecia junto de (2) nessas funções.

const MARCA = "MARCA_TESTE";
const marcaCondition = { OR: [{ marca: { in: [MARCA] } }, { marca: null }] };

let capturedWheres: unknown[] = [];

function capture<T>(result: T) {
  return vi.fn(async (args: { where?: unknown }) => {
    capturedWheres.push(args?.where);
    return result;
  });
}

const saleFindMany = vi.fn(async (args: { where?: { tabelaPreco?: string } }) => {
  // getB2BClienteNomes consulta com esse shape fixo — não é a query da função sob teste.
  if (args?.where?.tabelaPreco === "Tabela atacado") return [];
  capturedWheres.push(args?.where);
  return [];
});
const saleGroupBy = vi.fn(async (args: { where?: unknown }) => {
  capturedWheres.push(args?.where);
  return [];
});
const saleAggregate = vi.fn(async (args: { where?: unknown }) => {
  capturedWheres.push(args?.where);
  return { _sum: { quantidade: 0, valorTotalLiquido: 0, valorTotal: 0 }, _count: { id: 0 } };
});
const storeFindMany = vi.fn(async (args: { where?: { code?: { in?: string[] } | string } }) => {
  const codeFilter = args?.where?.code;
  const codes = typeof codeFilter === "string" ? [codeFilter] : codeFilter?.in ?? [];
  const all = [{ id: "store-cd", code: "CD" }, { id: "store-atacado", code: "ATACADO" }];
  return codes.length ? all.filter((s) => codes.includes(s.code)) : all;
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    sale: {
      findMany: saleFindMany,
      groupBy: saleGroupBy,
      aggregate: saleAggregate,
    },
    return: {
      findMany: vi.fn(async () => []),
      groupBy: vi.fn(async () => []),
      aggregate: vi.fn(async () => ({ _sum: { quantidade: 0, valorTotal: 0 } })),
    },
    store: { findMany: storeFindMany },
    clienteCadastro: { findMany: vi.fn(async () => []) },
    stockSnapshot: { findMany: vi.fn(async () => []) },
    vendaHistoricaExterna: { findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
    // $queryRaw é usado com shapes diferentes por função diferente (lookup de variante de nome
    // de cliente vs. agregação mensal via SQL bruto) — inspeciona o texto da query pra devolver
    // o shape certo em cada caso, em vez de um mock fixo que quebra quem espera outro formato.
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const sql = Array.isArray(strings) ? strings.join(" ") : String(strings);
      if (sql.includes("AS nome")) return [{ nome: "CLIENTE TESTE ATACADO" }];
      return [];
    }),
  },
}));

const FROM = new Date("2026-10-01T00:00:00Z");
const TO = new Date("2026-10-31T23:59:59Z");
const baseFilters = {
  from: FROM,
  to: TO,
  storeIds: undefined,
  marcas: [MARCA],
  tabelasPreco: undefined,
  grupoIn: undefined,
  tamanhoIn: undefined,
  colecaoIn: undefined,
};

// Verdadeiro só se ALGUMA das queries capturadas tem a condição de marca convivendo com outra
// condição no mesmo array AND (prova de fusão, não sobrescrita).
function algumaQueryFundiuMarcaComOutraCondicao(): boolean {
  return capturedWheres.some((w) => {
    const and = (w as { AND?: unknown[] })?.AND;
    if (!Array.isArray(and)) return false;
    const temMarca = and.some((c) => JSON.stringify(c) === JSON.stringify(marcaCondition));
    return temMarca && and.length >= 2;
  });
}

beforeEach(() => {
  capturedWheres = [];
  vi.clearAllMocks();
  saleFindMany.mockImplementation(async (args: { where?: { tabelaPreco?: string } }) => {
    if (args?.where?.tabelaPreco === "Tabela atacado") return [];
    capturedWheres.push(args?.where);
    return [];
  });
  saleGroupBy.mockImplementation(async (args: { where?: unknown }) => {
    capturedWheres.push(args?.where);
    return [];
  });
  saleAggregate.mockImplementation(async (args: { where?: unknown }) => {
    capturedWheres.push(args?.where);
    return { _sum: { quantidade: 0, valorTotalLiquido: 0, valorTotal: 0 }, _count: { id: 0 } };
  });
});

describe("clientes.ts — AND de marca/tabela não pode ser sobrescrito pelo AND de canal", () => {
  it("getTopClientes: marca + canal b2b juntos", async () => {
    const { getTopClientes } = await import("../clientes");
    await getTopClientes(baseFilters, null, 30, "b2b");
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getClientesCrmOverview: marca + canal b2b juntos", async () => {
    const { getClientesCrmOverview } = await import("../clientes");
    await getClientesCrmOverview(baseFilters, "b2b");
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getClienteSegmentacao: marca + canal b2b juntos", async () => {
    const { getClienteSegmentacao } = await import("../clientes");
    await getClienteSegmentacao(baseFilters, "b2b", new Date("2026-12-01T12:00:00Z"), null);
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getClientesPrecoBehavior: marca + canal b2b juntos", async () => {
    const { getClientesPrecoBehavior } = await import("../clientes");
    await getClientesPrecoBehavior(baseFilters, "b2b");
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getClientesPorDimensao: marca + canal b2b juntos", async () => {
    const { getClientesPorDimensao } = await import("../clientes");
    await getClientesPorDimensao(baseFilters, "produto", ["Camisa"], "b2b");
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getCrossSellPorDimensao: marca + canal b2b juntos", async () => {
    const { getCrossSellPorDimensao } = await import("../clientes");
    await getCrossSellPorDimensao(baseFilters, "produto", ["Camisa"], "b2b");
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getAniversariantesDoMes: marca + canal b2b juntos", async () => {
    const { getAniversariantesDoMes } = await import("../clientes");
    await getAniversariantesDoMes(baseFilters, null, 5, "b2b");
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getClienteRetencaoPorMes: marca + AND[b2bWhere] fixo juntos", async () => {
    const { getClienteRetencaoPorMes } = await import("../clientes");
    await getClienteRetencaoPorMes(baseFilters);
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });
});

describe("atacado.ts — AND de marca/tabela não pode ser sobrescrito pelo AND de canal/b2bWhere", () => {
  it("getAtacadoVendas: marca + AND[b2bWhere] fixo juntos", async () => {
    const { getAtacadoVendas } = await import("../atacado");
    await getAtacadoVendas(baseFilters);
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getAtacadoCidades: marca + AND[canalWhere('b2b')] juntos", async () => {
    const { getAtacadoCidades } = await import("../atacado");
    await getAtacadoCidades(baseFilters);
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getAtacadoClientes: marca + AND[b2bWhere] fixo juntos (nas 2 queries internas)", async () => {
    const { getAtacadoClientes } = await import("../atacado");
    await getAtacadoClientes(baseFilters);
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });

  it("getAtacadoClienteEvolucao: marca + AND[b2bWhere] fixo juntos", async () => {
    const { getAtacadoClienteEvolucao } = await import("../atacado");
    await getAtacadoClienteEvolucao("Cliente Teste Atacado", { marcas: [MARCA], tabelasPreco: undefined, grupoIn: undefined });
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });
});

describe("custo.ts — AND de marca/tabela não pode ser sobrescrito pelo AND[b2bWhere]", () => {
  it("getCmvPorCliente: marca + AND[b2bWhere] fixo juntos", async () => {
    const { getCmvPorCliente } = await import("../custo");
    await getCmvPorCliente(baseFilters);
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });
});

describe("contato-vendedor.ts — AND de marca/tabela não pode ser sobrescrito pelo AND[canalWhere('b2c')]", () => {
  it("getFollowUpPosCompra: marca + canal b2c (sempre ligado) juntos", async () => {
    const { getFollowUpPosCompra } = await import("../contato-vendedor");
    await getFollowUpPosCompra(baseFilters, null);
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });
});

describe("vendas.ts — AND de marca/tabela não pode ser sobrescrito pelo AND de canal", () => {
  it("getDistribuicaoPedidos: marca + canal b2b juntos", async () => {
    const { getDistribuicaoPedidos } = await import("../vendas");
    await getDistribuicaoPedidos(baseFilters, "b2b", null);
    expect(algumaQueryFundiuMarcaComOutraCondicao()).toBe(true);
  });
});

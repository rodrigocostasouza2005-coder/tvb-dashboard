import { describe, it, expect, vi, beforeEach } from "vitest";

// Bug corrigido 2026-12-07 (achado da auditoria "evolução completa"): a chave de
// ContatoMarcado(tipo="followup") era só dapicVendaId — mas dapicVendaId só é único JUNTO com
// storeId (@@unique([storeId, dapicVendaId, itemIndex]) em Sale). Marcar o follow-up de uma venda
// podia esconder silenciosamente outro follow-up pendente do mesmo cliente numa loja diferente,
// quando o número de dapicVendaId coincidia entre as duas. Fix: chave passa a ser
// `${storeId}::${dapicVendaId}` — mas getFollowUpPosCompra (leitura) precisa continuar
// reconhecendo o formato ANTIGO (só dapicVendaId) pra não "desmarcar" follow-up já tratado antes
// do deploy deste fix.

const saleFindMany = vi.fn();
const queryRaw = vi.fn();
const clienteCadastroFindMany = vi.fn();
const contatoMarcadoFindMany = vi.fn();
const storeFindMany = vi.fn();
const returnFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    sale: { findMany: (...a: unknown[]) => saleFindMany(...a) },
    clienteCadastro: { findMany: (...a: unknown[]) => clienteCadastroFindMany(...a) },
    contatoMarcado: { findMany: (...a: unknown[]) => contatoMarcadoFindMany(...a) },
    store: { findMany: (...a: unknown[]) => storeFindMany(...a) },
    return: { findMany: (...a: unknown[]) => returnFindMany(...a) },
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
  },
}));

const FROM = new Date("2026-10-01T00:00:00Z");
const TO = new Date("2026-10-31T23:59:59Z");
const baseFilters = {
  from: FROM,
  to: TO,
  storeIds: undefined,
  marcas: undefined,
  tabelasPreco: undefined,
  grupoIn: undefined,
  tamanhoIn: undefined,
  colecaoIn: undefined,
};

const SALE_ROW = {
  clienteNome: "Maria Silva",
  saleDate: new Date("2026-10-20T12:00:00Z"),
  produto: "Classic Azul",
  storeId: "store-leblon",
  dapicVendaId: 777,
  codigo: "COD-1",
  quantidade: 2,
  store: { name: "Leblon", code: "LEBLON", displayGroup: "Leblon" },
};

describe("getFollowUpPosCompra — chave de ContatoMarcado qualificada por loja", () => {
  beforeEach(() => {
    saleFindMany.mockReset();
    queryRaw.mockReset().mockResolvedValue([]); // getB2BClienteNomes (CNPJ join)
    clienteCadastroFindMany.mockReset().mockResolvedValue([{ nome: "Maria Silva", telefone: "11999999999", celular: null }]);
    contatoMarcadoFindMany.mockReset();
    // getSiteAtacadoStoreIds (chamada por getUnidadesDevolvidasPorPedido) e a consulta de Return —
    // sem returns por padrão, pra não mudar o comportamento dos testes que não são sobre devolução.
    storeFindMany.mockReset().mockResolvedValue([]);
    returnFindMany.mockReset().mockResolvedValue([]);
    // getB2BClienteNomes (core.ts) cacheia em variável de módulo — sem isso, o cache do 1º teste
    // vaza pro 2º (não chama sale.findMany de novo), bagunçando a fila de mockResolvedValueOnce.
    vi.resetModules();
  });

  it("follow-up marcado com a chave NOVA (storeId::dapicVendaId) some da lista pendente", async () => {
    saleFindMany
      .mockResolvedValueOnce([]) // getB2BClienteNomes
      .mockResolvedValueOnce([SALE_ROW]);
    contatoMarcadoFindMany.mockResolvedValueOnce([{ cliente: "Maria Silva", chave: "store-leblon::777" }]);

    const { getFollowUpPosCompra } = await import("../contato-vendedor");
    const result = await getFollowUpPosCompra(baseFilters);

    expect(result).toHaveLength(0);
  });

  it("follow-up marcado com a chave ANTIGA (só dapicVendaId) ainda some da lista — compatibilidade retroativa", async () => {
    saleFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([SALE_ROW]);
    contatoMarcadoFindMany.mockResolvedValueOnce([{ cliente: "Maria Silva", chave: "777" }]);

    const { getFollowUpPosCompra } = await import("../contato-vendedor");
    const result = await getFollowUpPosCompra(baseFilters);

    expect(result).toHaveLength(0);
  });

  it("mesmo dapicVendaId em lojas diferentes: marcar o follow-up de UMA loja não esconde o da outra", async () => {
    const outraLoja = { ...SALE_ROW, clienteNome: "João Pereira", storeId: "store-atacado", store: { name: "Atacado", code: "ATACADO", displayGroup: "TVB Site e Atacado" } };
    saleFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([SALE_ROW, outraLoja]);
    clienteCadastroFindMany.mockResolvedValueOnce([
      { nome: "Maria Silva", telefone: "11999999999", celular: null },
      { nome: "João Pereira", telefone: "11988888888", celular: null },
    ]);
    // Só o follow-up da Maria (store-leblon) foi marcado como tratado.
    contatoMarcadoFindMany.mockResolvedValueOnce([{ cliente: "Maria Silva", chave: "store-leblon::777" }]);

    const { getFollowUpPosCompra } = await import("../contato-vendedor");
    const result = await getFollowUpPosCompra(baseFilters);

    expect(result.map((f) => f.cliente)).toEqual(["João Pereira"]);
  });

  it("sem nenhum ContatoMarcado, o follow-up aparece normalmente na lista", async () => {
    saleFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([SALE_ROW]);
    contatoMarcadoFindMany.mockResolvedValueOnce([]);

    const { getFollowUpPosCompra } = await import("../contato-vendedor");
    const result = await getFollowUpPosCompra(baseFilters);

    expect(result).toHaveLength(1);
    expect(result[0].cliente).toBe("Maria Silva");
  });
});

// Bug achado na auditoria de 2026-12-08: getFollowUpPosCompra nunca consultava Return — um
// cliente que comprou e devolveu o pedido 100% ainda recebia a sugestão de follow-up pra um
// produto que ele não tem mais. Mesmo bug já corrigido em clientes.ts em 2026-11-26 (commit
// c49bfe84), agora reusando getUnidadesDevolvidasPorPedido (exportada de lá).
describe("getFollowUpPosCompra — exclui pedido 100% devolvido", () => {
  beforeEach(() => {
    saleFindMany.mockReset();
    queryRaw.mockReset().mockResolvedValue([]);
    clienteCadastroFindMany.mockReset().mockResolvedValue([{ nome: "Maria Silva", telefone: "11999999999", celular: null }]);
    contatoMarcadoFindMany.mockReset().mockResolvedValue([]);
    storeFindMany.mockReset().mockResolvedValue([]); // nenhuma loja CD/ATACADO nesse cenário
    returnFindMany.mockReset();
    vi.resetModules();
  });

  it("pedido 100% devolvido (unidades devolvidas == unidades vendidas) não gera follow-up", async () => {
    saleFindMany
      .mockResolvedValueOnce([]) // getB2BClienteNomes
      .mockResolvedValueOnce([SALE_ROW]); // quantidade: 2
    returnFindMany.mockResolvedValueOnce([
      { storeId: "store-leblon", dapicVendaId: 777, quantidade: 2 },
    ]);

    const { getFollowUpPosCompra } = await import("../contato-vendedor");
    const result = await getFollowUpPosCompra(baseFilters);

    expect(result).toHaveLength(0);
  });

  it("devolução PARCIAL (devolve menos que o total) continua gerando follow-up normalmente", async () => {
    saleFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([SALE_ROW]); // quantidade: 2
    returnFindMany.mockResolvedValueOnce([
      { storeId: "store-leblon", dapicVendaId: 777, quantidade: 1 }, // devolveu só 1 de 2
    ]);

    const { getFollowUpPosCompra } = await import("../contato-vendedor");
    const result = await getFollowUpPosCompra(baseFilters);

    expect(result).toHaveLength(1);
    expect(result[0].cliente).toBe("Maria Silva");
  });

  it("cliente com 2 pedidos na janela, só 1 devolvido 100%: o outro pedido continua gerando follow-up", async () => {
    const segundoPedido = {
      ...SALE_ROW,
      produto: "Classic Vermelho",
      dapicVendaId: 888,
      quantidade: 3,
      saleDate: new Date("2026-10-21T12:00:00Z"), // mais recente — vira a venda "exibida"
    };
    saleFindMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([SALE_ROW, segundoPedido]);
    // Só o pedido 777 foi 100% devolvido; o 888 não teve devolução nenhuma.
    returnFindMany.mockResolvedValueOnce([
      { storeId: "store-leblon", dapicVendaId: 777, quantidade: 2 },
    ]);

    const { getFollowUpPosCompra } = await import("../contato-vendedor");
    const result = await getFollowUpPosCompra(baseFilters);

    expect(result).toHaveLength(1);
    expect(result[0].cliente).toBe("Maria Silva");
    expect(result[0].produtos).toEqual(["Classic Vermelho"]);
    expect(result[0].dapicVendaId).toBe(888);
  });
});

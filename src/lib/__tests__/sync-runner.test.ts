import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";
import type { DapicClient } from "@/lib/connectors/dapic";

const storeFindFirst = vi.fn();
const storeFindMany = vi.fn();
const storeUpdate = vi.fn();
const storeCreate = vi.fn();
const syncLockFindMany = vi.fn();
const syncLockUpsert = vi.fn();
const syncLockUpdate = vi.fn().mockResolvedValue(undefined);
const syncLockFindUnique = vi.fn().mockResolvedValue(null);
const syncLogFindFirst = vi.fn().mockResolvedValue(null);
const syncLogCount = vi.fn().mockResolvedValue(0);
const priceCatalogCacheFindFirst = vi.fn().mockResolvedValue(null);
const parcelaDeleteMany = vi.fn();
const parcelaCreateMany = vi.fn();
const giftFindMany = vi.fn();
const saleFindMany = vi.fn();
const saleUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
const saleGroupBy = vi.fn().mockResolvedValue([]);
const returnFindMany = vi.fn().mockResolvedValue([]);
const returnUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
const returnGroupBy = vi.fn().mockResolvedValue([]);
// Carregado 1x por syncVendas/syncFaturas pra resolver Sale.clienteCadastroId (ver
// cliente-cadastro-link.ts) — vazio por padrão aqui, os testes deste arquivo não cobrem esse
// vínculo especificamente (ver src/lib/__tests__/cliente-cadastro-link.test.ts pra lógica pura).
const clienteCadastroFindMany = vi.fn().mockResolvedValue([]);
const syncLogCreate = vi.fn().mockResolvedValue({});
const executeRaw = vi.fn().mockResolvedValue(undefined);
const sendTelegramMessageMock = vi.fn().mockResolvedValue(undefined);

// Simulação real da constraint @@unique([clientLabel, dapicArmazenadorId]) de ArmazemConhecido
// (não um vi.fn() solto) — um Map em memória, resetado a cada teste, que se comporta como o
// Postgres se comportaria: 1ª criação de uma chave sucede, a 2ª lança o mesmo erro de violação
// de unicidade (P2002) que verificarArmazemNovo() trata; findMany filtra por clientLabel (usado
// por carregarArmazensConhecidos, chamado 1x por syncArmazenadores desde 2026-11-01 — antes era
// 1-2 queries por armazém dentro do loop, achado real: instabilidade pontual do Neon fazia todos
// os armazéns de um token falharem juntos). Mais realista que mockar chamada por chamada, e
// deixa os testes só precisarem "pré-semear" quem já é conhecido.
let armazensConhecidosSimulados = new Map<string, { nomeAtual: string; classificacao: string }>();
const armazemConhecidoCreate = vi.fn();
armazemConhecidoCreate.mockImplementation(async ({ data }: { data: { clientLabel: string; dapicArmazenadorId: number; nomeAtual: string; classificacao: string } }) => {
  const chave = `${data.clientLabel}::${data.dapicArmazenadorId}`;
  if (armazensConhecidosSimulados.has(chave)) {
    throw new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
  }
  armazensConhecidosSimulados.set(chave, { nomeAtual: data.nomeAtual, classificacao: data.classificacao });
  return {};
});
const armazemConhecidoFindMany = vi.fn();
armazemConhecidoFindMany.mockImplementation(async ({ where }: { where: { clientLabel: string } }) => {
  const prefixo = `${where.clientLabel}::`;
  return [...armazensConhecidosSimulados.entries()]
    .filter(([chave]) => chave.startsWith(prefixo))
    .map(([chave, v]) => ({ dapicArmazenadorId: Number(chave.slice(prefixo.length)), nomeAtual: v.nomeAtual, classificacao: v.classificacao }));
});
const armazemConhecidoUpdate = vi.fn();
armazemConhecidoUpdate.mockImplementation(
  async ({ where, data }: { where: { clientLabel_dapicArmazenadorId: { clientLabel: string; dapicArmazenadorId: number } }; data: { nomeAtual: string; classificacao: string } }) => {
    const { clientLabel, dapicArmazenadorId } = where.clientLabel_dapicArmazenadorId;
    armazensConhecidosSimulados.set(`${clientLabel}::${dapicArmazenadorId}`, data);
    return {};
  }
);

// $transaction aqui só executa o callback contra o mesmo objeto mockado de "prisma" (os métodos
// usados dentro de cada transação — syncLock.*, parcela.* — têm os mesmos nomes em tx e em
// prisma) — suficiente pra testar a LÓGICA de dentro da transação, não o isolamento real do
// Postgres (isso fica pra verificação manual contra o Neon de dev, como o plano já previa).
const mockPrisma = {
  store: {
    findFirst: (...a: unknown[]) => storeFindFirst(...a),
    findMany: (...a: unknown[]) => storeFindMany(...a),
    update: (...a: unknown[]) => storeUpdate(...a),
    create: (...a: unknown[]) => storeCreate(...a),
  },
  armazemConhecido: {
    create: (...a: unknown[]) => armazemConhecidoCreate(...a),
    findMany: (...a: unknown[]) => armazemConhecidoFindMany(...a),
    update: (...a: unknown[]) => armazemConhecidoUpdate(...a),
  },
  syncLock: {
    findMany: (...a: unknown[]) => syncLockFindMany(...a),
    upsert: (...a: unknown[]) => syncLockUpsert(...a),
    update: (...a: unknown[]) => syncLockUpdate(...a),
    findUnique: (...a: unknown[]) => syncLockFindUnique(...a),
  },
  parcela: {
    deleteMany: (...a: unknown[]) => parcelaDeleteMany(...a),
    createMany: (...a: unknown[]) => parcelaCreateMany(...a),
  },
  gift: {
    findMany: (...a: unknown[]) => giftFindMany(...a),
  },
  clienteCadastro: {
    findMany: (...a: unknown[]) => clienteCadastroFindMany(...a),
  },
  sale: {
    findMany: (...a: unknown[]) => saleFindMany(...a),
    updateMany: (...a: unknown[]) => saleUpdateMany(...a),
    groupBy: (...a: unknown[]) => saleGroupBy(...a),
  },
  return: {
    findMany: (...a: unknown[]) => returnFindMany(...a),
    updateMany: (...a: unknown[]) => returnUpdateMany(...a),
    groupBy: (...a: unknown[]) => returnGroupBy(...a),
  },
  syncLog: {
    create: (...a: unknown[]) => syncLogCreate(...a),
    findFirst: (...a: unknown[]) => syncLogFindFirst(...a),
    count: (...a: unknown[]) => syncLogCount(...a),
  },
  priceCatalogCache: {
    findFirst: (...a: unknown[]) => priceCatalogCacheFindFirst(...a),
  },
  $executeRaw: (...a: unknown[]) => executeRaw(...a),
  $transaction: async (fn: (tx: unknown) => unknown) => fn(mockPrisma),
};

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/telegram", () => ({ sendTelegramMessage: (...a: unknown[]) => sendTelegramMessageMock(...a) }));

// Só pra provar que uma sync em andamento (lock já ativo) não dispara doSync() de novo (ponto B
// do pedido do Rodrigo: "garantir que uma sincronização em andamento não seja considerada
// parada") — createDapicClients é o primeiro passo real de doSync(); se ele for chamado, a sync
// tentou rodar de novo por cima da que já está rodando.
// Tipado explicitamente (não inferido do throw) — sem isso, TS infere o retorno como `never` e o
// `.mockImplementationOnce(() => [clientA, clientB])` do teste de integração mais abaixo não compila.
const createDapicClientsMock = vi.fn<() => DapicClient[]>(() => {
  throw new Error("createDapicClients NÃO deveria ser chamado quando o lock já está ativo");
});
vi.mock("@/lib/connectors/dapic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/connectors/dapic")>();
  // sleep real (escalonamento de 2s entre tokens, ver STAGGER_MS em sync-runner.ts) deixaria o
  // teste de integração "falha de 1 loja não derruba as outras" (abaixo) esperando segundos de
  // verdade — sem valor nenhum pro teste, só mais lento. Tempo é a única coisa sobrescrita aqui.
  return { ...actual, createDapicClients: () => createDapicClientsMock(), sleep: () => Promise.resolve() };
});

// fetchPriceCatalogCached bate em prisma.priceCatalogCache (modelo não usado em mais nenhum outro
// teste deste arquivo) — mockado pra devolver um catálogo vazio direto, sem precisar simular esse
// model só pro teste de integração abaixo. inferTabelaPreco (usado meio a meio dentro do sync)
// continua sendo a implementação real.
vi.mock("@/lib/connectors/tabela-preco", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/connectors/tabela-preco")>();
  return { ...actual, fetchPriceCatalogCached: async () => new Map() };
});

function fakeClient(label: string, armazenadores: { Id: number; Descricao: string }[]): DapicClient {
  return {
    label,
    fetchArmazenadores: () => Promise.resolve(armazenadores),
  } as unknown as DapicClient;
}

beforeEach(() => {
  storeFindFirst.mockReset();
  storeFindMany.mockReset().mockResolvedValue([]);
  storeUpdate.mockReset();
  storeCreate.mockReset();
  armazensConhecidosSimulados = new Map();
  armazemConhecidoCreate.mockClear();
  armazemConhecidoFindMany.mockClear();
  armazemConhecidoUpdate.mockClear();
  syncLockFindMany.mockReset().mockResolvedValue([]);
  syncLockUpsert.mockReset();
  syncLockUpdate.mockReset().mockResolvedValue(undefined);
  syncLockFindUnique.mockReset().mockResolvedValue(null);
  syncLogFindFirst.mockReset().mockResolvedValue(null);
  syncLogCount.mockReset().mockResolvedValue(0);
  priceCatalogCacheFindFirst.mockReset().mockResolvedValue(null);
  parcelaDeleteMany.mockReset();
  parcelaCreateMany.mockReset().mockResolvedValue({ count: 0 });
  giftFindMany.mockReset().mockResolvedValue([]);
  clienteCadastroFindMany.mockReset().mockResolvedValue([]);
  saleFindMany.mockReset().mockResolvedValue([]);
  saleUpdateMany.mockReset().mockResolvedValue({ count: 0 });
  saleGroupBy.mockReset().mockResolvedValue([]);
  returnFindMany.mockReset().mockResolvedValue([]);
  returnUpdateMany.mockReset().mockResolvedValue({ count: 0 });
  returnGroupBy.mockReset().mockResolvedValue([]);
  syncLogCreate.mockReset().mockResolvedValue({});
  executeRaw.mockClear();
  sendTelegramMessageMock.mockClear();
  createDapicClientsMock.mockClear();
});

// Item 7 — âncora de primaryStoreId por code conhecido, não por ordem de array (causa raiz do
// incidente "Conserto": 5 dias de venda real do Site gravada no armazém errado).
describe("syncArmazenadores — âncora do primaryStoreId e alerta de armazém novo", () => {
  it("armazém novo (tipo 'Conserto') antes de CD na resposta NÃO rouba o primaryStoreId quando há âncora configurada", async () => {
    storeFindFirst.mockImplementation(({ where }: { where: { OR: { code?: string; dapicArmazenadorId?: number }[] } }) => {
      const code = where.OR[0].code;
      if (code === "CD") return Promise.resolve({ id: "store-cd" });
      return Promise.resolve(null);
    });
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) =>
      Promise.resolve({ id: `store-${data.code.toLowerCase()}` })
    );
    storeUpdate.mockResolvedValue({ id: "store-cd" }); // CD já existe -> passa pelo ramo update()

    const client = fakeClient("cd-atacado", [
      { Id: 99, Descricao: "Conserto (enviados para conserto aguardando retor)" }, // vem ANTES de CD
      { Id: 3, Descricao: "CD" },
    ]);

    const { syncArmazenadores } = await import("../sync-runner");
    const resultado = await syncArmazenadores(client);

    expect(resultado.primaryStoreId).toBe("store-cd");
  });

  // Achado na auditoria de falsos sucessos de 2026-11-12/13: resposta vazia de /armazenadores
  // nunca é legítima (todo token conhecido tem pelo menos 1 armazém) — sem esta correção,
  // primaryStoreId ficava null e storeByDapicId ficava vazio SEM lançar nada, o que fazia
  // syncVendas/syncEstoque silenciosamente reportarem zero como se fosse sucesso real.
  it("resposta vazia de /armazenadores -> lança erro (nunca é 'sem armazém' legítimo pra um token conhecido)", async () => {
    const client = fakeClient("cd-atacado", []);
    const { syncArmazenadores } = await import("../sync-runner");
    await expect(syncArmazenadores(client)).rejects.toThrow(/0 armazenadores/);
  });

  // Achado na FASE DE VALIDAÇÃO (não corrigido nesta rodada — risco residual documentado, ver
  // docs/validacao-prs-falsos-sucessos-2026-11-12.md): a correção acima só cobre /armazenadores
  // TOTALMENTE vazio. Se a API devolver uma lista NÃO vazia mas incompleta (ex: só o armazém de
  // "Defeito", que não vende), para um token SEM âncora (leblon/rio-sul/barra, que usam a regra
  // antiga "o primeiro que vende") primaryStoreId continua null, SEM lançar e SEM alertar (só
  // cd-atacado tem o fallback+alerta de armazém âncora ausente, linha ~129-151). Este teste
  // DOCUMENTA o comportamento atual (não corrigido) — se um dia alguém "corrigir" isso sem querer
  // e o teste passar a falhar, é sinal de que o comportamento mudou e o relatório de validação
  // precisa ser atualizado.
  it("[RISCO RESIDUAL DOCUMENTADO, NÃO CORRIGIDO] /armazenadores não-vazio mas sem nenhum armazém que vende, token sem âncora -> primaryStoreId fica null silenciosamente", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    // "leblon" não tem PRIMARY_STORE_CODE_BY_CLIENT_LABEL configurado (só cd-atacado tem) — a
    // única entrada devolvida é um armazém que sellsProducts() classifica como NÃO-venda.
    const client = fakeClient("leblon", [{ Id: 50, Descricao: "Defeito" }]);
    const { syncArmazenadores } = await import("../sync-runner");
    const resultado = await syncArmazenadores(client);

    // Comportamento ATUAL: nenhum erro, nenhum alerta — primaryStoreId fica null silenciosamente.
    expect(resultado.primaryStoreId).toBeNull();
  });

  // Achado relacionado (mesma categoria de risco residual): mesmo com /armazenadores não-vazio E
  // com um primaryStoreId resolvido, se a API de ESTOQUE (/armazenadores/produtos, endpoint
  // DIFERENTE) referenciar um IdArmazenador que não apareceu na resposta de /armazenadores (ex:
  // uma inconsistência pontual entre os 2 endpoints, ou um armazém novo criado entre as 2
  // chamadas), a linha de estoque é descartada silenciosamente (`if (!storeId) continue` em
  // syncEstoque) — sem erro, sem log, mesmo com `data.length > 0` (outras linhas válidas mascaram
  // o descarte). Documentado como risco residual, não corrigido nesta rodada (ver seção de
  // validação) — bloquear isso sem mais cuidado arriscaria falso-FAILED numa corrida legítima de
  // "armazém novo criado entre as 2 chamadas".
  it("[RISCO RESIDUAL DOCUMENTADO, NÃO CORRIGIDO] /armazenadores/produtos cita um IdArmazenador que /armazenadores não devolveu -> linha descartada silenciosamente, sync continua SUCCESS", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const client = {
      label: "loja-a",
      // /armazenadores só devolve o armazém Id=1 — Id=2 não existe nesta resposta.
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      // /armazenadores/produtos (endpoint DIFERENTE) traz uma linha válida pro Id=1 e uma linha
      // pro Id=2, que /armazenadores não devolveu nesta mesma sync — inconsistência entre os 2
      // endpoints (ex: armazém criado entre as 2 chamadas, ou falha pontual de 1 dos 2).
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([
          { IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa Conhecida", Grupo: "Camisas", QuantidadeReal: 10 },
          { IdArmazenador: 2, IdGradeProduto: 600, Produto: "Camisa Órfã", Grupo: "Camisas", QuantidadeReal: 999 },
        ]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [client]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync({ silent: true });
    const body = await response.json();

    // Comportamento ATUAL: nenhuma falha reportada (a linha órfã é descartada silenciosamente,
    // mas como a linha do armazém 1 é válida, data.length > 0 e o upsert/SyncLog seguem SUCCESS).
    expect(body.falhasParciais).toHaveLength(0);
    const stockLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "STOCK");
    expect(stockLogCall?.[0]?.data?.status).toBe("SUCCESS");
    // As 999 unidades do armazém "órfão" nunca aparecem em lugar nenhum — nem no total, nem
    // num aviso. O total de estoque reflete só a linha que teve mapeamento conhecido (1 produto).
    expect(body.estoque).toBe(1);
  });

  it("CD ausente na resposta da API, mas já existe no banco -> usa o registro conhecido + alerta", async () => {
    storeFindFirst.mockResolvedValue(null); // "Conserto" é novo, não existe ainda
    storeCreate.mockResolvedValue({ id: "store-conserto" });
    // findFirst({ where: { code: "CD" } }) do fallback (sem OR) precisa devolver o registro existente.
    storeFindFirst.mockImplementation((args: { where: { OR?: unknown[]; code?: string } }) => {
      if (args.where.code === "CD" && !args.where.OR) return Promise.resolve({ id: "store-cd-existente" });
      return Promise.resolve(null);
    });

    const client = fakeClient("cd-atacado", [{ Id: 99, Descricao: "Conserto novo" }]);

    const { syncArmazenadores } = await import("../sync-runner");
    const resultado = await syncArmazenadores(client);

    expect(resultado.primaryStoreId).toBe("store-cd-existente");
    expect(sendTelegramMessageMock).toHaveBeenCalledWith(expect.stringContaining('"CD" não veio na resposta da API'), expect.anything());
  });

  it("CD ausente na API E no banco -> primaryStoreId fica null (nunca grava venda no lugar errado) + alerta crítico", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockResolvedValue({ id: "store-outro" });

    const client = fakeClient("cd-atacado", [{ Id: 99, Descricao: "Armazém Desconhecido" }]);

    const { syncArmazenadores } = await import("../sync-runner");
    const resultado = await syncArmazenadores(client);

    expect(resultado.primaryStoreId).toBeNull();
    expect(sendTelegramMessageMock).toHaveBeenCalledWith(expect.stringContaining("NÃO serão sincronizadas"), expect.anything());
  });

  it("armazém com code nunca visto antes dispara alerta de 'armazém novo' uma única vez", async () => {
    armazensConhecidosSimulados.set("cd-atacado::3", { nomeAtual: "CD", classificacao: "VENDE" }); // CD já é conhecido; "Armazém Nunca Visto" (Id 77) não
    storeFindFirst.mockImplementation(({ where }: { where: { OR?: { code?: string }[]; code?: string } }) => {
      const code = where.OR?.[0]?.code ?? where.code;
      if (code === "CD") return Promise.resolve({ id: "store-cd" });
      return Promise.resolve(null);
    });
    storeCreate.mockResolvedValue({ id: "store-novo" });
    storeUpdate.mockResolvedValue({ id: "store-cd" }); // CD já existe -> passa pelo ramo update()

    const client = fakeClient("cd-atacado", [
      { Id: 3, Descricao: "CD" },
      { Id: 77, Descricao: "Armazém Nunca Visto" },
    ]);

    const { syncArmazenadores } = await import("../sync-runner");
    await syncArmazenadores(client);

    const chamadasDeAlertaNovo = sendTelegramMessageMock.mock.calls.filter(([msg]) => (msg as string).includes("Armazém novo encontrado"));
    expect(chamadasDeAlertaNovo).toHaveLength(1);
    expect(chamadasDeAlertaNovo[0][0]).toContain("Armazém Nunca Visto");
  });

  it("token sem âncora configurada mantém o comportamento antigo (primeiro que vende)", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const client = fakeClient("leblon", [{ Id: 6, Descricao: "Leblon" }]);

    const { syncArmazenadores } = await import("../sync-runner");
    const resultado = await syncArmazenadores(client);

    expect(resultado.primaryStoreId).toBe("store-Leblon");
  });
});

// Item 1 — os 3 tipos de lock (sync/recovery/cancelamentos) agora se bloqueiam mutuamente.
describe("acquireSyncLock — bloqueio mútuo entre sync/recovery/cancelamentos", () => {
  it("lock 'sync' ativo (não-stale) bloqueia tentativa de adquirir 'recovery'", async () => {
    const agora = new Date();
    syncLockFindMany.mockResolvedValue([{ id: "sync", startedAt: agora, finishedAt: null }]);

    const { acquireSyncLock, RECOVERY_LOCK_ID } = await import("../sync-runner");
    const ok = await acquireSyncLock(RECOVERY_LOCK_ID, 20);

    expect(ok).toBe(false);
    expect(syncLockUpsert).not.toHaveBeenCalled();
  });

  it("lock 'sync' stale (passou do staleMin) NÃO bloqueia 'recovery'", async () => {
    const vinteMinutosAtras = new Date(Date.now() - 20 * 60_000);
    syncLockFindMany.mockResolvedValue([{ id: "sync", startedAt: vinteMinutosAtras, finishedAt: null }]); // staleMin do "sync" é 15 (ver SYNC_LOCK_STALE_MIN, 2026-12-14: cobre o runtime real de cd-atacado, ~12-13min)

    const { acquireSyncLock, RECOVERY_LOCK_ID } = await import("../sync-runner");
    const ok = await acquireSyncLock(RECOVERY_LOCK_ID, 20);

    expect(ok).toBe(true);
    expect(syncLockUpsert).toHaveBeenCalledTimes(1);
  });

  it("nenhum lock ativo -> adquire normalmente", async () => {
    syncLockFindMany.mockResolvedValue([]);

    const { acquireSyncLock, SYNC_LOCK_ID } = await import("../sync-runner");
    const ok = await acquireSyncLock(SYNC_LOCK_ID, 6);

    expect(ok).toBe(true);
  });

  it("lock 'cancelamentos' ativo bloqueia tentativa de adquirir 'sync'", async () => {
    const agora = new Date();
    syncLockFindMany.mockResolvedValue([{ id: "cancelamentos", startedAt: agora, finishedAt: null }]);

    const { acquireSyncLock, SYNC_LOCK_ID } = await import("../sync-runner");
    const ok = await acquireSyncLock(SYNC_LOCK_ID, 6);

    expect(ok).toBe(false);
  });
});

// Item 2 — reconciliação origem(DAPIC)×destino(Neon), nunca existia antes.
describe("reconciliarLotePersistido", () => {
  it("tudo persistido certo -> null (sem alerta)", async () => {
    const { reconciliarLotePersistido } = await import("../sync-runner");
    const esperado = [{ storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 100 }];
    const resultado = await reconciliarLotePersistido("Sale", esperado, () =>
      Promise.resolve([{ storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 100 }])
    );
    expect(resultado).toBeNull();
  });

  it("1 linha faltando no banco -> faltando:1", async () => {
    const { reconciliarLotePersistido } = await import("../sync-runner");
    const esperado = [{ storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 100 }];
    const resultado = await reconciliarLotePersistido("Sale", esperado, () => Promise.resolve([]));
    expect(resultado).toEqual(expect.objectContaining({ tabela: "Sale", faltando: 1, divergente: 0, total: 1 }));
  });

  it("1 linha com valor diferente -> divergente:1", async () => {
    const { reconciliarLotePersistido } = await import("../sync-runner");
    const esperado = [{ storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 100 }];
    const resultado = await reconciliarLotePersistido("Sale", esperado, () =>
      Promise.resolve([{ storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 50 }])
    );
    expect(resultado).toEqual(expect.objectContaining({ faltando: 0, divergente: 1 }));
  });

  it("diferença de até R$0,01 (arredondamento float) NÃO conta como divergência", async () => {
    const { reconciliarLotePersistido } = await import("../sync-runner");
    const esperado = [{ storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 100 }];
    const resultado = await reconciliarLotePersistido("Sale", esperado, () =>
      Promise.resolve([{ storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 100.009 }])
    );
    expect(resultado).toBeNull();
  });

  it("lista esperada vazia -> null sem nem consultar o banco", async () => {
    const { reconciliarLotePersistido } = await import("../sync-runner");
    const buscar = vi.fn();
    const resultado = await reconciliarLotePersistido("Gift", [], buscar);
    expect(resultado).toBeNull();
    expect(buscar).not.toHaveBeenCalled();
  });
});

// Item 6 — Gift passa a ser upsert (atualiza colecao), não createMany+skipDuplicates imutável.
describe("upsertGiftsComColecaoAtualizavel", () => {
  it("não faz nada quando a lista está vazia", async () => {
    const { upsertGiftsComColecaoAtualizavel } = await import("../sync-runner");
    await upsertGiftsComColecaoAtualizavel([]);
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("chama $executeRaw (upsert) uma vez para o lote, não createMany", async () => {
    const { upsertGiftsComColecaoAtualizavel } = await import("../sync-runner");
    await upsertGiftsComColecaoAtualizavel([
      {
        storeId: "s1",
        cod: "C1",
        produto: "Produto X",
        grupo: "Grupo X",
        quantidade: 1,
        valorTotalLiquido: 0,
        giftDate: new Date(),
        dapicVendaId: 1,
        itemIndex: 0,
      },
    ]);
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });
});

// Item 5 — Parcela: delete+insert agora dentro de uma única transação (antes eram 2 chamadas
// top-level separadas, com janela real de tabela vazia entre elas).
describe("syncParcelas — delete+insert dentro de uma transação", () => {
  it("delete e insert acontecem dentro do MESMO $transaction, não como chamadas top-level separadas", async () => {
    const client = {
      label: "cd-atacado",
      fetchParcelas: () =>
        Promise.resolve([
          {
            IdParcela: 1,
            IdConta: 1,
            Status: "Aberta",
            DataEmissao: "2026-01-01T00:00:00",
            DataVencimento: "2026-02-01T00:00:00",
            Conta: "Conta X",
            FormaPagamento: "Boleto",
            Pessoa: "Cliente X",
            Parcela: 1,
            Valor: 100,
            ValorPago: 0,
            ValorAberto: 100,
            ValorMulta: 0,
            ValorJuros: 0,
          },
        ]),
    } as unknown as DapicClient;

    parcelaCreateMany.mockResolvedValue({ count: 1 });

    const { syncParcelas } = await import("../sync-runner");
    const count = await syncParcelas(client);

    expect(count).toBe(1);
    expect(parcelaDeleteMany).toHaveBeenCalledTimes(1);
    expect(parcelaCreateMany).toHaveBeenCalledTimes(1);
  });

  it("parcela com data inválida é ignorada, não derruba o lote inteiro", async () => {
    const client = {
      label: "cd-atacado",
      fetchParcelas: () =>
        Promise.resolve([
          {
            IdParcela: 1,
            IdConta: 1,
            Status: "Aberta",
            DataEmissao: "data-invalida",
            DataVencimento: "2026-02-01T00:00:00",
            Conta: "Conta X",
            FormaPagamento: "Boleto",
            Pessoa: "Cliente X",
            Parcela: 1,
            Valor: 100,
            ValorPago: 0,
            ValorAberto: 100,
            ValorMulta: 0,
            ValorJuros: 0,
          },
        ]),
    } as unknown as DapicClient;

    const { syncParcelas } = await import("../sync-runner");
    await syncParcelas(client);

    expect(parcelaCreateMany).not.toHaveBeenCalled();
  });

  // Achado nesta auditoria (2026-11-25): diferente de /armazenadores e /armazenadores/produtos
  // (que já lançam quando a API devolve lista vazia — ver syncArmazenadores/syncEstoque), /contas/
  // parcelas nunca teve essa proteção. syncParcelas é o ÚNICO sync que faz delete+insert completo
  // (truncate-and-reload) — se a API devolver 200 com lista vazia por um hiccup transitório (igual
  // já confirmado acontecer com /armazenadores/produtos, PR #81), o deleteMany roda, o createMany
  // não insere nada, e a Inadimplência fica silenciosamente ZERADA (todo dado real apagado), sem
  // nenhum SyncLog FAILED (Parcela não tem SyncSource próprio — ver DAPIC_SOURCES).
  it("resposta vazia de /contas/parcelas NÃO pode disparar o delete+insert (apagaria toda a Inadimplência real sem nenhum aviso)", async () => {
    const client = {
      label: "cd-atacado",
      fetchParcelas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    const { syncParcelas } = await import("../sync-runner");
    await expect(syncParcelas(client)).rejects.toThrow(/0 parcela/i);

    expect(parcelaDeleteMany).not.toHaveBeenCalled();
    expect(parcelaCreateMany).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Validação direcionada pedida pelo Rodrigo em 2026-10-30 (ponto A, B, C, D) — além dos testes
// dos 7 itens já escritos acima.
// ============================================================================

// Ponto A — ausência do CD na resposta da API (sem fallback no banco também).
describe("Ponto A — ausência do CD: nenhuma venda associada incorretamente", () => {
  it("syncVendas com storeId=null retorna 0 SEM chamar a API (não tenta associar venda a lugar nenhum)", async () => {
    const fetchVendasPdv = vi.fn(() => {
      throw new Error("não deveria buscar vendas quando storeId (primaryStoreId) é null");
    });
    const client = { label: "cd-atacado", fetchVendasPdv } as unknown as DapicClient;

    const { syncVendas } = await import("../sync-runner");
    const resultado = await syncVendas(client, null, null, 1, new Map());

    expect(resultado).toEqual({ vendas: 0, devolucoes: 0, brindes: 0, vendedorCorrigido: [], divergencias: [] });
    expect(fetchVendasPdv).not.toHaveBeenCalled();
  });

  it("syncFaturas com storeId=null retorna 0 SEM chamar a API", async () => {
    const fetchFaturas = vi.fn(() => {
      throw new Error("não deveria buscar faturas quando storeId é null");
    });
    const client = { label: "cd-atacado", fetchFaturas } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, null, null, 1, new Map());

    expect(resultado).toEqual({ vendas: 0, brindes: 0, divergencias: [] });
    expect(fetchFaturas).not.toHaveBeenCalled();
  });

  // Achado na validação: quando o CD não existe NEM na API nem no banco, syncArmazenadores NÃO
  // lança erro (só alerta) — primaryStoreId fica null e o restante do syncOneClient roda normal
  // (estoque sincroniza, vendas/faturas retornam 0 sem erro). Isso significa que esse cenário
  // NÃO aparece como FAILED no SyncLog — só o alerta Telegram sinaliza. Documentado como risco
  // conhecido no relatório (não é um bug introduzido agora, é uma limitação real do desenho).
  it("CD ausente em todo lugar -> syncArmazenadores não lança erro (resultado seria reportado como SUCCESS com 0 vendas, não FAILED)", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockResolvedValue({ id: "store-outro" });

    const client = fakeClient("cd-atacado", [{ Id: 99, Descricao: "Armazém Desconhecido" }]);
    const { syncArmazenadores } = await import("../sync-runner");

    await expect(syncArmazenadores(client)).resolves.toEqual(
      expect.objectContaining({ primaryStoreId: null })
    );
  });

  it("janela normal de 1 dia continua processando vendas do CD assim que ele volta a aparecer (sem ação manual) — preservação é 'não perder o dado na origem', não 'reprocessar automaticamente um gap já fora da janela'", async () => {
    // Confirma que, com storeId preenchido normalmente (CD de volta), syncVendas tenta buscar —
    // ou seja, não existe nenhum estado "travado" deixado pelo ciclo anterior sem CD.
    const fetchVendasPdv = vi.fn().mockResolvedValue([]);
    const client = { label: "cd-atacado", fetchVendasPdv } as unknown as DapicClient;

    const { syncVendas } = await import("../sync-runner");
    await syncVendas(client, "store-cd", null, 1, new Map());

    expect(fetchVendasPdv).toHaveBeenCalledTimes(1);
  });
});

// Ponto B — self-heal não pode duplicar uma sync já em andamento (lock).
describe("Ponto B — runSync() respeita o lock: não re-executa sync em andamento", () => {
  it("lock 'sync' já ativo -> runSync() devolve skipped e NUNCA chega a chamar createDapicClients (doSync não roda)", async () => {
    syncLockFindMany.mockResolvedValue([{ id: "sync", startedAt: new Date(), finishedAt: null }]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync();
    const body = await response.json();

    expect(body).toEqual(expect.objectContaining({ ok: true, skipped: true }));
    expect(createDapicClientsMock).not.toHaveBeenCalled();
  });

  it("nenhum lock ativo -> acquireSyncLock libera (doSync chegaria a rodar; não validamos doSync aqui, só que o lock não bloqueia à toa)", async () => {
    syncLockFindMany.mockResolvedValue([]);

    const { acquireSyncLock, SYNC_LOCK_ID, releaseSyncLock } = await import("../sync-runner");
    const ok = await acquireSyncLock(SYNC_LOCK_ID, 6);
    expect(ok).toBe(true);
    await releaseSyncLock(SYNC_LOCK_ID); // não deixa lock "travado" pros outros testes
  });
});

// Ponto C — Telegram: alerta enviado, controle de repetição, e falha no envio não derruba a sync.
describe("Ponto C — Telegram: alerta, repetição e resiliência a falha", () => {
  it("alerta de armazém novo NÃO repete depois que o armazém já foi persistido (ciclo seguinte)", async () => {
    storeFindFirst.mockImplementation(({ where }: { where: { OR?: { code?: string }[]; code?: string } }) => {
      const code = where.OR?.[0]?.code ?? where.code;
      return code === "CD" ? Promise.resolve({ id: "store-cd" }) : Promise.resolve(null);
    });
    storeUpdate.mockResolvedValue({ id: "store-cd" });
    storeCreate.mockResolvedValue({ id: "store-novo" });

    const { syncArmazenadores } = await import("../sync-runner");
    const client1 = fakeClient("cd-atacado", [{ Id: 3, Descricao: "CD" }, { Id: 77, Descricao: "Novo Armazem" }]);

    armazensConhecidosSimulados.set("cd-atacado::3", { nomeAtual: "CD", classificacao: "VENDE" }); // 1º ciclo: CD já conhecido, "Novo Armazem" (Id 77) ainda não
    await syncArmazenadores(client1);
    const alertasNovo1 = sendTelegramMessageMock.mock.calls.filter(([m]) => (m as string).includes("Armazém novo encontrado"));
    expect(alertasNovo1).toHaveLength(1);

    sendTelegramMessageMock.mockClear();
    // 2º ciclo: "Novo Armazem" já foi persistido pelo 1º ciclo (ver create() acima, que grava em
    // armazensConhecidosSimulados de verdade) — não precisa semear nada, é o comportamento real.
    const client2 = fakeClient("cd-atacado", [{ Id: 3, Descricao: "CD" }, { Id: 77, Descricao: "Novo Armazem" }]);
    await syncArmazenadores(client2);
    const alertasNovo2 = sendTelegramMessageMock.mock.calls.filter(([m]) => (m as string).includes("Armazém novo encontrado"));
    expect(alertasNovo2).toHaveLength(0);
  });

  // Achado real na validação: diferente do alerta de "armazém novo" (que se autossuprime, ver
  // teste acima), o alerta de "CD ausente" NÃO tem nenhum controle de repetição — se o CD
  // continuar ausente por vários ciclos seguidos, o alerta dispara em TODOS eles (a cada ~10min
  // no sync frequente). Não é destrutivo (o alerta é informativo), mas é risco real de fadiga de
  // alerta. Documentado como risco em aberto no relatório, não corrigido nesta validação (seria
  // mudança de comportamento não aprovada ainda pelo Rodrigo).
  it("[risco conhecido] alerta de 'CD ausente' REPETE em ciclos consecutivos, sem controle de dedup", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockResolvedValue({ id: "store-outro" });

    const { syncArmazenadores } = await import("../sync-runner");
    const client = fakeClient("cd-atacado", [{ Id: 99, Descricao: "Armazém Desconhecido" }]);

    await syncArmazenadores(client);
    await syncArmazenadores(client);

    const alertasCritico = sendTelegramMessageMock.mock.calls.filter(([m]) => (m as string).includes("NÃO serão sincronizadas"));
    expect(alertasCritico).toHaveLength(2); // comportamento ATUAL — ver nota acima
  });

  it("Telegram falhando ao enviar o alerta de CD ausente NÃO lança erro (sync não é interrompida por isso)", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockResolvedValue({ id: "store-outro" });
    sendTelegramMessageMock.mockRejectedValueOnce(new Error("Telegram fora do ar"));

    const { syncArmazenadores } = await import("../sync-runner");
    const client = fakeClient("cd-atacado", [{ Id: 99, Descricao: "Armazém Desconhecido" }]);

    await expect(syncArmazenadores(client)).resolves.toEqual(expect.objectContaining({ primaryStoreId: null }));
  });

  it("Telegram falhando no alerta de 'armazém novo' também não lança erro", async () => {
    storeFindFirst.mockResolvedValue({ id: "store-cd" });
    storeUpdate.mockResolvedValue({ id: "store-cd" });
    sendTelegramMessageMock.mockRejectedValueOnce(new Error("Telegram fora do ar"));

    const { syncArmazenadores } = await import("../sync-runner");
    const client = fakeClient("leblon", [{ Id: 77, Descricao: "Armazém Novo Qualquer" }]);

    await expect(syncArmazenadores(client)).resolves.toBeDefined();
  });
});

// Ponto D — integridade: sync repetida sem duplicação, classificação por loja, nada descartado em silêncio.
describe("Ponto D — integridade: idempotência real (ON CONFLICT) e classificação de lojas", () => {
  it("upsertSalesComVendedorAtualizavel usa ON CONFLICT ... DO UPDATE (upsert real, não INSERT puro)", async () => {
    const { upsertSalesComVendedorAtualizavel } = await import("../sync-runner");
    await upsertSalesComVendedorAtualizavel([
      { storeId: "s1", cod: "C1", produto: "P1", grupo: "G1", quantidade: 1, valorTotalLiquido: 10, saleDate: new Date(), dapicVendaId: 1, itemIndex: 0 },
    ]);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const templateStrings = (executeRaw.mock.calls[0][0] as string[]).join(" ");
    expect(templateStrings).toContain("ON CONFLICT");
    expect(templateStrings).toContain("DO UPDATE");
  });

  it("upsertReturnsComColecaoAtualizavel usa ON CONFLICT ... DO UPDATE", async () => {
    const { upsertReturnsComColecaoAtualizavel } = await import("../sync-runner");
    await upsertReturnsComColecaoAtualizavel([
      { storeId: "s1", cod: "C1", produto: "P1", grupo: "G1", quantidade: 1, valorTotal: 10, returnDate: new Date(), dapicVendaId: 1, itemIndex: 0 },
    ]);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const templateStrings = (executeRaw.mock.calls[0][0] as string[]).join(" ");
    expect(templateStrings).toContain("ON CONFLICT");
  });

  it("upsertGiftsComColecaoAtualizavel usa ON CONFLICT ... DO UPDATE", async () => {
    const { upsertGiftsComColecaoAtualizavel } = await import("../sync-runner");
    await upsertGiftsComColecaoAtualizavel([
      { storeId: "s1", cod: "C1", produto: "P1", grupo: "G1", quantidade: 1, valorTotalLiquido: 10, giftDate: new Date(), dapicVendaId: 1, itemIndex: 0 },
    ]);
    const templateStrings = (executeRaw.mock.calls[0][0] as string[]).join(" ");
    expect(templateStrings).toContain("ON CONFLICT");
  });

  // Achado em produção real (2026-11-28, volume de Black Friday): syncFaturas(cd-atacado) com
  // 1772 linhas de Sale num único INSERT multi-row gerou 37212 bind variables (21 por linha),
  // acima do limite do Postgres (32767) — "too many bind variables... expected maximum of 32767,
  // received 37212". upsertSalesComVendedorAtualizavel agora quebra em lotes de no máximo 1000
  // linhas; 1500 linhas tem que virar exatamente 2 chamadas de $executeRaw (1000 + 500), nunca 1.
  it("upsertSalesComVendedorAtualizavel quebra lote grande em múltiplas chamadas de $executeRaw (nunca estoura o limite de bind variables do Postgres)", async () => {
    const { upsertSalesComVendedorAtualizavel } = await import("../sync-runner");
    const saleDataGrande = Array.from({ length: 1500 }, (_, i) => ({
      storeId: "s1",
      cod: `C${i}`,
      produto: "P1",
      grupo: "G1",
      quantidade: 1,
      valorTotalLiquido: 10,
      saleDate: new Date(),
      dapicVendaId: i,
      itemIndex: 0,
    }));
    await upsertSalesComVendedorAtualizavel(saleDataGrande);
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });

  it("upsertReturnsComColecaoAtualizavel quebra lote grande em múltiplas chamadas de $executeRaw", async () => {
    const { upsertReturnsComColecaoAtualizavel } = await import("../sync-runner");
    const returnDataGrande = Array.from({ length: 2500 }, (_, i) => ({
      storeId: "s1",
      cod: `C${i}`,
      produto: "P1",
      grupo: "G1",
      quantidade: 1,
      valorTotal: 10,
      returnDate: new Date(),
      dapicVendaId: i,
      itemIndex: 0,
    }));
    await upsertReturnsComColecaoAtualizavel(returnDataGrande);
    expect(executeRaw).toHaveBeenCalledTimes(3);
  });

  it("upsertGiftsComColecaoAtualizavel quebra lote grande em múltiplas chamadas de $executeRaw", async () => {
    const { upsertGiftsComColecaoAtualizavel } = await import("../sync-runner");
    const giftDataGrande = Array.from({ length: 1001 }, (_, i) => ({
      storeId: "s1",
      cod: `C${i}`,
      produto: "P1",
      grupo: "G1",
      quantidade: 1,
      valorTotalLiquido: 10,
      giftDate: new Date(),
      dapicVendaId: i,
      itemIndex: 0,
    }));
    await upsertGiftsComColecaoAtualizavel(giftDataGrande);
    expect(executeRaw).toHaveBeenCalledTimes(2);
  });

  it("CD e ATACADO no mesmo token são classificados em stores DIFERENTES, primaryStoreId é sempre CD", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const { syncArmazenadores } = await import("../sync-runner");
    const client = fakeClient("cd-atacado", [
      { Id: 3, Descricao: "CD" },
      { Id: 14, Descricao: "ATACADO" },
    ]);
    const resultado = await syncArmazenadores(client);

    expect(resultado.primaryStoreId).toBe("store-CD");
    expect(resultado.atacadoStoreId).toBe("store-ATACADO");
    expect(resultado.primaryStoreId).not.toBe(resultado.atacadoStoreId);
  });

  it.each(["leblon", "rio-sul", "barra"])("loja física '%s' sem âncora configurada continua recebendo seu primaryStoreId normalmente", async (label) => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockResolvedValue({ id: `store-${label}` });

    const { syncArmazenadores } = await import("../sync-runner");
    const client = fakeClient(label, [{ Id: 1, Descricao: label === "rio-sul" ? "Rio Sul" : label[0].toUpperCase() + label.slice(1) }]);
    const resultado = await syncArmazenadores(client);

    expect(resultado.primaryStoreId).toBe(`store-${label}`);
  });

  it("reconciliação detecta quando SÓ 1 de vários registros esperados falta persistir (não mascara os outros)", async () => {
    const { reconciliarLotePersistido } = await import("../sync-runner");
    const esperado = [
      { storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 10 },
      { storeId: "s1", dapicVendaId: 2, itemIndex: 0, valor: 20 },
      { storeId: "s1", dapicVendaId: 3, itemIndex: 0, valor: 30 },
    ];
    const resultado = await reconciliarLotePersistido("Sale", esperado, () =>
      Promise.resolve([
        { storeId: "s1", dapicVendaId: 1, itemIndex: 0, valor: 10 },
        // dapicVendaId 2 "desapareceu" na persistência
        { storeId: "s1", dapicVendaId: 3, itemIndex: 0, valor: 30 },
      ])
    );
    expect(resultado).toEqual(expect.objectContaining({ faltando: 1, divergente: 0, total: 3 }));
    expect(resultado?.exemplos[0]).toContain("::2::");
  });
});

// ============================================================================
// Preparado pelo agente de QA da missão Black Friday (2026-11-05) — cobertura pedida: "falha
// parcial de uma fonte não derruba as outras" exercitada de ponta a ponta (runSync -> doSync ->
// syncOneClient por token), não só os blocos isolados acima (storeId=null, Telegram falhando).
// ============================================================================
describe("runSync — falha TOTAL de 1 loja não derruba as outras (integração via doSync)", () => {
  it("loja B falha em fetchArmazenadores -> loja A sincroniza normalmente, resultado final soma o que A produziu sem zerar por causa de B", async () => {
    storeFindFirst.mockResolvedValue(null); // nenhum Store pré-existente
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const clientA = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([
          { IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 },
        ]),
      fetchVendasPdv: () =>
        Promise.resolve([
          {
            Id: 777,
            Status: "Fechada",
            DataFechamento: "2026-11-01T10:00:00",
            Codigo: "V777",
            Cliente: "Cliente Qualquer",
            Vendedor: "Vendedor X",
            Cidade: null,
            Produtos: [
              {
                Tipo: "Venda",
                IdGradeProduto: 500,
                Produto: "Camisa X",
                Grupo: "Camisas",
                Quantidade: 1,
                ValorLiquido: 100,
                ValorUnitario: 100,
              },
            ],
          },
        ]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    const clientB = {
      label: "loja-b",
      // Simula um token com login/rede fora do ar — falha ANTES de qualquer dado da loja B ser
      // tocado (nenhum dos outros métodos de clientB é chamado, de propósito: documenta que a
      // falha é travada já no 1º passo de syncOneClient, "armazenadores").
      fetchArmazenadores: () => Promise.reject(new Error("DAPIC: token da loja B expirou")),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [clientA, clientB]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync({ silent: true });
    const body = await response.json();

    expect(body.ok).toBe(true);
    // O resultado agregado não "zera" o que a loja A produziu de verdade por causa da falha de B.
    expect(body.estoque).toBeGreaterThanOrEqual(1);
    expect(body.vendas).toBeGreaterThanOrEqual(1);
    // A falha de B aparece isolada e identificada — nunca silenciosa, nunca misturada com o
    // resultado de A.
    expect(body.falhasParciais).toHaveLength(1);
    expect(body.falhasParciais[0]).toContain("loja-b");
    expect(body.falhasParciais[0]).toContain("armazenadores");
  });

  // Achado na investigação forense de 2026-11-12: diferente do teste acima (loja B falha com
  // exceção de rede/token), aqui a API responde HTTP 200 com lista VAZIA — antes da correção,
  // isso não lançava nada, syncEstoque devolvia 0 silenciosamente, e o ciclo todo (inclusive a
  // loja B) saía marcado SUCCESS no SyncLog, com StockSnapshot da loja B intocado e sem nenhum
  // aviso. Este teste prova que isso agora é tratado como falha real, pelo mesmo caminho que
  // qualquer outro erro de API (falhaDeLoja), não como "estoque zerado válido".
  it("DAPIC responde 200 com lista vazia de estoque -> tratado como falha, não como sucesso com zero registros", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const clientA = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([
          { IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 },
        ]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    const clientB = {
      label: "loja-b",
      fetchArmazenadores: () => Promise.resolve([{ Id: 2, Descricao: "Loja B" }]),
      // O caso real investigado: nenhum erro, nenhum 429, nenhum 401 — só uma lista vazia.
      fetchEstoqueTodosArmazenadores: () => Promise.resolve([]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [clientA, clientB]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync({ silent: true });
    const body = await response.json();

    // A loja A continua sincronizando normalmente — a falha de B não contamina o resultado dela.
    expect(body.estoque).toBeGreaterThanOrEqual(1);
    // A falha de B aparece isolada e identificada como falha de "estoque" — nunca como
    // estoque:0 silencioso misturado no resultado agregado como se fosse sucesso.
    expect(body.falhasParciais.some((f: string) => f.includes("loja-b") && f.includes("estoque"))).toBe(true);

    // SyncLog(source="STOCK") deste ciclo tem que registrar a falha de verdade — é exatamente
    // isso que impede `atualizadoEm` (getLastEstoqueSyncTime) de avançar como se o estoque da
    // loja B tivesse sido atualizado.
    const stockLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "STOCK");
    expect(stockLogCall?.[0]?.data?.status).toBe("FAILED");
  });

  // Fase de validação (docs/validacao-prs-falsos-sucessos-2026-11-12.md), cenário pedido
  // explicitamente: erro HTTP real (não lista vazia) na API de estoque especificamente — já
  // funcionava antes da correção (o catch de syncOneClient sempre tratou exceção real), mas não
  // havia teste dedicado pra esse estágio específico (só pra "armazenadores", no teste de falha
  // TOTAL mais acima). Confirma que a correção do PR #81 não regrediu esse caminho já existente.
  it("API de estoque rejeita com erro HTTP real (não vazio) -> continua caindo em falhaDeLoja('estoque'), sem regressão", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const clientA = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([
          { IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 },
        ]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    const clientB = {
      label: "loja-b",
      fetchArmazenadores: () => Promise.resolve([{ Id: 2, Descricao: "Loja B" }]),
      // Erro HTTP real (ex: 500 depois de esgotar o retry de dapic.ts), não lista vazia.
      fetchEstoqueTodosArmazenadores: () => Promise.reject(new Error("DAPIC /armazenadores/produtos (loja-b) -> 500 Internal Server Error")),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [clientA, clientB]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync({ silent: true });
    const body = await response.json();

    expect(body.estoque).toBeGreaterThanOrEqual(1); // loja A não contaminada
    expect(body.falhasParciais.some((f: string) => f.includes("loja-b") && f.includes("estoque") && f.includes("500"))).toBe(true);
    const stockLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "STOCK");
    expect(stockLogCall?.[0]?.data?.status).toBe("FAILED");
  });

  // Achado nesta auditoria (2026-11-25): diferente de syncOrdensProducao e syncParcelas (que já
  // logam com console.error no `.catch` de doSync, ver trechos logo abaixo deste um na função —
  // "[syncOrdensProducao] falhou"/"[syncParcelas] falhou"), o `.catch(() => 0)` de syncClientes
  // não logava NADA — uma falha de ClienteCadastro (rede, token, qualquer erro real) desaparecia
  // por completo, sem nem aparecer no log da função (Vercel), muito menos em SyncLog (Cliente não
  // tem SyncSource próprio). Corrigido pra logar como o par syncParcelas, mesmo nível de
  // visibilidade (console.error, não fatal pro resto do sync).
  it("falha de syncClientes (fetchClientes rejeita) é logada com console.error, igual syncParcelas/syncOrdensProducao", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const cdAtacado = {
      label: "cd-atacado",
      fetchArmazenadores: () => Promise.resolve([{ Id: 3, Descricao: "CD" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 3, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 }]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
      fetchFaturas: () => Promise.resolve([]),
      fetchFaturasModificadas: () => Promise.resolve([]),
      fetchClientes: () => Promise.reject(new Error("DAPIC /clientes (cd-atacado) -> 500 Internal Server Error")),
      fetchParcelas: () => Promise.resolve([]),
    } as unknown as DapicClient;
    // Achado em 2026-12-09 (mesmo incidente, fix de peso por posição): syncClientes/syncParcelas
    // (token cd-atacado) agora são pulados quando cd-atacado é a posição escolhida pra rodar
    // nesta tentativa (evita a MESMA contenção de rate limit que causou o hang real do teste
    // abaixo). Uma 2ª loja fora de cd-atacado garante que ele NÃO seja escolhido desta vez (peso
    // 2 não cabe depois de uma loja de peso 1 no cap de 2), deixando syncClientes/syncParcelas
    // livres pra rodar normalmente e este teste continuar validando o log de falha deles.
    const outraLoja = {
      label: "leblon",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Leblon" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 1, IdGradeProduto: 100, Produto: "Camisa Y", Grupo: "Camisas", QuantidadeReal: 5 }]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
      fetchFaturas: () => Promise.resolve([]),
      fetchFaturasModificadas: () => Promise.resolve([]),
      fetchClientes: () => Promise.resolve([]),
      fetchParcelas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [outraLoja, cdAtacado]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync({ silent: true });
    expect(response.status ?? 200).not.toBe(500); // não derruba o resto do sync

    const chamadasClientes = consoleErrorSpy.mock.calls.filter((c) => String(c[0]).includes("lientes"));
    expect(chamadasClientes.length).toBeGreaterThan(0);
    expect(String(chamadasClientes[0][1] ?? chamadasClientes[0][0])).toContain("500 Internal Server Error");

    consoleErrorSpy.mockRestore();
  });

  // Achado em produção real (2026-11-27, migração de conta Vercel durante Black Friday):
  // syncClientes(cd-atacado) ficou PENDURADA (fetchClientes busca histórico completo desde 2020,
  // disputando rate limit do DAPIC com a sync pesada da própria loja cd-atacado no mesmo token) —
  // sem nunca rejeitar nem resolver, consumiu os 300s inteiros de maxDuration da Vercel sozinha.
  // A função foi morta ANTES de qualquer prisma.syncLog.create() rodar, mesmo com estoque/vendas
  // já gravados com sucesso. withTimeout (120s) agora garante que uma tarefa NÃO-fatal travada
  // nunca consegue derrubar a sync inteira — vira uma falha normal (já tratada pelo .catch
  // existente), não um hang indefinido.
  it("syncClientes pendurada pra sempre (nunca resolve nem rejeita) não trava a sync inteira — withTimeout força a falha em 120s", async () => {
    vi.useFakeTimers();
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const cdAtacado = {
      label: "cd-atacado",
      fetchArmazenadores: () => Promise.resolve([{ Id: 3, Descricao: "CD" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 3, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 }]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
      fetchFaturas: () => Promise.resolve([]),
      fetchFaturasModificadas: () => Promise.resolve([]),
      // Nunca resolve nem rejeita — simula o hang real observado em produção (rate limit do DAPIC
      // retentando página após página, sem nunca lançar um erro de verdade).
      fetchClientes: () => new Promise(() => {}),
      fetchParcelas: () => Promise.resolve([]),
    } as unknown as DapicClient;
    // Mesma razão do teste anterior: uma 2ª loja garante que cd-atacado NÃO seja a posição
    // escolhida pro loop principal desta tentativa (ver peso por posição em doSync), deixando
    // syncClientes(cdAtacado) livre pra ser chamado e pendurar de verdade — testando o
    // withTimeout como rede de segurança geral, não o cenário específico (já eliminado por
    // design) de contenção entre cd-atacado e seu próprio syncClientes.
    const outraLoja = {
      label: "leblon",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Leblon" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 1, IdGradeProduto: 100, Produto: "Camisa Y", Grupo: "Camisas", QuantidadeReal: 5 }]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
      fetchFaturas: () => Promise.resolve([]),
      fetchFaturasModificadas: () => Promise.resolve([]),
      fetchClientes: () => Promise.resolve([]),
      fetchParcelas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [outraLoja, cdAtacado]);

    const { runSync } = await import("../sync-runner");
    const responsePromise = runSync({ silent: true });
    await vi.advanceTimersByTimeAsync(125_000); // stagger (poucos segundos) + os 120s do withTimeout
    const response = await responsePromise;

    expect(response.status ?? 200).not.toBe(500); // sync inteira NÃO trava/derruba por causa disso
    const stockLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "STOCK");
    expect(stockLogCall?.[0]?.data?.status).toBe("SUCCESS"); // estoque gravado normalmente, SyncLog chegou a rodar

    const chamadasClientes = consoleErrorSpy.mock.calls.filter((c) => String(c[0]).includes("lientes"));
    expect(chamadasClientes.length).toBeGreaterThan(0);
    expect(String(chamadasClientes[0][1] ?? chamadasClientes[0][0])).toContain("excedeu");

    consoleErrorSpy.mockRestore();
    vi.useRealTimers();
  });

  // [RISCO RESIDUAL DOCUMENTADO, NÃO CORRIGIDO NESTA AUDITORIA — 2026-11-25] Achado investigando
  // item 7 (falha de uma fonte não deveria contaminar outra fonte independente): dentro de
  // syncOneClient, estoque/vendas/faturas rodam em try/catch SEQUENCIAIS, não independentes entre
  // si — se "vendas" (syncVendas, /vendaspdv) falhar, a função retorna na hora (ver `return
  // falhaDeLoja(..., "vendas", ...)`) e NUNCA chega a tentar "faturas" (syncFaturas, /faturas) pro
  // mesmo cliente, mesmo sendo um endpoint diferente e totalmente independente (fetchFaturas nem é
  // chamado). O isolamento real comprovado pelos testes acima é só ENTRE LOJAS (loja A não é
  // afetada pela falha de loja B) — DENTRO da mesma loja/token, uma falha em estágio anterior
  // (estoque -> vendas -> faturas) bloqueia os estágios seguintes mesmo quando são fontes
  // logicamente independentes. Em operação normal (cron de ~10min) isso só atrasa a captura da
  // fatura pro próximo ciclo (não é perda permanente, ver janela de reconciliação), mas é uma
  // contaminação real — não documentada antes desta auditoria. NÃO corrigido aqui: separar os 3
  // estágios em try/catch verdadeiramente independentes exigiria redesenhar ResultadoLoja (hoje só
  // carrega 1 `falha` por loja) e os agregados de falhasVendas/SyncLog em doSync — mudança grande
  // demais pra aplicar sem validação extensa num motor de cron de produção real.
  it("[RISCO RESIDUAL DOCUMENTADO, NÃO CORRIGIDO] falha em 'vendas' impede 'faturas' de ser tentado pro MESMO cliente, mesmo sendo endpoint independente", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const fetchFaturasSpy = vi.fn().mockResolvedValue([]);
    const cdAtacado = {
      label: "cd-atacado",
      fetchArmazenadores: () => Promise.resolve([{ Id: 3, Descricao: "CD" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 3, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 }]),
      // "vendas" (vendaspdv) falha com um erro real — faturas, se tentado, teria dado real pra
      // sincronizar (fetchFaturasSpy devolveria [] só porque não é o foco deste teste; o ponto é
      // que ele nem chega a ser CHAMADO).
      fetchVendasPdv: () => Promise.reject(new Error("DAPIC /vendaspdv (cd-atacado) -> 500 Internal Server Error")),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
      fetchFaturas: fetchFaturasSpy,
      fetchFaturasModificadas: () => Promise.resolve([]),
      fetchClientes: () => Promise.resolve([]),
      fetchParcelas: () => Promise.resolve([{ IdParcela: 1, IdConta: 1, Status: "Aberta", DataEmissao: "2026-01-01T00:00:00", DataVencimento: "2026-02-01T00:00:00", Conta: "C", FormaPagamento: "Boleto", Pessoa: "P", Parcela: 1, Valor: 1, ValorPago: 0, ValorAberto: 1, ValorMulta: 0, ValorJuros: 0 }]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [cdAtacado]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync({ silent: true });
    const body = await response.json();

    // Comportamento ATUAL: a falha de "vendas" aparece isolada...
    expect(body.falhasParciais.some((f: string) => f.includes("cd-atacado") && f.includes("vendas"))).toBe(true);
    // ...mas "faturas" nunca chega a ser tentado pro mesmo cliente nesta rodada, mesmo sendo um
    // endpoint independente de /vendaspdv.
    expect(fetchFaturasSpy).not.toHaveBeenCalled();
  });

  // Cenário pedido explicitamente: falha durante a PERSISTÊNCIA (não na busca da API) — a API
  // devolve dado real, mas o upsert em si falha (ex: conexão com o Neon caiu no meio do lote).
  it("API de estoque devolve dado real, mas a persistência (upsert) falha -> continua caindo em falhaDeLoja('estoque'), nunca mascarado como sucesso", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));
    // A 1ª chamada real a $executeRaw em todo runSync() é o advisory lock de acquireSyncLock
    // (`SELECT pg_advisory_xact_lock(...)`, sync-runner.ts:1438) — não tem nada a ver com estoque.
    // Deixa ela passar normal e só a 2ª chamada (o upsert de StockSnapshot da loja única deste
    // teste) falha. Descoberto depurando um falso-negativo: sem isso, o mock "consumia" o lock em
    // vez do upsert, e o teste falhava com um erro não relacionado, uncaught, antes de qualquer
    // lógica de sync rodar.
    executeRaw.mockResolvedValueOnce(undefined); // advisory lock
    executeRaw.mockImplementationOnce(async () => {
      throw new Error("Neon: conexão perdida no meio do lote");
    });

    const client = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([
          { IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 },
        ]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [client]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync({ silent: true });
    const body = await response.json();

    expect(body.falhasParciais.some((f: string) => f.includes("loja-a") && f.includes("estoque"))).toBe(true);
    const stockLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "STOCK");
    expect(stockLogCall?.[0]?.data?.status).toBe("FAILED");
    // Nunca "SUCCESS" com um número que na verdade não foi persistido.
    expect(stockLogCall?.[0]?.data?.status).not.toBe("SUCCESS");
  });
});

// Achado na auditoria de falsos sucessos de 2026-11-12/13: diferente de STOCK/SALES/RETURNS/
// GIFTS (que checam falhasEstoque/falhasVendas antes de decidir o status), o SyncLog(source=
// "PRODUCTION") gravava "SUCCESS" incondicionalmente — o `.catch` de syncOrdensProducao engolia
// qualquer erro real da API e devolvia só `0`, indistinguível de "matriz não configurada" ou
// "zero ordens de produção de verdade no período" (ambos legítimos). Corrigido pra propagar
// {ok, count} através do catch, e o SyncLog agora reflete a falha real.
describe("SyncLog(source=\"PRODUCTION\") reflete falha real, não SUCCESS incondicional", () => {
  it("syncOrdensProducao falha na API da matriz -> SyncLog(PRODUCTION) sai FAILED, não SUCCESS", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const clientA = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () => Promise.resolve([]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    const matrizClient = {
      label: "matriz",
      // Simula a API da matriz fora do ar — diferente de "matriz não configurada" (client
      // undefined, já tratado como 0 legítimo em syncOrdensProducao: `if (!client) return 0`).
      fetchOrdensProducaoProdutos: () => Promise.reject(new Error("DAPIC: matriz indisponível (503)")),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [clientA, matrizClient]);

    const { runSync } = await import("../sync-runner");
    await runSync({ silent: true });

    const productionLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "PRODUCTION");
    expect(productionLogCall?.[0]?.data?.status).toBe("FAILED");
    expect(productionLogCall?.[0]?.data?.message).toContain("matriz indisponível");
  });

  it("matriz não configurada (client ausente) -> SyncLog(PRODUCTION) continua SUCCESS com 0 (comportamento legítimo preservado)", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const clientA = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () => Promise.resolve([]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    // Sem client "matriz" na lista — mesmo cenário de dev (token da matriz não configurado).
    createDapicClientsMock.mockImplementationOnce(() => [clientA]);

    const { runSync } = await import("../sync-runner");
    await runSync({ silent: true });

    const productionLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "PRODUCTION");
    expect(productionLogCall?.[0]?.data?.status).toBe("SUCCESS");
    expect(productionLogCall?.[0]?.data?.recordsSynced).toBe(0);
  });

  // Fase de validação (docs/validacao-prs-falsos-sucessos-2026-11-12.md), cenários pedidos
  // explicitamente que ainda não tinham teste dedicado.
  it("matriz configurada, API devolve ordens reais -> SyncLog(PRODUCTION) SUCCESS com count > 0 (caminho feliz, nunca testado explicitamente antes)", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const clientA = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 }]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    const matrizClient = {
      label: "matriz",
      fetchOrdensProducaoProdutos: () =>
        Promise.resolve([
          {
            IdOrdemProducao: 1,
            IdGradeProduto: 900,
            OrdemProducao: "OP-1",
            Referencia: "REF-1",
            Produto: "Camisa Y",
            Cor: null,
            Tamanho: "M",
            Grupo: "Camisas",
            Marca: null,
            Colecao: null,
            Quantidade: 50,
            QuantidadeOriginal: 50,
            Status: "Em produção",
            DataFinalizacaoProducao: null,
            DataEntradaCelula: null,
          },
        ]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [clientA, matrizClient]);

    const { runSync } = await import("../sync-runner");
    await runSync({ silent: true });

    const productionLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "PRODUCTION");
    expect(productionLogCall?.[0]?.data?.status).toBe("SUCCESS");
    expect(productionLogCall?.[0]?.data?.recordsSynced).toBe(1);
  });

  it("matriz configurada, API devolve resposta inválida (linha sem IdGradeProduto em todas) -> 0 ordens processadas, SUCCESS (zero legítimo, não erro)", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const clientA = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 }]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    const matrizClient = {
      label: "matriz",
      // "Resposta inválida": IdGradeProduto null em toda linha — syncOrdensProducao já filtra
      // isso de propósito (`linhas.filter(l => l.IdGradeProduto != null)`), então o resultado é
      // 0 processado SEM lançar — comportamento correto e já existente, só não tinha teste
      // explícito pra esse shape de resposta especificamente.
      fetchOrdensProducaoProdutos: () =>
        Promise.resolve([
          { IdOrdemProducao: 1, IdGradeProduto: null, OrdemProducao: "OP-1", Referencia: "REF-1", Produto: "?", Grupo: "?", Quantidade: 0, QuantidadeOriginal: 0, Status: "?" },
        ]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [clientA, matrizClient]);

    const { runSync } = await import("../sync-runner");
    await runSync({ silent: true });

    const productionLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "PRODUCTION");
    expect(productionLogCall?.[0]?.data?.status).toBe("SUCCESS");
    expect(productionLogCall?.[0]?.data?.recordsSynced).toBe(0);
  });

  it("matriz configurada, API devolve ordem real, mas a persistência (upsert) falha -> SyncLog(PRODUCTION) sai FAILED", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));
    // A 1ª chamada real a $executeRaw em todo runSync() é o advisory lock de acquireSyncLock
    // (sync-runner.ts:1438) — não tem nada a ver com ordem de produção. Deixa ela passar normal
    // e só a 2ª (o upsert de ProductionOrder) falha (mesmo achado de depuração do PR #81).
    executeRaw.mockResolvedValueOnce(undefined); // advisory lock
    executeRaw.mockImplementationOnce(async () => {
      throw new Error("Neon: conexão perdida no meio do lote (ProductionOrder)");
    });

    const clientA = {
      label: "loja-a",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Loja A" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 }]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    const matrizClient = {
      label: "matriz",
      fetchOrdensProducaoProdutos: () =>
        Promise.resolve([
          {
            IdOrdemProducao: 1,
            IdGradeProduto: 900,
            OrdemProducao: "OP-1",
            Referencia: "REF-1",
            Produto: "Camisa Y",
            Cor: null,
            Tamanho: "M",
            Grupo: "Camisas",
            Marca: null,
            Colecao: null,
            Quantidade: 50,
            QuantidadeOriginal: 50,
            Status: "Em produção",
            DataFinalizacaoProducao: null,
            DataEntradaCelula: null,
          },
        ]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [clientA, matrizClient]);

    const { runSync } = await import("../sync-runner");
    await runSync({ silent: true });

    const productionLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "PRODUCTION");
    expect(productionLogCall?.[0]?.data?.status).toBe("FAILED");
    expect(productionLogCall?.[0]?.data?.message).toContain("conexão perdida");
  });
});

// Missão Black Friday (2026-11, continuação) — fecha a lacuna já documentada no relatório
// anterior (achado #3): Meta Ads/GA4 agora têm SyncSource próprio (META_ADS/GA4, ver
// prisma/schema.prisma) e analytics-site/page.tsx grava um SyncLog por fonte a cada carregamento
// real da aba. getSyncStatusDetalhado() precisa ler esse SyncLog de verdade, não mais devolver o
// placeholder `rastreiaErro: false` fixo de antes.
describe("getSyncStatusDetalhado — Meta Ads/GA4 usam SyncLog de verdade (não mais placeholder)", () => {
  it("META_ADS com último SyncLog FAILED -> status/message refletem a falha real, não um placeholder fixo", async () => {
    syncLogFindFirst.mockImplementation(({ where }: { where: { source: string } }) => {
      if (where.source === "META_ADS") {
        return Promise.resolve({
          status: "FAILED",
          finishedAt: new Date("2026-11-05T09:00:00.000Z"),
          recordsSynced: 0,
          message: "Meta Ads API: token expirado",
        });
      }
      return Promise.resolve(null);
    });

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();

    expect(detalhado.metaAds).toEqual(
      expect.objectContaining({
        source: "META_ADS",
        status: "FAILED",
        message: "Meta Ads API: token expirado",
        finishedAt: "2026-11-05T09:00:00.000Z",
      })
    );
  });

  it("GA4 com último SyncLog SUCCESS -> status SUCCESS refletido (antes era sempre rastreiaErro:false, nunca refletia sucesso nem falha de verdade)", async () => {
    syncLogFindFirst.mockImplementation(({ where }: { where: { source: string } }) => {
      if (where.source === "GA4") {
        return Promise.resolve({ status: "SUCCESS", finishedAt: new Date("2026-11-05T09:30:00.000Z"), recordsSynced: 30, message: null });
      }
      return Promise.resolve(null);
    });

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();

    expect(detalhado.ga4).toEqual(
      expect.objectContaining({ source: "GA4", status: "SUCCESS", recordsSynced: 30, ultimaAtualizacaoCache: null })
    );
  });

  it("nenhum SyncLog ainda pra META_ADS/GA4 (aba Analytics nunca foi aberta) -> status null, não erro", async () => {
    syncLogFindFirst.mockResolvedValue(null);

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();

    expect(detalhado.metaAds.status).toBeNull();
    expect(detalhado.ga4.status).toBeNull();
  });

  it("metaAds.ultimaAtualizacaoCache continua vindo do PriceCatalogCache (frescor de foto/status, ortogonal ao SyncLog de insight)", async () => {
    syncLogFindFirst.mockResolvedValue(null);
    priceCatalogCacheFindFirst.mockResolvedValue({ updatedAt: new Date("2026-11-04T08:00:00.000Z") });

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();

    expect(detalhado.metaAds.ultimaAtualizacaoCache).toBe("2026-11-04T08:00:00.000Z");
    expect(detalhado.ga4.ultimaAtualizacaoCache).toBeNull(); // GA4 nunca teve cache de dado equivalente
  });
});

// Resgate da feature "status detalhado no header" (worktree órfão agent-af55e6056fe53e292,
// auditoria 2026-11-14 — nunca chegou a abrir PR, base >60 commits atrás). statusVisual/
// ultimaAtualizacaoReal/duracaoMs são o que faltava pra UI distinguir "estoque atualizado" de
// "estoque com a última tentativa com sucesso há 3 dias" sem inventar nenhum dado novo — só
// reclassifica o que o SyncLog já tinha.
describe("getSyncStatusDetalhado — statusVisual/ultimaAtualizacaoReal/duracaoMs (resgate do worktree órfão)", () => {
  function mockSyncLogPorFonte(
    porFonte: Record<string, { ultimo?: { status: "SUCCESS" | "FAILED"; startedAt: Date; finishedAt: Date; recordsSynced?: number; message?: string | null }; ultimaSucesso?: { finishedAt: Date } }>
  ) {
    syncLogFindFirst.mockImplementation(({ where }: { where: { source: string; status?: string } }) => {
      const entry = porFonte[where.source];
      if (!entry) return Promise.resolve(null);
      if (where.status === "SUCCESS") {
        return Promise.resolve(entry.ultimaSucesso ? { finishedAt: entry.ultimaSucesso.finishedAt } : null);
      }
      return Promise.resolve(
        entry.ultimo
          ? {
              status: entry.ultimo.status,
              startedAt: entry.ultimo.startedAt,
              finishedAt: entry.ultimo.finishedAt,
              recordsSynced: entry.ultimo.recordsSynced ?? 0,
              message: entry.ultimo.message ?? null,
            }
          : null
      );
    });
  }

  it("última tentativa FAILED mas havia um SUCCESS antes -> statusVisual 'erro', ultimaAtualizacaoReal é o SUCCESS antigo (nunca a tentativa falha)", async () => {
    const sucessoAntigo = new Date(Date.now() - 25 * 60_000);
    mockSyncLogPorFonte({
      SALES: {
        ultimo: { status: "FAILED", startedAt: new Date(Date.now() - 60_000), finishedAt: new Date(Date.now() - 55_000), message: "DAPIC 500" },
        ultimaSucesso: { finishedAt: sucessoAntigo },
      },
    });

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();
    const sales = detalhado.dapic.find((d) => d.source === "SALES")!;

    expect(sales.statusVisual).toBe("erro");
    expect(sales.ultimaAtualizacaoReal).toBe(sucessoAntigo.toISOString());
    expect(sales.message).toBe("DAPIC 500");
  });

  it("última tentativa SUCCESS há 25min (> 2x 10min) -> statusVisual 'atrasado'", async () => {
    const finishedAt = new Date(Date.now() - 25 * 60_000);
    const startedAt = new Date(finishedAt.getTime() - 5_000);
    mockSyncLogPorFonte({
      STOCK: { ultimo: { status: "SUCCESS", startedAt, finishedAt }, ultimaSucesso: { finishedAt } },
    });

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();
    const stock = detalhado.dapic.find((d) => d.source === "STOCK")!;

    expect(stock.statusVisual).toBe("atrasado");
    expect(stock.duracaoMs).toBe(5_000);
  });

  it("última tentativa SUCCESS há 5min (dentro do limiar de 20min) -> statusVisual 'atualizado'", async () => {
    const finishedAt = new Date(Date.now() - 5 * 60_000);
    const startedAt = new Date(finishedAt.getTime() - 3_000);
    mockSyncLogPorFonte({
      RETURNS: { ultimo: { status: "SUCCESS", startedAt, finishedAt }, ultimaSucesso: { finishedAt } },
    });

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();
    const returns = detalhado.dapic.find((d) => d.source === "RETURNS")!;

    expect(returns.statusVisual).toBe("atualizado");
    expect(returns.duracaoMs).toBe(3_000);
  });

  it("nunca teve um SyncLog SUCCESS -> statusVisual 'sem_dados', mesmo sem nenhuma tentativa registrada", async () => {
    syncLogFindFirst.mockResolvedValue(null);

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();

    for (const fonte of detalhado.dapic) {
      expect(fonte.statusVisual).toBe("sem_dados");
      expect(fonte.ultimaAtualizacaoReal).toBeNull();
      expect(fonte.duracaoMs).toBeNull();
    }
  });

  it("SyncLock 'sync' ativo (não travado) -> statusVisual 'executando' pras 5 fontes DAPIC, mesmo uma com última tentativa FAILED (executando tem prioridade sobre erro)", async () => {
    const finishedAt = new Date(Date.now() - 25 * 60_000);
    mockSyncLogPorFonte({
      SALES: { ultimo: { status: "FAILED", startedAt: finishedAt, finishedAt } },
      STOCK: { ultimo: { status: "SUCCESS", startedAt: finishedAt, finishedAt }, ultimaSucesso: { finishedAt } },
    });
    syncLockFindUnique.mockImplementation(({ where }: { where: { id: string } }) =>
      where.id === "sync" ? Promise.resolve({ startedAt: new Date(), finishedAt: null }) : Promise.resolve(null)
    );

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();

    expect(detalhado.locks.sync).toBe(true);
    for (const fonte of detalhado.dapic) {
      expect(fonte.statusVisual).toBe("executando");
    }
  });

  it("Meta Ads/GA4: FAILED -> 'erro', null -> 'sem_dados', SUCCESS -> 'atualizado' — nunca 'atrasado' nem 'executando' (sem cadência/lock conhecidos)", async () => {
    const velhoDemaisPraDapic = new Date(Date.now() - 48 * 60 * 60_000); // 48h — seria "atrasado" se fosse DAPIC
    syncLogFindFirst.mockImplementation(({ where }: { where: { source: string; status?: string } }) => {
      if (where.source === "META_ADS" && where.status !== "SUCCESS") {
        return Promise.resolve({ status: "FAILED", startedAt: velhoDemaisPraDapic, finishedAt: velhoDemaisPraDapic, recordsSynced: 0, message: "token expirado" });
      }
      if (where.source === "GA4" && where.status === "SUCCESS") {
        return Promise.resolve({ finishedAt: velhoDemaisPraDapic });
      }
      if (where.source === "GA4") {
        return Promise.resolve({ status: "SUCCESS", startedAt: velhoDemaisPraDapic, finishedAt: velhoDemaisPraDapic, recordsSynced: 10, message: null });
      }
      return Promise.resolve(null);
    });

    const { getSyncStatusDetalhado } = await import("../sync-runner");
    const detalhado = await getSyncStatusDetalhado();

    expect(detalhado.metaAds.statusVisual).toBe("erro");
    expect(detalhado.ga4.statusVisual).toBe("atualizado"); // 48h de idade, mas sem limiar aplicável — não é "atrasado"
  });
});

// Achado real (2026-11-24, caso Shopify #12191/Felipe Haddad): fatura criada dentro da janela
// normal de 1 dia mas que só fecha (Status "Fechado") alguns dias depois nunca era capturada — o
// sync normal filtra por DataFechamento dentro de uma janela de 1 dia que nunca é revisitada.
// syncFaturas agora busca também por FiltrarPor=Modificacao (fetchFaturasModificadas) numa janela
// mais larga e mescla com a lista normal, sem duplicar por Id.
describe("syncFaturas — fecha a janela de fatura 'Aberta no dia, Fechada depois' (mesma classe de bug do cancelamento)", () => {
  function produtoFixture(idGradeProduto: number): import("@/lib/connectors/dapic").DapicFaturaProduto {
    return {
      IdProduto: idGradeProduto,
      Grupo: "Camisetas",
      Marca: null,
      Colecao: null,
      Id: idGradeProduto,
      IdGradeProduto: idGradeProduto,
      Produto: "REF123 - Ultra Light Treko",
      Cor: "Preto",
      Tamanho: "40",
      Tipo: "Venda",
      Quantidade: 1,
      Valores: { ValorUnitario: 269.1, ValorTotal: 269.1, ValorDesconto: 0, ValorAcrescimo: 0, ValorFrete: 0 },
    };
  }

  function faturaFixture(id: number, status: string): import("@/lib/connectors/dapic").DapicFatura {
    return {
      Status: status,
      Id: id,
      Codigo: `F${id}`,
      CodigoExterno: null,
      DataCadastro: "2026-11-10T10:00:00",
      DataEmissao: "2026-11-10T10:00:00",
      DataFechamento: status === "Fechado" ? "2026-11-14T10:00:00" : null,
      DataModificacao: "2026-11-14T10:00:00",
      IdCliente: 999,
      Cliente: "Felipe Haddad",
      ClienteFantasia: null,
      ValorLiquido: 269.1,
      Cidade: null,
      Estado: null,
      Empresa: "Site",
    };
  }

  it("fatura que só existe na lista 'Modificada' (fechou fora da janela de 1 dia) é processada — era o caso real que sumia", async () => {
    const fetchFaturaProdutos = vi.fn((id: number) => Promise.resolve([produtoFixture(id)]));
    const fetchFaturaDetalhe = vi.fn().mockResolvedValue(null);
    const client = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([]), // nada "Fechado" dentro da janela normal de 1 dia
      fetchFaturasModificadas: vi.fn().mockResolvedValue([faturaFixture(12191, "Fechado")]),
      fetchFaturaProdutos,
      fetchFaturaDetalhe,
    } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(fetchFaturaProdutos).toHaveBeenCalledTimes(1);
    expect(fetchFaturaProdutos).toHaveBeenCalledWith(12191);
    expect(resultado.vendas).toBe(1);
  });

  it("fatura presente nas duas listas (janela normal + modificada) é processada só 1 vez — nunca duplica", async () => {
    const fetchFaturaProdutos = vi.fn((id: number) => Promise.resolve([produtoFixture(id)]));
    const client = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([faturaFixture(500, "Fechado")]),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([faturaFixture(500, "Fechado")]),
      fetchFaturaProdutos,
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(fetchFaturaProdutos).toHaveBeenCalledTimes(1);
    expect(resultado.vendas).toBe(1);
  });

  it("fatura ainda 'Aberta' na lista modificada continua sendo ignorada (só Status Fechado vira venda)", async () => {
    const fetchFaturaProdutos = vi.fn((id: number) => Promise.resolve([produtoFixture(id)]));
    const client = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([]),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([faturaFixture(777, "Aberto")]),
      fetchFaturaProdutos,
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(fetchFaturaProdutos).not.toHaveBeenCalled();
    expect(resultado.vendas).toBe(0);
  });

  // Incidente real (2026-11-26): sync preso 15h+, lock reaberto a cada 6min sem nunca completar
  // (timeout de 300s da Vercel). Causa raiz: busca de produtos+detalhe por fatura era sequencial
  // (1 de cada vez), e desde o PR #121 o volume de faturas por janela cresceu bastante (até
  // RECONCILIACAO_DIAS=7 dias, volume de Black Friday sustentado). Prova que agora roda em
  // paralelo (concorrência real), não mais 1 fatura de cada vez.
  it("busca produtos/detalhe de várias faturas em paralelo, não 1 por vez (regressão do incidente de 15h+ travado)", async () => {
    let emVoo = 0;
    let maxEmVoo = 0;
    const fetchFaturaProdutos = vi.fn(async (id: number) => {
      emVoo++;
      maxEmVoo = Math.max(maxEmVoo, emVoo);
      await new Promise((r) => setTimeout(r, 10));
      emVoo--;
      return [produtoFixture(id)];
    });
    const faturas = Array.from({ length: 20 }, (_, i) => faturaFixture(1000 + i, "Fechado"));
    const client = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue(faturas),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([]),
      fetchFaturaProdutos,
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(fetchFaturaProdutos).toHaveBeenCalledTimes(20);
    expect(maxEmVoo).toBeGreaterThan(1);
  });
});

// Fase 0 de instrumentação passiva (2026-12-11, pedido do Rodrigo) — grava o DataModificacao real
// da fatura em Sale/Gift.dataModificacaoDapic, SEM pular nenhuma consulta, SEM cache, SEM mudar
// nenhum comportamento de sync (ver comentário em parseDataModificacaoDapicSegura/schema.prisma).
// Os 7 cenários abaixo são os pedidos explicitamente pelo Rodrigo antes de autorizar a Fase 1.
describe("Fase 0 — instrumentação passiva de DataModificacao (Sale/Gift.dataModificacaoDapic)", () => {
  function produtoFixture(idGradeProduto: number): import("@/lib/connectors/dapic").DapicFaturaProduto {
    return {
      IdProduto: idGradeProduto,
      Grupo: "Camisetas",
      Marca: null,
      Colecao: null,
      Id: idGradeProduto,
      IdGradeProduto: idGradeProduto,
      Produto: "REF123 - Ultra Light Treko",
      Cor: "Preto",
      Tamanho: "40",
      Tipo: "Venda",
      Quantidade: 1,
      Valores: { ValorUnitario: 269.1, ValorTotal: 269.1, ValorDesconto: 0, ValorAcrescimo: 0, ValorFrete: 0 },
    };
  }

  function faturaFixture(id: number, dataModificacao: string | null): import("@/lib/connectors/dapic").DapicFatura {
    return {
      Status: "Fechado",
      Id: id,
      Codigo: `F${id}`,
      CodigoExterno: null,
      DataCadastro: "2026-11-10T10:00:00",
      DataEmissao: "2026-11-10T10:00:00",
      DataFechamento: "2026-11-14T10:00:00",
      // Tipado como string obrigatório em DapicFatura, mas o teste 2 força null/vazio em
      // runtime pra provar que o código se defende mesmo quando a API real não respeita o tipo.
      DataModificacao: dataModificacao as unknown as string,
      IdCliente: 999,
      Cliente: "Felipe Haddad",
      ClienteFantasia: null,
      ValorLiquido: 269.1,
      Cidade: null,
      Estado: null,
      Empresa: "Site",
    };
  }

  // Cenário 1 — fatura com DataModificacao preenchida.
  it("1. fatura com DataModificacao preenchida -> Sale.dataModificacaoDapic grava a data real recebida", async () => {
    const client = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([faturaFixture(1, "2026-12-01T10:00:00")]),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve([produtoFixture(id)])),
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(executeRaw).toHaveBeenCalledTimes(1);
    const valores = executeRaw.mock.calls[0][1] as unknown as { values: unknown[] };
    const dataGravada = valores.values[valores.values.length - 1] as Date;
    expect(dataGravada).toBeInstanceOf(Date);
    expect(dataGravada.toISOString().slice(0, 10)).toBe("2026-12-01");
  });

  // Cenário 2 — fatura sem DataModificacao (API não manda o campo, apesar do tipo dizer que é
  // sempre string) -> grava null, nunca lança exceção, nunca inventa uma data.
  it("2. fatura sem DataModificacao -> grava null (nunca lança, nunca inventa data)", async () => {
    const client = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([faturaFixture(2, null)]),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve([produtoFixture(id)])),
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(resultado.vendas).toBe(1); // a venda em si é gravada normalmente, comportamento inalterado
    const valores = executeRaw.mock.calls[0][1] as unknown as { values: unknown[] };
    expect(valores.values[valores.values.length - 1]).toBeNull();
  });

  // Cenário 3 — fatura com DataModificacao diferente da vez anterior (mudou de verdade) -> o
  // valor capturado reflete o novo dado, não o antigo (pré-condição pra qualquer decisão futura
  // de "mudou -> não pode pular").
  it("3. DataModificacao diferente entre 2 processamentos da mesma fatura -> captura o valor NOVO", async () => {
    const { syncFaturas } = await import("../sync-runner");

    const clientV1 = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([faturaFixture(3, "2026-12-01T10:00:00")]),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve([produtoFixture(id)])),
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;
    await syncFaturas(clientV1, "store-cd", null, 1, new Map());
    const valoresV1 = executeRaw.mock.calls[0][1] as unknown as { values: unknown[] };
    const dataV1 = valoresV1.values[valoresV1.values.length - 1] as Date;

    executeRaw.mockClear();

    const clientV2 = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([faturaFixture(3, "2026-12-05T18:30:00")]),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve([produtoFixture(id)])),
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;
    await syncFaturas(clientV2, "store-cd", null, 1, new Map());
    const valoresV2 = executeRaw.mock.calls[0][1] as unknown as { values: unknown[] };
    const dataV2 = valoresV2.values[valoresV2.values.length - 1] as Date;

    expect(dataV1.getTime()).not.toBe(dataV2.getTime());
    expect(dataV2.toISOString().slice(0, 10)).toBe("2026-12-05");
  });

  // Cenário 4 — campo NULL recebido DEPOIS de já ter um valor válido gravado -> o upsert usa
  // COALESCE (nunca sobrescreve um dado bom com null). Testado no nível SQL (estrutura da
  // instrução), já que o mock de $executeRaw não simula o estado real do Postgres — o COALESCE em
  // si é semântica padrão e bem estabelecida do Postgres, não lógica custom deste projeto.
  it("4. upsert usa COALESCE em dataModificacaoDapic -> nunca sobrescreve valor válido com null recebido depois", async () => {
    const { upsertSalesComVendedorAtualizavel } = await import("../sync-runner");
    await upsertSalesComVendedorAtualizavel([
      {
        storeId: "s1",
        cod: "C1",
        produto: "P1",
        grupo: "G1",
        quantidade: 1,
        valorTotalLiquido: 10,
        saleDate: new Date(),
        dapicVendaId: 1,
        itemIndex: 0,
        dataModificacaoDapic: null,
      },
    ]);
    const templateStrings = (executeRaw.mock.calls[0][0] as string[]).join(" ");
    expect(templateStrings).toContain('COALESCE(EXCLUDED."dataModificacaoDapic", "Sale"."dataModificacaoDapic")');
  });

  // Cenário 5 — reprocessamento da mesma fatura (idempotência) não quebra nem duplica.
  it("5. reprocessar a mesma fatura 2x não lança erro e grava normalmente nas 2 vezes", async () => {
    const client = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([faturaFixture(5, "2026-12-01T10:00:00")]),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve([produtoFixture(id)])),
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    await expect(syncFaturas(client, "store-cd", null, 1, new Map())).resolves.toBeTruthy();
    executeRaw.mockClear();
    await expect(syncFaturas(client, "store-cd", null, 1, new Map())).resolves.toBeTruthy();
    expect(executeRaw).toHaveBeenCalledTimes(1);
  });

  // Cenário 6 — falha ao processar o valor de DataModificacao (string inválida, não parseável)
  // nunca derruba a sincronização real — a venda continua sendo gravada, só o campo novo fica
  // null, com aviso no log (não verificado aqui, só o comportamento observável).
  it("6. DataModificacao com valor inválido/não-parseável -> sync continua normal, campo grava null", async () => {
    const client = {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue([faturaFixture(6, "isso-não-é-uma-data")]),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve([produtoFixture(id)])),
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await expect(syncFaturas(client, "store-cd", null, 1, new Map())).resolves.toBeTruthy();
    const resultadoReal = await syncFaturas(client, "store-cd", null, 1, new Map());
    expect(resultadoReal.vendas).toBe(1);
    const valores = executeRaw.mock.calls[executeRaw.mock.calls.length - 1][1] as unknown as { values: unknown[] };
    expect(valores.values[valores.values.length - 1]).toBeNull();
  });

  // Cenário 7 — compatibilidade com o fluxo de cancelamentos: reconciliarCancelamentosFaturas
  // nunca tocou e continua sem tocar em dataModificacaoDapic (só status/canceladaEm) — a
  // instrumentação não interfere na reconciliação já existente.
  it("7. reconciliarCancelamentosFaturas continua marcando cancelamento normalmente, sem tocar em dataModificacaoDapic", async () => {
    const faturaCancelada: import("@/lib/connectors/dapic").DapicFatura = {
      ...faturaFixture(7, "2026-12-01T10:00:00"),
      Status: "Cancelado",
    };
    const client = {
      label: "cd-atacado",
      fetchFaturasModificadas: vi.fn().mockResolvedValue([faturaCancelada]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve([produtoFixture(id)])),
    } as unknown as DapicClient;
    saleUpdateMany.mockResolvedValue({ count: 1 });

    const { reconciliarCancelamentosFaturas } = await import("../sync-runner");
    const resultado = await reconciliarCancelamentosFaturas(client, "store-cd", null);

    expect(resultado.saleUpdates).toBe(1);
    const chamada = saleUpdateMany.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(chamada.data).toEqual({ status: "Cancelada", canceladaEm: expect.any(Date) });
    expect(chamada.data).not.toHaveProperty("dataModificacaoDapic");
  });
});

// Fase 1 do cache de reconciliação de faturas (2026-12-22, autorizada pelo Rodrigo depois do
// incidente de 6 dias travado + validação em produção do circuit breaker — ver dapic.ts). Usa o
// dataModificacaoDapic que a Fase 0 (acima) já captura pra pular fetchFaturaProdutos/
// fetchFaturaDetalhe (as 2 chamadas caras que martelam o rate-limit da DAPIC) quando a fatura
// comprovadamente não mudou desde a última vez.
describe("Fase 1 — cache de reconciliação de faturas (pula fetchFaturaProdutos/fetchFaturaDetalhe quando DataModificacao não mudou)", () => {
  function produtoVendaFixture(idGradeProduto: number): import("@/lib/connectors/dapic").DapicFaturaProduto {
    return {
      IdProduto: idGradeProduto,
      Grupo: "Camisetas",
      Marca: null,
      Colecao: null,
      Id: idGradeProduto,
      IdGradeProduto: idGradeProduto,
      Produto: "REF123 - Ultra Light Treko",
      Cor: "Preto",
      Tamanho: "40",
      Tipo: "Venda",
      Quantidade: 1,
      Valores: { ValorUnitario: 269.1, ValorTotal: 269.1, ValorDesconto: 0, ValorAcrescimo: 0, ValorFrete: 0 },
    };
  }

  function produtoBrindeFixture(idGradeProduto: number): import("@/lib/connectors/dapic").DapicFaturaProduto {
    return { ...produtoVendaFixture(idGradeProduto), Tipo: "Brinde" };
  }

  function faturaFixture(id: number, dataModificacao: string | null): import("@/lib/connectors/dapic").DapicFatura {
    return {
      Status: "Fechado",
      Id: id,
      Codigo: `F${id}`,
      CodigoExterno: null,
      DataCadastro: "2026-12-10T10:00:00",
      DataEmissao: "2026-12-10T10:00:00",
      DataFechamento: "2026-12-14T10:00:00",
      DataModificacao: dataModificacao as unknown as string,
      IdCliente: 999,
      Cliente: "Felipe Haddad",
      ClienteFantasia: null,
      ValorLiquido: 269.1,
      Cidade: null,
      Estado: null,
      Empresa: "Site",
    };
  }

  // saleFindMany é chamado 2x dentro de 1 syncFaturas com fatura nova: 1x pelo cache-check da
  // Fase 1 (select inclui dataModificacaoDapic) e 1x por upsertSalesComVendedorAtualizavel (select
  // inclui vendedor, pra "vendedor antigo") — distingue pelo select pra nunca misturar as duas
  // respostas (sem isso, um mock único serviria errado pra uma das duas chamadas).
  function mockSaleCache(cacheRows: { dapicVendaId: number; dataModificacaoDapic: Date | null }[]) {
    saleFindMany.mockImplementation(({ select }: { select?: Record<string, boolean> }) => {
      if (select && "dataModificacaoDapic" in select) return Promise.resolve(cacheRows);
      return Promise.resolve([]); // lookup de "vendedor antigo" — sem histórico, não é o foco destes testes
    });
  }

  function clientFixture(faturas: ReturnType<typeof faturaFixture>[], produtosPorFaturaId: Map<number, ReturnType<typeof produtoVendaFixture>[]>) {
    return {
      label: "cd-atacado",
      fetchFaturas: vi.fn().mockResolvedValue(faturas),
      fetchFaturasModificadas: vi.fn().mockResolvedValue([]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve(produtosPorFaturaId.get(id) ?? [])),
      fetchFaturaDetalhe: vi.fn().mockResolvedValue(null),
    } as unknown as DapicClient;
  }

  it("fatura nunca vista antes (cache vazio) -> busca produtos/detalhe normalmente, não pula", async () => {
    const client = clientFixture([faturaFixture(101, "2026-12-14T09:00:00")], new Map([[101, [produtoVendaFixture(1)]]]));
    // saleFindMany/giftFindMany já voltam [] por padrão (beforeEach) — cache miss

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(client.fetchFaturaProdutos).toHaveBeenCalledWith(101);
    expect(client.fetchFaturaDetalhe).toHaveBeenCalledWith(101);
    expect(resultado.vendas).toBe(1);
  });

  it("fatura vista antes com dataModificacaoDapic IGUAL ao da listagem atual -> pula (não busca produtos/detalhe), não reescreve nada", async () => {
    const dataIgual = new Date("2026-12-14T09:00:00-03:00");
    const client = clientFixture([faturaFixture(102, "2026-12-14T09:00:00")], new Map([[102, [produtoVendaFixture(1)]]]));
    mockSaleCache([{ dapicVendaId: 102, dataModificacaoDapic: dataIgual }]);

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(client.fetchFaturaProdutos).not.toHaveBeenCalled();
    expect(client.fetchFaturaDetalhe).not.toHaveBeenCalled();
    expect(resultado.vendas).toBe(0); // nada novo processado — o que já está no banco continua intacto
    expect(executeRaw).not.toHaveBeenCalled(); // upsertSalesComVendedorAtualizavel/Gifts nem chegam a rodar (saleData/giftData vazios)
  });

  it("fatura vista antes com dataModificacaoDapic DIFERENTE (mudou de verdade) -> busca de novo, não pula", async () => {
    const dataAntiga = new Date("2026-12-10T09:00:00-03:00");
    const client = clientFixture([faturaFixture(103, "2026-12-14T09:00:00")], new Map([[103, [produtoVendaFixture(1)]]]));
    mockSaleCache([{ dapicVendaId: 103, dataModificacaoDapic: dataAntiga }]);

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(client.fetchFaturaProdutos).toHaveBeenCalledWith(103);
    expect(resultado.vendas).toBe(1);
  });

  it("dataModificacaoDapic já gravado é null (Fase 0 nunca recebeu essa data pra essa fatura) -> sempre busca de novo, nunca assume 'inalterado' por omissão", async () => {
    const client = clientFixture([faturaFixture(104, "2026-12-14T09:00:00")], new Map([[104, [produtoVendaFixture(1)]]]));
    mockSaleCache([{ dapicVendaId: 104, dataModificacaoDapic: null }]);

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(client.fetchFaturaProdutos).toHaveBeenCalledWith(104);
    expect(resultado.vendas).toBe(1);
  });

  it("DataModificacao da listagem ATUAL vem ausente/inválida -> sempre busca de novo, mesmo com cache preenchido", async () => {
    const dataGravada = new Date("2026-12-14T09:00:00-03:00");
    // Listagem atual sem DataModificacao -> parseDataModificacaoDapicSegura retorna null ("não sei", nunca "igual")
    const client = clientFixture([faturaFixture(105, null)], new Map([[105, [produtoVendaFixture(1)]]]));
    mockSaleCache([{ dapicVendaId: 105, dataModificacaoDapic: dataGravada }]);

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(client.fetchFaturaProdutos).toHaveBeenCalledWith(105);
    expect(resultado.vendas).toBe(1);
  });

  it("lote misto (1 pulada via cache + 1 buscada de novo) -> cada fatura tratada corretamente, sem misturar dado de uma com a outra", async () => {
    const dataIgual = new Date("2026-12-14T09:00:00-03:00");
    const client = clientFixture(
      [faturaFixture(106, "2026-12-14T09:00:00"), faturaFixture(107, "2026-12-14T09:00:00")],
      new Map([
        [106, [produtoVendaFixture(1)]], // vai ser pulada — não deveria nem ter esse map consultado
        [107, [produtoVendaFixture(2)]], // vai ser buscada de novo
      ])
    );
    mockSaleCache([
      { dapicVendaId: 106, dataModificacaoDapic: dataIgual }, // igual -> pula
      { dapicVendaId: 107, dataModificacaoDapic: new Date("2026-12-01T00:00:00-03:00") }, // diferente -> busca
    ]);

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(client.fetchFaturaProdutos).not.toHaveBeenCalledWith(106);
    expect(client.fetchFaturaProdutos).toHaveBeenCalledWith(107);
    expect(client.fetchFaturaProdutos).toHaveBeenCalledTimes(1);
    expect(resultado.vendas).toBe(1); // só a 107 (nova) entra no lote processado desta rodada
  });

  it("fatura mista (venda + brinde) com dataModificacaoDapic igual em Sale E Gift -> pula também (considera as duas fontes)", async () => {
    const dataIgual = new Date("2026-12-14T09:00:00-03:00");
    const client = clientFixture(
      [faturaFixture(108, "2026-12-14T09:00:00")],
      new Map([[108, [produtoVendaFixture(1), produtoBrindeFixture(2)]]])
    );
    saleFindMany.mockImplementation(({ select }: { select?: Record<string, boolean> }) =>
      select && "dataModificacaoDapic" in select ? Promise.resolve([{ dapicVendaId: 108, dataModificacaoDapic: dataIgual }]) : Promise.resolve([])
    );
    giftFindMany.mockResolvedValue([{ dapicVendaId: 108, dataModificacaoDapic: dataIgual }]);

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(client.fetchFaturaProdutos).not.toHaveBeenCalled();
    expect(resultado.vendas).toBe(0);
    expect(resultado.brindes).toBe(0);
  });

  it("Sale e Gift discordam sobre dataModificacaoDapic da mesma fatura (ambíguo, não deveria acontecer mas dado real já surpreendeu) -> nunca pula, busca de novo por segurança", async () => {
    const client = clientFixture([faturaFixture(109, "2026-12-14T09:00:00")], new Map([[109, [produtoVendaFixture(1), produtoBrindeFixture(2)]]]));
    saleFindMany.mockImplementation(({ select }: { select?: Record<string, boolean> }) =>
      select && "dataModificacaoDapic" in select
        ? Promise.resolve([{ dapicVendaId: 109, dataModificacaoDapic: new Date("2026-12-14T09:00:00-03:00") }])
        : Promise.resolve([])
    );
    giftFindMany.mockResolvedValue([{ dapicVendaId: 109, dataModificacaoDapic: new Date("2026-12-01T00:00:00-03:00") }]); // diferente -> ambíguo

    const { syncFaturas } = await import("../sync-runner");
    const resultado = await syncFaturas(client, "store-cd", null, 1, new Map());

    expect(client.fetchFaturaProdutos).toHaveBeenCalledWith(109);
    expect(resultado.vendas).toBe(1);
  });

  it("fatura pulada via cache nesta rodada: reconciliarCancelamentosFaturas (função independente) continua detectando cancelamento normalmente", async () => {
    // syncFaturas e reconciliarCancelamentosFaturas são funções desacopladas — cada uma chama
    // fetchFaturasModificadas/fetchFaturaProdutos por conta própria, nenhuma depende do cache
    // interno da outra. Prova disso: pular uma fatura em syncFaturas não afeta o fluxo separado
    // de cancelamento, que nem usa dataModificacaoDapic.
    const dataIgual = new Date("2026-12-14T09:00:00-03:00");
    const syncClient = clientFixture([faturaFixture(110, "2026-12-14T09:00:00")], new Map([[110, [produtoVendaFixture(1)]]]));
    mockSaleCache([{ dapicVendaId: 110, dataModificacaoDapic: dataIgual }]);
    const { syncFaturas, reconciliarCancelamentosFaturas } = await import("../sync-runner");
    await syncFaturas(syncClient, "store-cd", null, 1, new Map());
    expect(syncClient.fetchFaturaProdutos).not.toHaveBeenCalled(); // confirma que foi pulada

    const faturaCancelada = { ...faturaFixture(110, "2026-12-15T09:00:00"), Status: "Cancelado" };
    const cancelClient = {
      label: "cd-atacado",
      fetchFaturasModificadas: vi.fn().mockResolvedValue([faturaCancelada]),
      fetchFaturaProdutos: vi.fn((id: number) => Promise.resolve([produtoVendaFixture(id)])),
    } as unknown as DapicClient;
    saleUpdateMany.mockResolvedValue({ count: 1 });

    const resultado = await reconciliarCancelamentosFaturas(cancelClient, "store-cd", null);
    expect(resultado.saleUpdates).toBe(1);
  });
});

// Achado real (2026-11-24, pedido do Rodrigo: "não quero que matéria prima tenha no radar"):
// /armazenadores/produtos mistura produto acabado com insumo de produção (ilhós, zíper, tecido,
// embalagem) — insumo sempre vem com Grupo null, produto acabado sempre tem Grupo. syncEstoque
// agora pula qualquer linha com Grupo null antes de gravar em StockSnapshot/StockSnapshotDiario.
describe("syncEstoque — nunca grava insumo de produção (Grupo null) em StockSnapshot", () => {
  it("linha com Grupo null é descartada, nunca chega no upsert/count", async () => {
    const client = {
      label: "loja-a",
      fetchEstoqueTodosArmazenadores: vi.fn().mockResolvedValue([
        { IdArmazenador: 1, IdGradeProduto: 471, Produto: "ILHOS", Grupo: null, QuantidadeReal: 0 },
      ]),
    } as unknown as DapicClient;

    const { syncEstoque } = await import("../sync-runner");
    const count = await syncEstoque(client, new Map([[1, "store-a"]]));

    expect(count).toBe(0);
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("mistura de insumo (Grupo null) com produto real (Grupo preenchido) — só o produto real é contado/gravado", async () => {
    const client = {
      label: "loja-a",
      fetchEstoqueTodosArmazenadores: vi.fn().mockResolvedValue([
        { IdArmazenador: 1, IdGradeProduto: 469, Produto: "TAG GENERICO", Grupo: null, QuantidadeReal: 0 },
        { IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 },
      ]),
    } as unknown as DapicClient;

    const { syncEstoque } = await import("../sync-runner");
    const count = await syncEstoque(client, new Map([[1, "store-a"]]));

    expect(count).toBe(1);
    expect(executeRaw).toHaveBeenCalled();
  });

  it("produto real com Grupo preenchido continua sendo gravado normalmente (comportamento antigo intacto)", async () => {
    const client = {
      label: "loja-a",
      fetchEstoqueTodosArmazenadores: vi.fn().mockResolvedValue([
        { IdArmazenador: 1, IdGradeProduto: 500, Produto: "Camisa X", Grupo: "Camisas", QuantidadeReal: 10 },
      ]),
    } as unknown as DapicClient;

    const { syncEstoque } = await import("../sync-runner");
    const count = await syncEstoque(client, new Map([[1, "store-a"]]));

    expect(count).toBe(1);
  });
});

// Achado em produção real (2026-11-27): checkForDuplicateSales fazia groupBy SEM filtro de data —
// varria Sale/Return inteiros desde o começo do histórico toda vez, e isso sozinho estourou os
// 300s de maxDuration do /api/sync (único dos 5 crons com checkDuplicates=true). Corrigido pra
// janela de 30 dias (regressão nova aparece dentro dela; dado mais velho já foi checado limpo em
// dias anteriores).
describe("checkForDuplicateSales — janela de 30 dias (achado de timeout em produção, 2026-11-27)", () => {
  it("filtra Sale/Return por saleDate/returnDate >= 30 dias atrás, não varre o histórico inteiro", async () => {
    const { checkForDuplicateSales } = await import("../sync-runner");
    const antes = Date.now();
    await checkForDuplicateSales();

    expect(saleGroupBy).toHaveBeenCalledTimes(1);
    expect(returnGroupBy).toHaveBeenCalledTimes(1);
    const saleWhere = saleGroupBy.mock.calls[0][0].where;
    const returnWhere = returnGroupBy.mock.calls[0][0].where;
    expect(saleWhere.saleDate.gte).toBeInstanceOf(Date);
    expect(returnWhere.returnDate.gte).toBeInstanceOf(Date);

    const diasAtras = (antes - saleWhere.saleDate.gte.getTime()) / 86_400_000;
    expect(diasAtras).toBeGreaterThan(29.9);
    expect(diasAtras).toBeLessThan(30.1);
  });

  it("sem grupo duplicado (_count 1 em tudo) -> retorna null, sem alertar à toa", async () => {
    saleGroupBy.mockResolvedValue([
      { storeId: "s1", dapicVendaId: 1, cod: "C1", quantidade: 1, valorTotalLiquido: 100, _count: { _all: 1 } },
    ]);
    returnGroupBy.mockResolvedValue([]);

    const { checkForDuplicateSales } = await import("../sync-runner");
    const resultado = await checkForDuplicateSales();

    expect(resultado).toBeNull();
  });

  it("grupo de Sale com _count > 1 -> alerta com a quantidade de grupos e valor inflado", async () => {
    saleGroupBy.mockResolvedValue([
      { storeId: "s1", dapicVendaId: 1, cod: "C1", quantidade: 1, valorTotalLiquido: 100, _count: { _all: 2 } },
      { storeId: "s1", dapicVendaId: 2, cod: "C2", quantidade: 1, valorTotalLiquido: 50, _count: { _all: 1 } },
    ]);
    returnGroupBy.mockResolvedValue([]);

    const { checkForDuplicateSales } = await import("../sync-runner");
    const resultado = await checkForDuplicateSales();

    expect(resultado).not.toBeNull();
    expect(resultado).toContain("Vendas: 1 grupo(s) duplicado(s)");
    expect(resultado).toContain("100"); // valorTotalLiquido (100) * (_count 2 - 1) = 100 inflado
  });

  it("grupo de Return com _count > 1 -> alerta reporta devolução duplicada, não mistura com Sale", async () => {
    saleGroupBy.mockResolvedValue([]);
    returnGroupBy.mockResolvedValue([
      { storeId: "s1", dapicVendaId: 1, cod: "C1", quantidade: 1, valorTotal: 80, _count: { _all: 3 } },
    ]);

    const { checkForDuplicateSales } = await import("../sync-runner");
    const resultado = await checkForDuplicateSales();

    expect(resultado).not.toBeNull();
    expect(resultado).toContain("Devoluções: 1 grupo(s) duplicado(s)");
    expect(resultado).not.toContain("Vendas:");
  });
});

// Pedido do Rodrigo em 2026-12-14 (depois da auditoria de rate-limit DAPIC pro cron de 30min):
// a rota /api/sync-frequent passa a rodar apenasLojasFisicas:true — cd-atacado e matriz NUNCA
// podem ser tocados por essa opção, senão o cron de 30min repetiria o gargalo de 720-783s medido
// 48x/dia em vez de 5x/dia (ver comentário em doSync/sync-runner.ts).
describe("doSync({ apenasLojasFisicas: true }) — cron de 30min só pra lojas físicas", () => {
  it("nunca chama a API de cd-atacado nem de matriz, só das lojas físicas", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const fetchArmazenadoresCdAtacado = vi.fn().mockResolvedValue([{ Id: 3, Descricao: "CD" }]);
    const fetchOrdensProducaoMatriz = vi.fn().mockResolvedValue([]);

    const cdAtacado = {
      label: "cd-atacado",
      fetchArmazenadores: fetchArmazenadoresCdAtacado,
      fetchEstoqueTodosArmazenadores: () => Promise.resolve([]),
      fetchFaturas: () => Promise.resolve([]),
      fetchFaturasModificadas: () => Promise.resolve([]),
      fetchClientes: () => Promise.resolve([]),
      fetchParcelas: () => Promise.resolve([]),
    } as unknown as DapicClient;
    const matrizClient = { label: "matriz", fetchOrdensProducaoProdutos: fetchOrdensProducaoMatriz } as unknown as DapicClient;
    const lojaFisica = {
      label: "leblon",
      fetchArmazenadores: () => Promise.resolve([{ Id: 1, Descricao: "Leblon" }]),
      fetchEstoqueTodosArmazenadores: () =>
        Promise.resolve([{ IdArmazenador: 1, IdGradeProduto: 100, Produto: "Camisa Y", Grupo: "Camisas", QuantidadeReal: 5 }]),
      fetchVendasPdv: () => Promise.resolve([]),
      fetchVendaPdvDetalhe: () => Promise.resolve(null),
      fetchVendasPdvModificadas: () => Promise.resolve([]),
      fetchFaturas: () => Promise.resolve([]),
      fetchFaturasModificadas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [lojaFisica, cdAtacado, matrizClient]);

    const { runSync } = await import("../sync-runner");
    const response = await runSync({ silent: true, apenasLojasFisicas: true });

    expect(response.status ?? 200).not.toBe(500);
    expect(fetchArmazenadoresCdAtacado).not.toHaveBeenCalled();
    expect(fetchOrdensProducaoMatriz).not.toHaveBeenCalled();

    const stockLogCall = syncLogCreate.mock.calls.find((c) => c[0]?.data?.source === "STOCK");
    expect(stockLogCall?.[0]?.data?.status).toBe("SUCCESS");
    expect(stockLogCall?.[0]?.data?.recordsSynced).toBe(1); // só o estoque da loja física (1 linha), nunca o de cd-atacado
  });

  it("sem apenasLojasFisicas (padrão dos 5 crons fixos) continua incluindo cd-atacado normalmente", async () => {
    storeFindFirst.mockResolvedValue(null);
    storeCreate.mockImplementation(({ data }: { data: { code: string } }) => Promise.resolve({ id: `store-${data.code}` }));

    const fetchArmazenadoresCdAtacado = vi.fn().mockResolvedValue([{ Id: 3, Descricao: "CD" }]);
    const cdAtacado = {
      label: "cd-atacado",
      fetchArmazenadores: fetchArmazenadoresCdAtacado,
      fetchEstoqueTodosArmazenadores: () => Promise.resolve([]),
      fetchFaturas: () => Promise.resolve([]),
      fetchFaturasModificadas: () => Promise.resolve([]),
      fetchClientes: () => Promise.resolve([]),
      fetchParcelas: () => Promise.resolve([]),
    } as unknown as DapicClient;

    createDapicClientsMock.mockImplementationOnce(() => [cdAtacado]);

    const { runSync } = await import("../sync-runner");
    await runSync({ silent: true });

    expect(fetchArmazenadoresCdAtacado).toHaveBeenCalled();
  });
});

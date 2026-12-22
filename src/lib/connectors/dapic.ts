// Conector real da API do DAPIC — descoberto direto da documentação (docs.dapic.app) em 2026-08-07.
//
// Confirmado em 2026-08-07: cada loja TEM sim seu próprio TokenIntegracao (a intuição original
// do Rodrigo estava certa) — mas a URL é a mesma pra todas (https://api.dapic.app/v1), só o
// token de login muda. Fluxo de autenticação, por token:
//   1. POST /autenticacao/v1/login com { Empresa, TokenIntegracao } -> devolve um access_token
//      (JWT) válido por 24h.
//   2. Esse access_token vai no header Authorization: Bearer <access_token> nas chamadas reais.
//   3. O que aquele token enxerga em GET /armazenadores é só a(s) loja(s) dele.
//
// Tokens confirmados (Empresa = "tvbshorts" pra todos):
//   - CD/Atacado: armazenadores CD(3), ATACADO(14), Defeito(4), Bonificação(10),
//     Marketing/Produção(13), Lixeira(15)
//   - Leblon: Leblon(6), Leblon - Defeitos(7)
//   - Rio Sul: Rio Sul(8), Rio Sul - Defeitos(9)
//   - Barra: Barra(16), Barra - Defeitos(17)
//
// Pendência: ainda não decidido se pedidosvendas ou vendaspdv é a fonte certa de vendas de loja
// física (pedidosvendas trouxe volume muito baixo no teste inicial).

import { prisma } from "@/lib/prisma";

const BASE_URL = process.env.DAPIC_BASE_URL ?? "https://api.dapic.app/v1";
const AUTH_URL = process.env.DAPIC_AUTH_URL ?? "https://api.dapic.app/autenticacao/v1/login";
const EMPRESA = process.env.DAPIC_EMPRESA;

export type DapicCredential = { label: string; tokenIntegracao: string };

// A API manda datas sem timezone (ex: "2026-08-10T12:58:07.582", sem "Z"/offset). `new Date()`
// sem timezone é interpretado como horário LOCAL DA MÁQUINA que roda o código — por isso sempre
// ancoramos um offset explícito, não importa onde o código roda (evita o bug de duplicata real de
// 2026-08-11, causado por scripts locais interpretando a mesma string de jeito diferente da Vercel).
//
// Qual offset usar: até 2026-09-09 ancorava em "Z" (UTC), assumindo que o valor cru já era UTC.
// Estava ERRADO — confirmado cruzando com export do próprio DAPIC/Power BI que o valor cru já é
// horário de BRASÍLIA. Ancorar em UTC fazia toda venda entre 00h00-02h59 de Brasília cair no dia
// ANTERIOR em qualquer relatório por dia (bug achado pelo Rodrigo comparando "Site e Atacado" do
// dashboard com o valor líquido do DAPIC). Corrigido pra "-03:00" (Brasil não tem mais horário de
// verão desde 2019, offset fixo o ano inteiro). Histórico já gravado (Sale/Return/Gift) corrigido
// via backfill único (+3h em todo mundo, já que tudo tinha sido gravado 3h "cedo demais").
// Achado em 2026-09-14 investigando a Inadimplência vazia: /contas/parcelas às vezes manda
// DataEmissao/DataVencimento só como "YYYY-MM-DD" (sem hora), diferente de vendaspdv/faturas que
// sempre mandam datetime completo. Sem o "T00:00:00", virava "2025-09-22-03:00" — não é ISO
// válido, `new Date(...)` retornava Invalid Date (não lança erro, só o objeto fica NaN por
// dentro) — e isso só estourava depois, no Prisma, na hora de gravar (createMany rejeitando o
// lote inteiro). Meia-noite em Brasília é a interpretação mais razoável pra uma data sem hora.
export function parseDapicDateTime(raw: string): Date {
  const withTime = raw.includes("T") ? raw : `${raw}T00:00:00`;
  return new Date(withTime.endsWith("Z") || /[+-]\d{2}:?\d{2}$/.test(withTime) ? withTime : `${withTime}-03:00`);
}

// DAPIC_CREDENTIALS: JSON tipo [{"label":"cd-atacado","tokenIntegracao":"..."}, ...]
// Mantém DAPIC_TOKEN_INTEGRACAO (um token só) funcionando como fallback pra não quebrar nada.
export function getCredentials(): DapicCredential[] {
  const raw = process.env.DAPIC_CREDENTIALS;
  let creds: DapicCredential[] = [];
  if (raw) {
    try {
      creds = JSON.parse(raw) as DapicCredential[];
    } catch {
      throw new Error("DAPIC_CREDENTIALS não é um JSON válido.");
    }
  } else if (process.env.DAPIC_TOKEN_INTEGRACAO) {
    creds = [{ label: "default", tokenIntegracao: process.env.DAPIC_TOKEN_INTEGRACAO }];
  }

  // Override pontual por loja (2026-10-27, token do Site rotacionado): DAPIC_CREDENTIALS é uma
  // variável "Sensitive" no Vercel — não dá pra ler o valor atual de volta pra reescrever só a
  // entrada "cd-atacado" preservando as outras 4 sem risco de corromper o JSON pra todas de uma
  // vez. Se DAPIC_TOKEN_CD_ATACADO existir, substitui (ou adiciona) só essa entrada; as outras
  // vêm intactas do DAPIC_CREDENTIALS original. Reversível: remover essa env var volta ao
  // comportamento de antes.
  const overrideCdAtacado = process.env.DAPIC_TOKEN_CD_ATACADO;
  if (overrideCdAtacado) {
    creds = [...creds.filter((c) => c.label !== "cd-atacado"), { label: "cd-atacado", tokenIntegracao: overrideCdAtacado }];
  }

  return creds;
}

type LoginResponse = {
  access_token: string;
  expires_in: string;
  token_type: string;
};

export function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// Orçamento global de tempo (2026-12-22, pós-incidente real de 6 dias travado): até aqui, sob um
// 429 severo e persistente da DAPIC, cada retry (login e fetch, ambos abaixo) só olhava pro PRÓPRIO
// backoff — nada impedia a SOMA de vários retries em várias chamadas de esgotar os 800s de
// maxDuration da função inteira. Um kill de runtime timeout da Vercel não roda nenhum `finally`:
// o SyncLock nunca era liberado nem o SyncLog gravado, então o ciclo seguinte repetia o mesmo
// colapso sem deixar rastro algum (nem um SyncLog FAILED) — só o alerta genérico de "gap crítico"
// (sync-runner.ts) percebia, e só depois de GAP_ALERTA_CRITICO_HORAS.
//
// setDapicDeadline (chamado por runSyncLocked em sync-runner.ts, ANTES de cada doSync) dá um
// prazo-alvo: se a próxima espera de retry ultrapassaria o prazo, desiste na hora (lança erro) em
// vez de dormir até estourar o orçamento. O erro sobe até syncOneClient (que já sabe converter
// qualquer falha em "falha de loja" sem derrubar o resto do doSync), então o pior caso vira "essa
// loja falhou rápido" em vez de "a função inteira travou por 13 minutos e morreu sem escrever
// nada". Variável de módulo (não parâmetro encadeado por todas as funções) de propósito — mais
// simples de aplicar nos poucos pontos de retry sem mudar a assinatura de toda a cadeia de
// chamadas. Resetado pra null em todo fim de sync (inclusive erro) porque funções da Vercel podem
// ser reaproveitadas entre invocações (warm start) — sem reset, uma sync futura podia herdar um
// prazo já vencido de uma sync anterior.
//
// Achado real (2026-12-22, mesmo dia, 1ª versão só nos pontos de retry): não bastou — confirmado
// em produção que o sync-late ainda bateu nos 800s mesmo com esse breaker ativo. Causa: checar o
// prazo só na hora de decidir um retry cobre "uma espera isolada estouraria o orçamento", mas
// syncVendas/syncFaturas fazem DEZENAS de chamadas em sequência (1 por venda/fatura) — cada uma
// com espera pequena, individualmente "dentro do orçamento" no momento em que é decidida, mas a
// SOMA de várias dezenas dessas chamadas (com ou sem retry) ainda estourou o prazo real. Por isso
// login() e fetch() TAMBÉM checam o prazo logo no início, antes de qualquer tentativa (não só
// antes de uma espera de retry) — cobre o caminho feliz também, não só o de erro.
let deadlineAt: number | null = null;

export function setDapicDeadline(at: number | null) {
  deadlineAt = at;
}

export function getDapicDeadline(): number | null {
  return deadlineAt;
}

// Só vale a pena dormir se o prazo (quando existe) ainda cobrir a espera inteira — senão é melhor
// desistir agora e deixar a próxima tentativa (próximo cron/self-heal) com orçamento cheio de novo.
function estourariOPrazo(waitMs: number): boolean {
  return deadlineAt !== null && Date.now() + waitMs > deadlineAt;
}

// Limita concorrência de chamadas 1-por-registro (ex: detalhe de venda/fatura) — sem isso, um dia
// com várias dezenas de vendas dispararia todas as chamadas de uma vez, arriscando 429 em cascata.
// Volume real medido em 2026-10-01 (janela de 1 dia, todas as lojas): no máximo ~30 vendas/loja,
// então mesmo um limite baixo como esse não vira gargalo de tempo de sync.
//
// Mitigação (2026-12-09, incidente real): os 2 usos deste helper (syncVendas com limit=8,
// syncFaturas com limit=16) disparavam até 16 chamadas de detalhe (/vendaspdv/{id},
// /faturas/{id}) PRATICAMENTE NO MESMO MILISSEGUNDO, sem nenhum intervalo entre elas — log real
// confirmou vários desses IDs recebendo 429 no mesmo timestamp. Retry-After do DAPIC chegou a
// 45-54s, sugerindo um limite de taxa estrito (provável N req/minuto) — rajada de 8-16 de uma vez
// provavelmente já excede isso de cara. delayMs (padrão 250ms) espaça cada chamada de cada worker
// — combinado com limit baixo nas 2 chamadas, evita a rajada sem custar tempo relevante (mesmo
// ~30 vendas/loja: 30×250ms=7,5s, muito menor que os 45-54s perdidos por 429 repetido).
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
  delayMs = 250
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      if (i > 0) await sleep(delayMs);
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// "TabelaPrecos" em /faturas/{id} e /vendaspdv/{id} vem como "2 - Tabela atacado" (Id + " - " +
// Descricao) — mesmo Descricao usado no catálogo de /tabelaprecos (ver tabela-preco.ts), só com o
// Id colado na frente. Achado em 2026-10-01: esses dois endpoints de DETALHE trazem a tabela de
// preço REAL usada no fechamento — ground truth, não inferência por preço batido nem heurística de
// CNPJ (ver classifySaleChannel, metrics/core.ts). Só não vem nas listas em lote (/faturas,
// /vendaspdv), por isso syncVendas/syncFaturas precisam de uma chamada de detalhe extra por venda.
export function parseTabelaPrecosLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return raw.replace(/^\d+\s*-\s*/, "").trim() || null;
}

// Extrai o "DataLiberacao" (quando o DAPIC devolve no corpo do erro 429) e calcula quanto falta
// pra esperar até lá — usado tanto pelo retry interno do login() quanto pelo retry externo do
// runSync() (sync-runner.ts), pra não ficar tentando de novo antes da hora que o próprio DAPIC
// disse que ia liberar. Null quando a mensagem não tem esse dado (erro de outro tipo).
export function waitMsFromDapicError(message: string): number | null {
  const dataLiberacao = message.match(/"DataLiberacao":\s*"([^"]+)"/)?.[1];
  if (!dataLiberacao) return null;
  return Math.min(90_000, Math.max(1000, new Date(dataLiberacao).getTime() - Date.now() + 500));
}

type PaginatedResponse<T> = {
  Dados: T[];
  Pagina: number;
  RegistrosPorPagina: number;
  TotalPaginas: number;
};

export class DapicClient {
  private cachedToken: { accessToken: string; expiresAt: number } | null = null;
  // Dedup de chamadas concorrentes: dentro do mesmo doSync(), syncClientes e syncParcelas usam o
  // mesmo client (cd-atacado) em paralelo — sem isso, as duas viam cache vazio ao mesmo tempo e
  // disparavam 2 logins reais pro mesmo token à toa, gastando budget do rate limit sem necessidade.
  private loginPromise: Promise<string> | null = null;

  constructor(private tokenIntegracao: string, public label: string = "default") {}

  // Login tem rate limit próprio no DAPIC (5 requisições/60s no endpoint de autenticação,
  // achado em 2026-08-31 — os 4 tokens (leblon/rio-sul/barra/matriz) logando quase juntos numa
  // sync normal já chegam perto do limite). Diferente de .fetch() (que sempre tinha retry em
  // 429), login() falhava na hora — e como o retry de runSync() espera só 15s (bem menos que o
  // cooldown de 60s do DAPIC), uma 1ª falha de rate limit virava uma cadeia de falhas repetidas
  // em vez de se recuperar sozinha. Agora respeita o "DataLiberacao" que o DAPIC devolve no corpo
  // do erro 429 (quando vem) — espera até lá em vez de um backoff fixo.
  private async login(attempt = 1): Promise<string> {
    // Checagem ANTES de tentar, não só antes de dormir num retry (2026-12-22, achado real: o
    // circuit breaker original só travava uma espera de retry específica que isoladamente
    // estourasse o prazo — mas syncVendas/syncFaturas fazem DEZENAS de chamadas em sequência, cada
    // uma com espera pequena/individualmente "dentro do orçamento" no momento em que é decidida,
    // e a SOMA delas ainda estourou os 800s numa sync real de produção mesmo com o breaker ativo.
    // Esta checagem cobre o caminho feliz também: se o prazo já passou, nem tenta mais nada, com
    // ou sem retry envolvido.
    if (deadlineAt !== null && Date.now() > deadlineAt) {
      throw new Error(`DAPIC login (${this.label}) abortado: orçamento de tempo da sync já esgotado antes desta tentativa`);
    }
    if (!EMPRESA) {
      throw new Error("DAPIC_EMPRESA não configurado no .env.local.");
    }

    const response = await fetch(AUTH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ Empresa: EMPRESA, TokenIntegracao: this.tokenIntegracao }),
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });

    if (response.status === 429 && attempt <= 4) {
      const body = await response.text().catch(() => "");
      const retryAfterHeader = Number(response.headers.get("Retry-After"));
      const waitMs = Math.min(
        waitMsFromDapicError(body) ??
          (Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader * 1000 : 15_000 * attempt),
        90_000
      );
      if (estourariOPrazo(waitMs)) {
        throw new Error(`DAPIC login (${this.label}) abortado: orçamento de tempo da sync esgotado (429 persistente, próxima espera seria ${Math.round(waitMs / 1000)}s)`);
      }
      await sleep(waitMs);
      return this.login(attempt + 1);
    }

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`DAPIC login (${this.label}) falhou: ${response.status} ${response.statusText} ${body}`);
    }

    const data: LoginResponse = await response.json();
    const expiresInMs = Number(data.expires_in) * 1000;
    this.cachedToken = {
      accessToken: data.access_token,
      expiresAt: Date.now() + expiresInMs - 60_000,
    };
    // Persiste no banco — cada sync roda numa função serverless nova, então o cache em memória
    // (this.cachedToken) não sobrevive de uma invocação pra outra. Sem isso, toda sincronização
    // (5x/dia + Force Sync manual + auto-heal) logava de novo pros ~5 tokens, batendo perto do
    // rate limit do DAPIC toda vez. Não fatal se falhar salvar — só perde o cache dessa vez.
    await prisma.dapicTokenCache
      .upsert({
        where: { label: this.label },
        create: { label: this.label, accessToken: this.cachedToken.accessToken, expiresAt: new Date(this.cachedToken.expiresAt) },
        update: { accessToken: this.cachedToken.accessToken, expiresAt: new Date(this.cachedToken.expiresAt) },
      })
      .catch((e) => console.error(`[dapic] falhou ao salvar cache do token (${this.label}):`, e?.message ?? e));
    return this.cachedToken.accessToken;
  }

  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && this.cachedToken.expiresAt > Date.now()) {
      return this.cachedToken.accessToken;
    }
    if (this.loginPromise) return this.loginPromise;

    this.loginPromise = (async () => {
      const dbCached = await prisma.dapicTokenCache.findUnique({ where: { label: this.label } }).catch(() => null);
      if (dbCached && dbCached.expiresAt.getTime() > Date.now()) {
        this.cachedToken = { accessToken: dbCached.accessToken, expiresAt: dbCached.expiresAt.getTime() };
        return dbCached.accessToken;
      }
      return this.login();
    })();
    try {
      return await this.loginPromise;
    } finally {
      this.loginPromise = null;
    }
  }

  private async fetch<T>(
    path: string,
    params?: Record<string, string | number | undefined>,
    attempt = 1
  ): Promise<T> {
    // Mesma checagem de login() acima, pelo mesmo motivo: syncVendas/syncFaturas chamam .fetch()
    // dezenas de vezes em sequência (1 por venda/fatura via mapWithConcurrency) — sem isso, uma
    // sequência de chamadas que nunca precisam de retry (ou cujas esperas individuais sempre
    // "cabem" no momento em que são checadas) continua rodando até o orçamento REAL estourar,
    // mesmo com o prazo já vencido há tempo.
    if (deadlineAt !== null && Date.now() > deadlineAt) {
      throw new Error(`DAPIC ${path} (${this.label}) abortado: orçamento de tempo da sync já esgotado antes desta chamada`);
    }
    const accessToken = await this.getAccessToken();
    // Repete a checagem: getAccessToken() pode ter disparado um login de verdade (JSON mais rede),
    // tempo suficiente pro prazo vencer DURANTE essa espera — sem isso, a chamada de dado real
    // ainda saía mesmo com o prazo já estourado nesse intervalo.
    if (deadlineAt !== null && Date.now() > deadlineAt) {
      throw new Error(`DAPIC ${path} (${this.label}) abortado: orçamento de tempo da sync esgotou durante o login`);
    }

    const url = new URL(`${BASE_URL}${path}`);
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }

    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(30_000), // nunca trava pra sempre num request pendurado
      });
    } catch (err) {
      if (attempt <= 5) {
        const waitMs = 1000 * 2 ** attempt;
        // Observabilidade (2026-12-08, incidente real): sync levando 200s+ sem nenhum log
        // explicando onde o tempo foi — este retry (erro de rede/timeout) e o de 429 abaixo
        // nunca logavam nada antes. Agora loga pra confirmar com certeza se é isso que está
        // consumindo o orçamento de 300s, em vez de ficar só suspeitando.
        if (estourariOPrazo(waitMs)) {
          throw new Error(`DAPIC ${path} (${this.label}) abortado: orçamento de tempo da sync esgotado (erro de rede persistente, próxima espera seria ${Math.round(waitMs / 1000)}s)`);
        }
        console.warn(`[dapic] ${path} (${this.label}) erro de rede, retry ${attempt}/5 em ${waitMs}ms: ${err instanceof Error ? err.message : String(err)}`);
        await sleep(waitMs);
        return this.fetch<T>(path, params, attempt + 1);
      }
      throw err;
    }

    if (response.status === 429 && attempt <= 5) {
      const retryAfter = Number(response.headers.get("Retry-After"));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt;
      if (estourariOPrazo(waitMs)) {
        throw new Error(`DAPIC ${path} (${this.label}) abortado: orçamento de tempo da sync esgotado (429 persistente, próxima espera seria ${Math.round(waitMs / 1000)}s)`);
      }
      console.warn(`[dapic] ${path} (${this.label}) 429, retry ${attempt}/5 em ${waitMs}ms (Retry-After=${response.headers.get("Retry-After") ?? "ausente"})`);
      await sleep(waitMs);
      return this.fetch<T>(path, params, attempt + 1);
    }

    if (!response.ok) {
      throw new Error(`DAPIC ${path} (${this.label}) -> ${response.status} ${response.statusText}`);
    }

    return response.json();
  }

  // 1000 por página (era 100) — testado em 2026-08-10: o estoque completo do CD/Atacado
  // (~14k linhas) foi de 144 páginas/253s pra ~15 páginas/132s, quase 2x mais rápido. A sync
  // estava tomando timeout (>300s) na Vercel com o valor antigo.
  private async fetchAllPages<T>(
    path: string,
    params: Record<string, string | number | undefined> = {}
  ): Promise<T[]> {
    const all: T[] = [];
    let pagina = 1;
    for (;;) {
      const page = await this.fetch<PaginatedResponse<T>>(path, {
        ...params,
        Pagina: pagina,
        RegistrosPorPagina: 1000,
      });
      all.push(...page.Dados);
      if (pagina >= page.TotalPaginas) break;
      // Subido de 150ms pra 3s (2026-12-09, incidente real): mesmo depois de eliminar as rajadas
      // de /vendaspdv e /faturas (mapWithConcurrency), /armazenadores/produtos continuava
      // recebendo 429 sozinho — 150ms entre páginas ainda é rajada rápida demais pro rate limit
      // observado (Retry-After de até 54s, sugerindo limite estrito tipo N req/minuto). Custo de
      // tempo pequeno (poucas páginas por loja, ~3 hoje) frente ao que um 429 custa.
      await sleep(3_000);
      pagina++;
    }
    return all;
  }

  fetchArmazenadores() {
    return this.fetchAllPages<DapicArmazenador>("/armazenadores");
  }

  fetchEstoqueTodosArmazenadores() {
    return this.fetchAllPages<DapicArmazenadorProduto>("/armazenadores/produtos");
  }

  fetchPedidosVendas(dataInicial: string, dataFinal: string) {
    return this.fetchAllPages<DapicPedidoVendaResumo>("/pedidosvendas", {
      DataInicial: dataInicial,
      DataFinal: dataFinal,
    });
  }

  fetchPedidoVendaDetalhe(id: number) {
    return this.fetch<DapicPedidoVendaDetalhe>(`/pedidosvendas/${id}`);
  }

  // Descoberto em 2026-08-10 (token da Matriz) — o endpoint de LISTA (/ordensproducao) só traz
  // dado no nível da ordem (referência, quantidade total, sem produto/tamanho). Esse aqui
  // (/ordensproducao/produtos) é o que traz o detalhe por grade (IdGradeProduto = nosso cod).
  fetchOrdensProducaoProdutos(dataInicial: string, dataFinal: string) {
    return this.fetchAllPages<DapicOrdemProducaoProduto>("/ordensproducao/produtos", {
      DataInicial: dataInicial,
      DataFinal: dataFinal,
    });
  }

  // Vendas de ponto de venda (loja física) — confirmado em 2026-08-07 como a fonte de verdade
  // de vendas de loja (pedidosvendas trazia volume baixo demais, provavelmente é outro canal
  // tipo online/atacado). Já vem com Grupo/Marca/Coleção prontos por item.
  // EXCEÇÃO (achada em 2026-08-10, confirmada pelo Rodrigo): pro token cd-atacado, esse endpoint
  // só captura DEVOLUÇÃO de verdade — a VENDA de verdade do canal Site+Atacado vem de /faturas
  // (nota fiscal), não daqui. As linhas "Venda" que aparecem aqui pra esse token são só o lado
  // de troca (a devolução do item antigo tem uma linha "Venda" pareada, mas não é a venda real).
  fetchVendasPdv(dataInicial: string, dataFinal: string) {
    return this.fetchAllPages<DapicVendaPdv>("/vendaspdv", {
      DataInicial: dataInicial,
      DataFinal: dataFinal,
      FiltrarPor: "Fechamento",
    });
  }

  // Mesma lista, mas filtrada por DataModificacao em vez de DataFechamento — pega venda que foi
  // ALTERADA (ex: cancelada) dentro da janela, mesmo que o fechamento original tenha sido antes
  // da janela. Usado só pela reconciliação de cancelamento (ver reconciliarCancelamentos,
  // sync-runner.ts), não pelo sync normal (que continua olhando Fechamento, igual sempre foi).
  fetchVendasPdvModificadas(dataInicial: string, dataFinal: string) {
    return this.fetchAllPages<DapicVendaPdv>("/vendaspdv", {
      DataInicial: dataInicial,
      DataFinal: dataFinal,
      FiltrarPor: "Modificacao",
    });
  }

  // Faturas (nota fiscal) — só o token cd-atacado tem acesso (as outras 3 lojas físicas retornam
  // vazio, tudo delas passa por vendaspdv mesmo). É a fonte de verdade de VENDA do canal Site +
  // Atacado (confirmado com Rodrigo em 2026-08-10) — vendaspdv desse token só tem devolução.
  fetchFaturas(dataInicial: string, dataFinal: string) {
    return this.fetchAllPages<DapicFatura>("/faturas", {
      DataInicial: dataInicial,
      DataFinal: dataFinal,
    });
  }

  // Mesma lista, filtrada por DataModificacao — ver fetchVendasPdvModificadas acima, mesma lógica
  // aplicada a fatura (cancelamento de Site+Atacado).
  fetchFaturasModificadas(dataInicial: string, dataFinal: string) {
    return this.fetchAllPages<DapicFatura>("/faturas", {
      DataInicial: dataInicial,
      DataFinal: dataFinal,
      FiltrarPor: "Modificacao",
    });
  }

  // Detalhe por produto de uma fatura — não tem endpoint em lote, precisa 1 chamada por fatura
  // (por isso o backfill histórico é lento, ver scripts/backfill-faturas-site.ts).
  fetchFaturaProdutos(idFatura: number) {
    return this.fetchAllPages<DapicFaturaProduto>(`/faturas/${idFatura}/produtos`);
  }

  // Detalhe completo da fatura — ao contrário da lista (fetchFaturas), traz o bloco Fiscal com
  // o número da nota. Achado em 2026-09-09 investigando se dava pra mandar o número da nota no
  // follow-up pós-compra. Usado sob demanda (não no sync em lote), então não precisa paginação.
  fetchFaturaDetalhe(idFatura: number) {
    return this.fetch<DapicFaturaDetalhe>(`/faturas/${idFatura}`);
  }

  // Detalhe de uma venda de PDV — a lista (fetchVendasPdv) não traz NFCE/NFE. Mesmo achado de
  // 2026-09-09: pra loja física, é aqui que mora o número do cupom/nota, não em endpoint fiscal
  // separado (o cupom NFC-e nem tem chave disponível pela API, só o número mesmo).
  fetchVendaPdvDetalhe(id: number) {
    return this.fetch<DapicVendaPdvDetalhe>(`/vendaspdv/${id}`);
  }

  // Best-effort — endpoint NUNCA TESTADO contra dado real (só existe como menção na doc/comentário
  // acima, como possível jeito de pegar a chave de 44 dígitos de uma NFE de loja física, quando
  // IdNotaFiscal vem preenchido). Implementado em 2026-11-11 pra Ficha do Cliente/Notas Fiscais —
  // formato de resposta não confirmado, por isso essa função nunca lança e valida o shape antes de
  // confiar nele (chave tem que ter exatamente 44 dígitos). Se o endpoint não existir, mudar de
  // formato ou devolver algo inesperado, retorna null silenciosamente — a UI mostra "chave não
  // disponível" nesse caso, igual já faz pra NFC-e (que de fato nunca tem chave pela API).
  async fetchNotaFiscalDetalhe(idNotaFiscal: number): Promise<{ chaveAcesso: string; numeroSerie: number | null } | null> {
    try {
      const raw = await this.fetch<Record<string, unknown>>(`/notasfiscais/${idNotaFiscal}`);
      const chave = typeof raw?.ChaveNotaFiscal === "string" ? raw.ChaveNotaFiscal
        : typeof raw?.Chave === "string" ? raw.Chave
        : typeof raw?.ChaveAcesso === "string" ? raw.ChaveAcesso
        : null;
      if (!chave || !/^\d{44}$/.test(chave)) return null;
      const numeroSerieRaw = raw?.NumeroSerie ?? raw?.Serie;
      const numeroSerie = typeof numeroSerieRaw === "number" ? numeroSerieRaw : null;
      return { chaveAcesso: chave, numeroSerie };
    } catch {
      return null;
    }
  }

  // Catálogo de tabelas de preço (ex: Varejo, Atacado) — nenhuma venda vem com esse campo
  // direto (nem /vendaspdv nem /faturas), só o endpoint abandonado /pedidosvendas tinha.
  // Achado em 2026-08-10, usado a partir de 2026-08-11 pra inferir qual tabela valeu numa venda
  // cruzando o preço unitário cobrado com o preço registrado aqui pro mesmo SKU.
  fetchTabelasPrecos() {
    return this.fetchAllPages<DapicTabelaPreco>("/tabelaprecos");
  }

  fetchTabelaPrecoProdutos(idTabela: number) {
    return this.fetchAllPages<DapicTabelaPrecoProduto>(`/tabelaprecos/${idTabela}/produtos`);
  }

  // Cadastro de clientes — 1 token basta (cd-atacado enxerga todos da empresa).
  // WhatsApp está sempre vazio nos dados da TVB (confirmado em amostra de 200 clientes em
  // 2026-08-14), então não guardamos. Telefone e Celular são campos distintos.
  fetchClientes(dataInicial: string, dataFinal: string) {
    return this.fetchAllPages<DapicCliente>("/clientes", {
      DataInicial: dataInicial,
      DataFinal: dataFinal,
    });
  }

  // Parcelas/contas a receber — usado para inadimplência. O filtro DataInicial/DataFinal
  // parece filtrar por DataEmissao, então para pegar todas as parcelas vencidas em aberto
  // basta usar um range amplo (ex: 2020-01-01 até hoje).
  fetchParcelas(dataInicial: string, dataFinal: string, status?: string) {
    return this.fetchAllPages<DapicParcela>("/contas/parcelas", {
      DataInicial: dataInicial,
      DataFinal: dataFinal,
      ...(status ? { Status: status } : {}),
    });
  }
}

export function createDapicClients(): DapicClient[] {
  return getCredentials().map((c) => new DapicClient(c.tokenIntegracao, c.label));
}

// O endpoint de estoque (/armazenadores/produtos) gruda a referência do produto no nome
// ("CSLBE - Classic Blue"), mas o endpoint de vendas (/vendaspdv) devolve o nome limpo
// ("Classic Blue") pro mesmo produto (mesmo IdGradeProduto/cod) — sem isso, Sellthrough e
// Pesquisa tratavam como dois produtos diferentes na hora de cruzar venda com estoque.
// Achado por Rodrigo em 2026-08-10.
export function stripReferenciaPrefix(produto: string): string {
  return produto.replace(/^\S+\s-\s/, "");
}

// "Garrafa 1200 ml [Cor]" (grupo Acessorios) é sempre brinde na prática — Rodrigo confirmou em
// 2026-09-28 que é registrada como "Venda" no DAPIC só por questão tributária, nunca é cobrada de
// verdade. Zera o valor no sync pra não inflar receita em nenhuma métrica do Radar (a linha em si
// continua existindo em Sale, pra não sumir do histórico de unidades/contagem).
export function isGarrafaBrinde(produto: string): boolean {
  return produto.startsWith("Garrafa");
}

// `item.Id` (em DapicVendaPdvProduto/DapicFaturaProduto) NÃO é estável ao longo do tempo — achado
// real em 2026-09-25: o mesmo item da fatura 12 tinha Id=12 numa consulta e Id=109 numa consulta
// posterior (a DAPIC renumera por baixo dos panos, provavelmente um contador global entre faturas
// que cresce). Foi usado como itemIndex (chave de idempotência) desde 2026-08-12 achando que era
// estável — só tinha sido testado numa janela curta — e causou ~R$800k em vendas duplicadas
// (~2400 linhas) ao longo de reprocessamentos/backfills repetidos: cada rodada que via um Id novo
// pro mesmo item de verdade não reconhecia como "já gravado" e inseria de novo.
//
// Substitui por um índice determinístico calculado do CONTEÚDO dos itens (não da identidade que a
// API atribui) — ordena os itens de uma mesma venda/fatura por uma chave estável (cod+quantidade+
// valor+tipo) e usa a posição no resultado como itemIndex. Reprocessar a mesma venda do zero
// sempre gera os mesmos índices, então a idempotência (storeId, dapicVendaId, itemIndex) volta a
// funcionar de verdade. Itens genuinamente idênticos (mesmo cod+quantidade+valor+tipo na mesma
// venda) ficam com índices intercambiáveis entre si — inofensivo, já que o conteúdo é idêntico.
export function stableItemIndexes<T>(items: T[], keyOf: (item: T) => string): number[] {
  const withOrig = items.map((item, i) => ({ i, key: keyOf(item) }));
  withOrig.sort((a, b) => {
    if (a.key < b.key) return -1;
    if (a.key > b.key) return 1;
    return a.i - b.i;
  });
  const result = new Array<number>(items.length);
  withOrig.forEach((w, idx) => { result[w.i] = idx; });
  return result;
}

export type DapicArmazenador = {
  Id: number;
  Status: string;
  Descricao: string;
};

// ~14 mil linhas no total por token de loja única (CD/Atacado); cada token de loja física
// deve trazer bem menos (só a própria loja + o armazenador de defeitos dela).
export type DapicArmazenadorProduto = {
  IdArmazenador: number;
  Armazenador: string;
  IdProduto: number;
  IdGradeProduto: number;
  Produto: string;
  Cor?: string;
  Tamanho?: string;
  Grupo: string | null;
  Marca: string | null;
  Colecao: string | null;
  Quantidade: number;
  QuantidadeReal: number;
  QuantidadeComprometida: number;
  Valor: number | null;
  ValorCusto: number | null;
};

export type DapicPedidoVendaResumo = {
  Id: number;
  Status: string;
  Codigo: string;
  DataEmissao: string;
  Cliente: string;
  ValorLiquido: number;
};

export type DapicPedidoVendaDetalhe = {
  Id: number;
  Codigo: string;
  DataEmissao: string;
  Cliente: { Id: number; Nome: string };
  Representante?: string;
  TabelaPrecos?: string;
  Produtos: {
    Produto: string;
    Cor?: string;
    Tamanho?: string;
    Quantidade: number;
    ValorUnitario: number;
    ValorTotal: number;
  }[];
  Valores: {
    ValorFrete: number;
    ValorTotal: number;
  };
};

export type DapicVendaPdvProduto = {
  // Id da linha em si (não confundir com IdGradeProduto, o SKU) — único DENTRO de uma mesma
  // consulta, mas NÃO estável ao longo do tempo (achado em 2026-09-25: a DAPIC renumera por baixo
  // dos panos). NÃO usar como chave de idempotência — ver stableItemIndexes() em dapic.ts.
  Id: number;
  IdGradeProduto?: number;
  Produto: string;
  Cor?: string;
  Tamanho?: string;
  // "Venda" | "Devolução" | "Brinde" — uma mesma venda de PV pode misturar os três.
  Tipo: string;
  Quantidade: number;
  Grupo: string | null;
  Marca: string | null;
  Colecao: string | null;
  ValorUnitario: number;
  ValorLiquido: number;
};

export type DapicVendaPdv = {
  Id: number;
  Status: string; // "Fechada" | "Cancelada" | "Aberto"
  Codigo: string;
  Cliente: string | null;
  Vendedor: string | null;
  DataFechamento: string | null;
  // Achado em 2026-10-01: a API manda esse campo mas não era mapeado — quando uma venda já
  // fechada é cancelada, DataFechamento volta a null (não dá pra usar como sinal de mudança),
  // mas DataModificacao sempre atualiza. `FiltrarPor: "Modificacao"` (também não documentado em
  // comentário antes, testado e confirmado ao vivo) filtra por esse campo em vez de
  // DataFechamento — é a base da reconciliação de cancelamento (ver reconciliarCancelamentos,
  // sync-runner.ts).
  DataModificacao: string;
  Cidade?: { Nome: string; Estado: string };
  Empresa: string;
  Produtos: DapicVendaPdvProduto[];
};

// Campos reais de /vendaspdv/{id} (detalhe), confirmados em 2026-09-09 com o token leblon —
// a lista não traz NFCE/NFE/IdNotaFiscal, só o detalhe. A maioria das vendas de loja física é
// NFCE (cupom fiscal do consumidor) — nesse caso IdNotaFiscal vem null (o cupom não tem uma
// "nota" ligada, só o número do cupom mesmo). NFE (nota fiscal eletrônica normal, mais rara em
// loja física — devolução/entrada, algumas saídas maiores) vem com IdNotaFiscal preenchido,
// que dá pra cruzar com /notasfiscais/{id} pra pegar a chave de 44 dígitos, se precisar dela.
export type DapicVendaPdvDetalhe = {
  Id: number;
  IdNotaFiscal: number | null;
  NFCE: number | null;
  NFE: number | null;
  CFE: number | null;
  // Achado em 2026-10-01 — ver parseTabelaPrecosLabel acima. Vem como "1 - Tabela varejo".
  IdTabelaPrecos: number | null;
  TabelaPrecos: string | null;
};

// Campos reais de /ordensproducao/produtos, confirmados em 2026-08-10 com o token da Matriz.
// "Id" NÃO é uma chave única por linha (várias linhas de tamanhos diferentes do mesmo produto
// numa mesma ordem repetem o mesmo Id) — usar (IdOrdemProducao, IdGradeProduto) como chave.
export type DapicOrdemProducaoProduto = {
  Id: number;
  IdOrdemProducao: number;
  IdGradeProduto: number;
  IdProduto: number;
  OrdemProducao: string;
  Referencia: string;
  Produto: string;
  Cor?: string;
  Tamanho?: string;
  Grupo: string | null;
  Marca: string | null;
  Colecao: string | null;
  QuantidadeOriginal: number;
  Quantidade: number;
  Status: string;
  DataFinalizacaoProducao: string | null;
  DataEntradaCelula: string | null;
};

// Campos reais de /clientes, confirmados em 2026-08-14. WhatsApp sempre nulo nos dados da TVB.
export type DapicCliente = {
  Id: number;
  NomeRazaoSocial: string;
  Telefone: string | null;
  Celular: string | null;
  WhatsApp: string | null;
  Email: string | null;
  // "YYYY-MM-DD" ou null — nem todo cliente tem, cadastro é opcional no PDV/site.
  DataAniversario: string | null;
  // CPF (pessoa física) ou CNPJ (pessoa jurídica), já formatado com pontuação. Descoberto em
  // 2026-08-28 — pedido do Rodrigo pra aparecer na Ficha do Cliente.
  CpfCnpj: string | null;
  // Vendedor/funcionário responsável pelo cliente no cadastro — descoberto em 2026-09-01,
  // separado do campo Vendedor de cada venda (vendaspdv). Usado pra detectar quando a loja
  // corrige o responsável DEPOIS que uma venda já foi sincronizada com outro vendedor.
  Funcionario: string | null;
};

// Campos reais de /faturas, confirmados em 2026-08-10 com o token cd-atacado. Ao contrário de
// /vendaspdv, Cidade/Estado vêm como string solta (não objeto aninhado).
export type DapicFatura = {
  Status: string;
  Id: number;
  Codigo: string;
  CodigoExterno: string | null;
  DataCadastro: string;
  DataEmissao: string;
  DataFechamento: string | null;
  DataModificacao: string;
  IdCliente: number;
  Cliente: string;
  ClienteFantasia: string | null;
  ValorLiquido: number;
  Cidade: string | null;
  Estado: string | null;
  Empresa: string;
};

// Campos reais de /faturas/{id} (detalhe), confirmados em 2026-09-09. Ao contrário da lista
// (fetchFaturas), traz o bloco Fiscal — Site+Atacado sempre tem chave completa aqui (emissão
// passa pelo próprio DAPIC via Shopify), diferente do cupom NFC-e de loja física.
export type DapicFaturaDetalhe = {
  Id: number;
  Fiscal: {
    IdNotaFiscal: number;
    NumeroNota: number;
    NumeroSerie: number;
    ChaveNotaFiscal: string;
    DataEmissao: string;
  } | null;
  // Achado em 2026-10-01 — ver parseTabelaPrecosLabel acima. Vem como "2 - Tabela atacado".
  IdTabelaPrecos: number | null;
  TabelaPrecos: string | null;
};

// Campos reais de /faturas/{id}/produtos, confirmados em 2026-08-10. Produto vem com a
// referência colada no nome igual /armazenadores/produtos ("CC353427 - Calça Confort Black") —
// precisa de stripReferenciaPrefix() igual o estoque.
export type DapicFaturaProduto = {
  IdProduto: number;
  Grupo: string | null;
  Marca: string | null;
  Colecao: string | null;
  Id: number;
  IdGradeProduto: number;
  Produto: string;
  Cor?: string;
  Tamanho?: string;
  Tipo: string;
  Quantidade: number;
  Valores: {
    ValorUnitario: number;
    ValorTotal: number;
    ValorDesconto: number;
    ValorAcrescimo: number;
    ValorFrete: number;
  };
};

// Campos reais confirmados em 2026-08-11 (tokens cd-atacado e leblon). 7 tabelas no total: Tabela
// varejo, Tabela atacado, Tabela Promocional, Promoção, Black Friday 2025, Transferência (65%),
// Custo — nem todo token vê todas (leblon viu só 5).
export type DapicTabelaPreco = {
  Id: number;
  Codigo: string;
  Descricao: string;
};

export type DapicTabelaPrecoProduto = {
  IdGradeProduto: number;
  Valor: number;
};

export type DapicParcela = {
  IdParcela: number;
  IdConta: number;
  Status: string;
  DataEmissao: string;
  DataVencimento: string;
  Conta: string;
  FormaPagamento: string;
  Pessoa: string;
  PlanoConta: string | null;
  Parcela: number;
  Valor: number;
  ValorPago: number;
  ValorAberto: number;
  ValorMulta: number;
  ValorJuros: number;
  Observacoes: string | null;
  NossoNumeroBoleto: string | null;
};

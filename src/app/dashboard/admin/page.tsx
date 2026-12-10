import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getRawStores, getMarcas, getTabelasPreco } from "@/lib/metrics";
import { TABS, defaultAllowedTabs } from "@/lib/tabs";
import { createUserAction, updateUserAction, resetPasswordAction, deleteUserAction } from "./actions";
import { ForceSyncButton } from "./force-sync-button";
import { RecuperarVendasButton } from "./recuperar-vendas-button";
import { SuccessBanner } from "./success-banner";
import { ApiTokenSection } from "./api-token-section";
import { VendedorToggle } from "./vendedor-toggle";
import { getApiTokenStatus } from "@/lib/api-token";
import { BlackFridayBannerSection } from "./black-friday-banner-section";
import { getBannerStatus } from "@/lib/black-friday-banner";
import { ImportarPrecosBfButton } from "./importar-precos-bf-button";
import { ImportarMetaDiariaBfButton } from "./importar-meta-diaria-bf-button";

// A sincronização manual (ForceSyncButton) chama runSync() direto, que pode levar minutos
// (estoque de 4 lojas + faturas) — sem isso a Server Action tomaria timeout no plano padrão.
// Subido pra 800s (2026-12-09, upgrade pro plano Pro da Vercel): cd-atacado sozinho (~3x maior
// que uma loja física) não terminava dentro de 300s mesmo isolado, sem nenhuma concorrência —
// teto real do plano Hobby, não bug de código. 800s é o máximo do plano Pro.
export const maxDuration = 800;

const ROLES = ["ADMIN", "GESTAO", "VENDEDOR"] as const;

function TabCheckboxes({ name, checked }: { name: string; checked: Set<string> }) {
  const keyedTabs = TABS.filter((t): t is Extract<typeof t, { key: NonNullable<(typeof t)["key"]> }> => t.key !== undefined);
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {keyedTabs.map((t) => (
        <label key={t.key} className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            name={name}
            value={t.key}
            defaultChecked={checked.has(t.key)}
            className="accent-[var(--series-1)]"
          />
          {t.label}
        </label>
      ))}
    </div>
  );
}

// Vazio = sem restrição, vê todas as lojas (mesmo padrão do TabCheckboxes/allowedTabs).
function StoreCheckboxes({
  name,
  checked,
  stores,
}: {
  name: string;
  checked: Set<string>;
  stores: { id: string; name: string }[];
}) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {stores.map((s) => (
        <label key={s.id} className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            name={name}
            value={s.id}
            defaultChecked={checked.has(s.id)}
            className="accent-[var(--series-1)]"
          />
          {s.name}
        </label>
      ))}
    </div>
  );
}

// Mesmo padrão de StoreCheckboxes, genérico pra valor=label (Marca, Tabela de Preço).
function OptionCheckboxes({ name, checked, options }: { name: string; checked: Set<string>; options: string[] }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {options.map((o) => (
        <label key={o} className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            name={name}
            value={o}
            defaultChecked={checked.has(o)}
            className="accent-[var(--series-1)]"
          />
          {o}
        </label>
      ))}
    </div>
  );
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string }>;
}) {
  const user = await getSessionUser();
  if (!user) return null;
  if (user.role !== "ADMIN") redirect("/dashboard");
  const { ok } = await searchParams;

  const [users, stores, marcas, tabelasPreco, apiTokenStatus, vendedores, bannerStatus, precosBfCount, metaDiariaBfCount] = await Promise.all([
    prisma.user.findMany({ orderBy: { createdAt: "asc" } }),
    getRawStores(),
    getMarcas(),
    getTabelasPreco(),
    getApiTokenStatus(),
    prisma.vendedor.findMany({ include: { store: true }, orderBy: [{ store: { name: "asc" } }, { nome: "asc" }] }),
    getBannerStatus(),
    // Achado real em 2026-11-07: as 2 importações de planilha abaixo (PrecoBlackFriday,
    // MetaDiariaBlackFriday) foram testadas no dev e esquecidas em produção — o painel
    // correspondente fica silenciosamente vazio (por design, nunca inventa número), sem nenhum
    // aviso visível de que faltava clicar no botão aqui. Contagem direta mostra isso na hora, sem
    // precisar abrir a Central Black Friday pra notar que "não tem números".
    prisma.precoBlackFriday.count(),
    prisma.metaDiariaBlackFriday.count(),
  ]);
  const vendedoresPorLoja = new Map<string, typeof vendedores>();
  for (const v of vendedores) {
    const list = vendedoresPorLoja.get(v.store.name) ?? [];
    list.push(v);
    vendedoresPorLoja.set(v.store.name, list);
  }

  return (
    <div>
      {ok === "1" && <SuccessBanner message="Salvo com sucesso!" />}
      <h1 className="mb-1 text-lg font-semibold">Administração</h1>
      <p className="mb-6 text-sm text-[var(--text-muted)]">
        Crie logins e escolha quais abas cada pessoa pode ver. Deixar todas as caixinhas de aba
        desmarcadas usa o padrão do papel (Admin/Gestão veem tudo, Vendedor não vê Clientes).
        <strong> Loja, Marca e Tabela de Preço funcionam ao contrário</strong>: nenhuma marcada =
        a pessoa não vê dado nenhum daquela categoria em nenhuma aba. Marque explicitamente tudo
        que ela deve poder ver.
      </p>

      <section className="mb-8 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
        <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Sincronização</h2>
        <p className="mb-3 text-xs text-[var(--text-muted)]">
          Roda a mesma sincronização do cron das 8h/17h, na hora. Dispara o aviso no Telegram do
          mesmo jeito.
        </p>
        <ForceSyncButton />
        <div className="mt-4 border-t border-[var(--border)] pt-4">
          <p className="mb-3 text-xs text-[var(--text-muted)]">
            Reprocessa os últimos 10 dias de vendas (todas as lojas) pra repor venda que não foi
            gravada por falha de sincronização. Seguro clicar mais de uma vez — não duplica.
          </p>
          <RecuperarVendasButton />
        </div>
      </section>

      <BlackFridayBannerSection initialLabel={bannerStatus.label} />

      <section className="mb-8 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
        <h2 className="mb-2 text-sm font-semibold text-[var(--text-primary)]">Preços Black Friday</h2>
        <p className="mb-3 text-xs text-[var(--text-secondary)]">
          Importa/atualiza os preços e descontos reais da Black Friday (painel &quot;vendas por faixa de
          desconto&quot; da Central Black Friday) a partir da planilha mais recente. Seguro clicar mais de
          uma vez — atualiza quem já existe, não duplica.
        </p>
        {precosBfCount === 0 ? (
          <p className="mb-3 rounded-md border border-[var(--status-critical)] bg-[var(--surface-1)] px-3 py-2 text-xs font-medium text-[var(--status-critical)]">
            ⚠️ Nunca importado nesse ambiente — os painéis de desconto na Central Black Friday vão
            aparecer vazios até clicar no botão abaixo.
          </p>
        ) : (
          <p className="mb-3 text-xs text-[var(--text-muted)]">{precosBfCount} produtos cadastrados.</p>
        )}
        <ImportarPrecosBfButton />
      </section>

      <section className="mb-8 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
        <h2 className="mb-2 text-sm font-semibold text-[var(--text-primary)]">Meta diária Black Friday</h2>
        <p className="mb-3 text-xs text-[var(--text-secondary)]">
          Importa/atualiza a meta diária de faturamento (e o real de 2025 pra comparação) do
          painel &quot;Meta vs. Real&quot; da Central Black Friday a partir da planilha mais recente.
          Seguro clicar mais de uma vez — atualiza quem já existe, não duplica.
        </p>
        {metaDiariaBfCount === 0 ? (
          <p className="mb-3 rounded-md border border-[var(--status-critical)] bg-[var(--surface-1)] px-3 py-2 text-xs font-medium text-[var(--status-critical)]">
            ⚠️ Nunca importado nesse ambiente — os painéis &quot;Meta vs. Real&quot; e &quot;CAC diário&quot; na
            Central Black Friday vão aparecer vazios até clicar no botão abaixo.
          </p>
        ) : (
          <p className="mb-3 text-xs text-[var(--text-muted)]">{metaDiariaBfCount} dias cadastrados.</p>
        )}
        <ImportarMetaDiariaBfButton />
      </section>

      <ApiTokenSection
        hasToken={apiTokenStatus.exists}
        updatedAtLabel={
          apiTokenStatus.updatedAt
            ? apiTokenStatus.updatedAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })
            : null
        }
      />

      <section className="mb-8 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
        <h2 className="mb-1 text-sm font-medium text-[var(--text-secondary)]">Vendedores por loja</h2>
        <p className="mb-3 text-xs text-[var(--text-muted)]">
          Controla quem aparece pra seleção em "Sugestão de Contato" e quem pode virar dono de cliente. Desativar
          alguém redistribui a carteira dele, na hora, entre os vendedores ativos restantes da mesma loja — a
          carteira antiga fica marcada como "Ex-cliente de {"{"}nome{"}"}" pros clientes redistribuídos.
        </p>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[...vendedoresPorLoja.entries()].map(([lojaNome, lista]) => (
            <div key={lojaNome} className="rounded-lg border border-[var(--border)] p-3">
              <h3 className="mb-2 text-xs font-medium text-[var(--text-muted)]">{lojaNome}</h3>
              <div className="flex flex-col gap-2">
                {lista.map((v) => (
                  <VendedorToggle key={v.id} vendedorId={v.id} nome={v.nome} ativo={v.ativo} />
                ))}
              </div>
            </div>
          ))}
          {vendedores.length === 0 && (
            <p className="text-sm text-[var(--text-muted)]">Nenhum vendedor cadastrado ainda.</p>
          )}
        </div>
      </section>

      <section className="mb-8 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
        <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Novo usuário</h2>
        <form action={createUserAction} className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-3">
            <input
              name="name"
              placeholder="Nome"
              required
              className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-sm text-[var(--text-primary)]"
              style={{ colorScheme: "light dark" }}
            />
            <input
              name="email"
              type="email"
              placeholder="email@tvbshorts.com"
              required
              className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-sm text-[var(--text-primary)]"
              style={{ colorScheme: "light dark" }}
            />
            <input
              name="password"
              type="text"
              placeholder="Senha inicial"
              required
              className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-sm text-[var(--text-primary)]"
              style={{ colorScheme: "light dark" }}
            />
            <select
              name="role"
              defaultValue="VENDEDOR"
              className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-sm text-[var(--text-primary)]"
              style={{ colorScheme: "light dark" }}
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <input
              type="checkbox"
              name="canSeeFinancials"
              value="true"
              defaultChecked={true}
              className="accent-[var(--series-1)]"
            />
            Ver valores financeiros (receita, custo, margem)
          </label>
          <TabCheckboxes name="tab" checked={new Set()} />
          <StoreCheckboxes name="store" checked={new Set()} stores={stores} />
          <OptionCheckboxes name="marca" checked={new Set()} options={marcas} />
          <OptionCheckboxes name="tabelaPreco" checked={new Set()} options={tabelasPreco} />
          <button
            type="submit"
            className="w-fit rounded-md bg-[var(--series-1)] px-3 py-1.5 text-sm font-medium text-white"
          >
            Criar usuário
          </button>
        </form>
      </section>

      <section className="flex flex-col gap-4">
        {users.map((u) => {
          const effectiveTabs = new Set(u.allowedTabs.length > 0 ? u.allowedTabs : defaultAllowedTabs(u.role));
          return (
            <div key={u.id} className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-medium">{u.name}</div>
                  <div className="text-xs text-[var(--text-muted)]">{u.email}</div>
                </div>
                {u.id !== user.id && (
                  <form action={deleteUserAction}>
                    <input type="hidden" name="userId" value={u.id} />
                    <button
                      type="submit"
                      className="rounded-md border border-[var(--border)] px-2 py-1 text-xs"
                      style={{ color: "var(--status-critical)" }}
                    >
                      Excluir
                    </button>
                  </form>
                )}
              </div>

              <form action={updateUserAction} className="flex flex-col gap-3">
                <input type="hidden" name="userId" value={u.id} />
                <div className="flex items-center gap-2">
                  <label className="text-xs font-medium text-[var(--text-muted)]" htmlFor={`role-${u.id}`}>
                    Papel
                  </label>
                  <select
                    id={`role-${u.id}`}
                    name="role"
                    defaultValue={u.role}
                    className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-sm text-[var(--text-primary)]"
                    style={{ colorScheme: "light dark" }}
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    name="canSeeFinancials"
                    value="true"
                    defaultChecked={u.canSeeFinancials}
                    className="accent-[var(--series-1)]"
                  />
                  Ver valores financeiros (receita, custo, margem)
                </label>
                <TabCheckboxes name="tab" checked={effectiveTabs} />
                <StoreCheckboxes name="store" checked={new Set(u.allowedStores)} stores={stores} />
                <OptionCheckboxes name="marca" checked={new Set(u.allowedMarcas)} options={marcas} />
                <OptionCheckboxes name="tabelaPreco" checked={new Set(u.allowedTabelasPreco)} options={tabelasPreco} />
                <button
                  type="submit"
                  className="w-fit rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
                >
                  Salvar
                </button>
              </form>

              <form action={resetPasswordAction} className="mt-3 flex items-center gap-2 border-t border-[var(--gridline)] pt-3">
                <input type="hidden" name="userId" value={u.id} />
                <label className="text-xs font-medium text-[var(--text-muted)]" htmlFor={`pass-${u.id}`}>
                  Nova senha
                </label>
                <input
                  id={`pass-${u.id}`}
                  name="password"
                  type="text"
                  placeholder="Nova senha"
                  className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-sm text-[var(--text-primary)]"
                  style={{ colorScheme: "light dark" }}
                />
                <button
                  type="submit"
                  className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
                >
                  Trocar senha
                </button>
              </form>
            </div>
          );
        })}
      </section>
    </div>
  );
}

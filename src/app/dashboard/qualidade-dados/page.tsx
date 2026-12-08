import { getSessionUser } from "@/lib/auth";
import { getHistoricoSync } from "@/lib/metrics";
import { requireTabAccess } from "@/lib/tabs";
import { StatTile } from "../stat-tile";

const LABEL_FONTE: Record<string, string> = {
  SALES: "Vendas",
  STOCK: "Estoque",
  RETURNS: "Devoluções",
  PRODUCTION: "Produção",
  GIFTS: "Brindes",
  META_ADS: "Meta Ads",
  GA4: "Google Analytics",
};

function formatDateTime(date: Date) {
  return new Date(date).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
}

function formatDuracao(ms: number | null) {
  if (ms == null) return "—";
  const segundos = Math.round(ms / 1000);
  if (segundos < 60) return `${segundos}s`;
  return `${Math.floor(segundos / 60)}min ${segundos % 60}s`;
}

const JANELA_DIAS = 14;

export default async function QualidadeDadosPage() {
  const user = await getSessionUser();
  if (!user) return null;
  requireTabAccess(user, user.role, "qualidade-dados");

  const historico = await getHistoricoSync(JANELA_DIAS);

  return (
    <div>
      <h1 className="mb-1 text-lg font-semibold text-[var(--text-primary)]">Qualidade de Dados</h1>
      <p className="mb-6 max-w-3xl text-sm text-[var(--text-muted)]">
        Histórico de sincronização dos últimos {JANELA_DIAS} dias, por fonte — o indicador no topo da tela só mostra
        a <strong>última</strong> tentativa de cada fonte; aqui dá pra ver tendência (falha isolada vs. sequência
        real de falhas) e o histórico de mensagens de erro, pra não depender de abrir o banco.
      </p>

      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {historico.porFonte.map((f) => (
          <div
            key={f.source}
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
          >
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-medium text-[var(--text-primary)]">{LABEL_FONTE[f.source] ?? f.source}</h2>
              <span
                className="h-2 w-2 rounded-full"
                style={{
                  backgroundColor:
                    f.taxaSucessoPct == null
                      ? "var(--text-muted)"
                      : f.taxaSucessoPct >= 95
                        ? "var(--status-good)"
                        : f.taxaSucessoPct >= 80
                          ? "var(--status-warning)"
                          : "var(--status-critical)",
                }}
              />
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="text-lg font-semibold tabular-nums text-[var(--text-primary)]">{f.totalTentativas}</div>
                <div className="text-[10px] text-[var(--text-muted)]">tentativas</div>
              </div>
              <div>
                <div
                  className="text-lg font-semibold tabular-nums"
                  style={{ color: f.totalFalhas > 0 ? "var(--status-critical)" : "var(--text-primary)" }}
                >
                  {f.totalFalhas}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">falhas</div>
              </div>
              <div>
                <div className="text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                  {f.taxaSucessoPct != null ? `${f.taxaSucessoPct.toFixed(0)}%` : "—"}
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">sucesso</div>
              </div>
            </div>
            <div className="mt-2 text-xs text-[var(--text-muted)]">Duração média: {formatDuracao(f.duracaoMediaMs)}</div>
          </div>
        ))}
        {historico.porFonte.length === 0 && (
          <p className="text-sm text-[var(--text-muted)]">Nenhuma sincronização registrada nos últimos {JANELA_DIAS} dias.</p>
        )}
      </div>

      <section>
        <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">
          Falhas recentes
          {historico.totalFalhasNaJanela > 0 && (
            <span className="ml-2 rounded-full bg-[var(--border)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
              {historico.totalFalhasNaJanela}
            </span>
          )}
        </h2>
        {
          // Achado da auditoria "evolução completa": a lista abaixo mostra só as 50 mais
          // recentes (ver falhasRecentes em core.ts), mas o badge acima já usa o total real
          // (totalFalhasNaJanela) — esse aviso cobre o caso raro de o total passar de 50, pra
          // nunca esconder que a lista está incompleta.
          historico.totalFalhasNaJanela > historico.falhasRecentes.length && (
            <p className="mb-2 text-xs text-[var(--status-warning)]">
              Mostrando as 50 falhas mais recentes de {historico.totalFalhasNaJanela} no total da janela.
            </p>
          )
        }
        {historico.falhasRecentes.length === 0 ? (
          <StatTile label="Falhas nos últimos 14 dias" value="0" status="good" />
        ) : (
          <div className="overflow-x-auto overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-[var(--gridline)] text-left text-[var(--text-muted)]">
                  <th className="px-4 py-2 font-medium">Fonte</th>
                  <th className="px-4 py-2 font-medium">Início</th>
                  <th className="px-4 py-2 font-medium">Fim</th>
                  <th className="px-4 py-2 font-medium">Mensagem</th>
                </tr>
              </thead>
              <tbody>
                {historico.falhasRecentes.map((f, i) => (
                  <tr key={i} className="border-b border-[var(--gridline)] last:border-0 hover:bg-[var(--page-plane)]">
                    <td className="px-4 py-2 font-medium">{LABEL_FONTE[f.source] ?? f.source}</td>
                    <td className="px-4 py-2">{formatDateTime(f.startedAt)}</td>
                    <td className="px-4 py-2">{f.finishedAt ? formatDateTime(f.finishedAt) : "—"}</td>
                    <td className="px-4 py-2 text-[var(--text-muted)]">{f.message ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

import Link from "next/link";
import { getHistoricoMetaComercial } from "@/lib/metrics";

const MES_NOMES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

function formatMoeda(v: number | null) {
  return v == null ? "—" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

// Mesmo padrão de detalhamento-modal.tsx (Mapa de Compras): Server Component dirigido por
// searchParams (?historico=storeId), "Fechar" é um Link removendo o param — consistente com o
// resto do app server-rendered, sem client-fetch pra abrir um modal.
export async function HistoricoMetaModal({
  storeId,
  nomeCanal,
  ano,
  mes,
  fecharHref,
}: {
  storeId: string;
  nomeCanal: string;
  ano: number;
  mes: number;
  fecharHref: string;
}) {
  const historico = await getHistoricoMetaComercial(storeId, ano, mes);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <Link href={fecharHref} className="absolute inset-0 bg-black/60" aria-label="Fechar" />
      <div className="relative max-h-[80vh] w-full max-w-md overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--gridline)] px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">
            Histórico — {nomeCanal} · {MES_NOMES[mes - 1]}/{ano}
          </h3>
          <Link href={fecharHref} className="text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]" aria-label="Fechar">
            ✕
          </Link>
        </div>
        <div className="p-4">
          {historico.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">Nenhuma alteração registrada ainda — a meta atual é a primeira definida.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {historico.map((h) => (
                <li key={h.id} className="rounded-md border border-[var(--gridline)] p-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="tabular-nums">
                      {formatMoeda(h.valorAnterior)} → <strong className="text-[var(--text-primary)]">{formatMoeda(h.valorNovo)}</strong>
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">{h.alteradoEm.toLocaleString("pt-BR")}</span>
                  </div>
                  {h.alteradoPor && <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">por {h.alteradoPor}</div>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

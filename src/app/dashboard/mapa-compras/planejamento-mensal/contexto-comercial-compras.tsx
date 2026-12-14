import Link from "next/link";
import type { ContextoComercialMes } from "@/lib/metrics";

function formatMoeda(v: number | null) {
  return v == null ? "—" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
}
function formatPct(v: number | null) {
  return v == null ? "—" : `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
}

// Parte 5 (pedido do Rodrigo, 2026-12-11) — ponte visual entre Metas Comerciais e Mapa de
// Compras. Rótulo "apoio à decisão" é deliberado e fixo: este bloco NUNCA entra no cálculo de
// sugestão de compra (MatrizCompras/ConfirmarDecisaoForm não leem isto), só dá contexto pro
// comprador decidir com mais informação.
export function ContextoComercialCompras({ contexto }: { contexto: ContextoComercialMes }) {
  const statusAtingimento =
    contexto.percentualAtingimentoGeral == null ? undefined : contexto.percentualAtingimentoGeral >= 100 ? "var(--status-good)" : contexto.percentualAtingimentoGeral >= 70 ? "var(--status-warning)" : "var(--status-critical)";

  return (
    <details className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface-1)]">
      <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-[var(--text-secondary)]">
        Contexto comercial — apoio à decisão, não altera a sugestão de compra
      </summary>
      <div className="border-t border-[var(--border)] p-4">
        {contexto.metaTotal == null ? (
          <p className="text-xs text-[var(--text-muted)]">
            Nenhuma meta cadastrada em{" "}
            <Link href="/dashboard/metas-comerciais" className="text-[var(--series-1)] hover:underline">
              Metas Comerciais
            </Link>{" "}
            para o mês atual — sem meta, não há referência de ritmo ou projeção aqui.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <p className="text-[10px] font-medium text-[var(--text-muted)]">META DO MÊS</p>
                <p className="text-sm font-semibold text-[var(--text-primary)]">{formatMoeda(contexto.metaTotal)}</p>
              </div>
              <div>
                <p className="text-[10px] font-medium text-[var(--text-muted)]">REALIZADO</p>
                <p className="text-sm font-semibold text-[var(--text-primary)]">{formatMoeda(contexto.realizadoTotal)}</p>
              </div>
              <div>
                <p className="text-[10px] font-medium text-[var(--text-muted)]">% ATINGIMENTO</p>
                <p className="text-sm font-semibold" style={{ color: statusAtingimento }}>
                  {formatPct(contexto.percentualAtingimentoGeral)}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-medium text-[var(--text-muted)]">FALTA PARA A META</p>
                <p className="text-sm font-semibold text-[var(--text-primary)]">{formatMoeda(contexto.faltaTotal)}</p>
              </div>
            </div>
            {contexto.mesVigente ? (
              <p className="mt-3 text-xs text-[var(--text-secondary)]">
                {contexto.ritmoNecessario != null ? (
                  <>
                    Ritmo necessário pra bater a meta: <strong>{formatMoeda(contexto.ritmoNecessario)}/dia</strong> nos próximos{" "}
                    <strong>{contexto.diasRestantes}</strong> dia(s). Projeção de fechamento no ritmo atual:{" "}
                    <strong>{formatMoeda(contexto.projecaoFechamento)}</strong>.
                  </>
                ) : (
                  "Meta já atingida neste mês."
                )}
              </p>
            ) : (
              <p className="mt-3 text-xs text-[var(--text-muted)]">Ritmo e projeção só são calculados pro mês vigente.</p>
            )}
            <p className="mt-3 text-[11px] text-[var(--text-muted)]">
              Ver detalhes por canal e histórico em{" "}
              <Link href="/dashboard/metas-comerciais?aba=desempenho" className="text-[var(--series-1)] hover:underline">
                Metas Comerciais → Desempenho
              </Link>
              .
            </p>
          </>
        )}
      </div>
    </details>
  );
}

import type { AlertaEstruturado } from "@/lib/metrics";

// Moldura compartilhada de alerta estruturado (missão "evolução completa", Pilar IV, item #10 da
// matriz de priorização, 2026-12) — "problema + evidência + impacto + recomendação", sempre o
// mesmo formato em qualquer tela que usar. A tela monta o AlertaEstruturado (via função pura, ex:
// construirAlertaEstoqueMinimo em estoque-minimo-manual.ts); este componente só renderiza, nunca
// decide texto/severidade.
const COR_SEVERIDADE: Record<AlertaEstruturado["severidade"], string> = {
  critical: "var(--status-critical)",
  warning: "var(--status-warning)",
};

export function AlertCard({ alerta }: { alerta: AlertaEstruturado }) {
  return (
    <div
      className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
      style={{ borderLeftWidth: 3, borderLeftColor: COR_SEVERIDADE[alerta.severidade] }}
    >
      <div className="mb-2 flex items-start gap-2">
        <span
          aria-hidden
          className="mt-1 h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: COR_SEVERIDADE[alerta.severidade] }}
        />
        <p className="text-sm font-medium text-[var(--text-primary)]">{alerta.problema}</p>
      </div>
      <ul className="mb-2 ml-4 list-disc space-y-0.5 text-xs text-[var(--text-secondary)]">
        {alerta.evidencia.map((e, i) => (
          <li key={i}>{e}</li>
        ))}
      </ul>
      <p className="mb-1 text-xs text-[var(--text-secondary)]">
        <strong className="text-[var(--text-primary)]">Impacto:</strong> {alerta.impacto}
      </p>
      <p className="mb-2 text-xs text-[var(--text-secondary)]">
        <strong className="text-[var(--text-primary)]">Recomendação:</strong> {alerta.recomendacao}
      </p>
      <a href={alerta.href} className="text-xs text-[var(--series-1)] hover:underline">
        Ver dados e editar →
      </a>
    </div>
  );
}

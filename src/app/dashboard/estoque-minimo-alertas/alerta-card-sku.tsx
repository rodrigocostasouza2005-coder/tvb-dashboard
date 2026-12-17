import type { ItemMinimoManual } from "@/lib/metrics";
import { construirAlertaEstoqueMinimo } from "@/lib/metrics";
import { MiniStatTile } from "../stat-tile";
import { NIVEL_COR, NIVEL_LABEL, formatNumero } from "../estoque-minimo-manual/format";

// Card compacto por SKU, específico desta tela (redesign visual, pedido do Rodrigo, 2026-12-16).
// Não é AlertCard (../alert-card.tsx) — aquele é a moldura genérica "problema/evidência/impacto/
// recomendação" pensada pra ser reutilizada em outras telas (Pilar IV, item #10), e este redesign é
// deliberadamente mais denso/visual (progresso + mini-stats), só pra esta tela. Mesmo assim reaproveita
// a LÓGICA de texto de construirAlertaEstoqueMinimo (impacto/recomendação/href) — nunca duplica a
// regra de quando é crítico vs atenção, só consome o resultado já decidido por ela.

function formatDias(dias: number | null): string {
  if (dias == null) return "—";
  return `${dias.toFixed(0)} dia${Math.abs(dias) >= 2 ? "s" : ""}`;
}

export function AlertaCardSku({ item }: { item: ItemMinimoManual }) {
  const alerta = construirAlertaEstoqueMinimo(item);
  // item só chega aqui já filtrado pra CRITICO/ATENCAO (ver filtros-alertas.tsx) — alerta nunca é
  // null de verdade, a guarda abaixo é só pro tipo.
  if (!alerta) return null;

  const cor = NIVEL_COR[item.nivelAlerta];
  const minimo = item.minimoDefinido ?? 0;
  const faltante = Math.max(0, -(item.diferenca ?? 0));
  const coberturaPct = item.percentualCobertura != null ? Math.max(0, Math.min(100, item.percentualCobertura)) : null;
  const localizacoesComEstoque = item.porLoja.filter((l) => l.estoqueAtual > 0).length;

  return (
    <div
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
      style={{ borderLeftWidth: 3, borderLeftColor: cor }}
    >
      {/* Identificação: produto, cor, tamanho, SKU */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-[var(--text-primary)]" title={item.produto}>
            {item.produto}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-[var(--text-secondary)]">
            {item.cor && <span>{item.cor}</span>}
            <span>{item.tamanho ?? "—"}</span>
            <span className="text-[var(--text-muted)]">· {item.cod}</span>
          </p>
        </div>
        <span
          className="shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold"
          style={{ backgroundColor: `color-mix(in srgb, ${cor} 15%, transparent)`, color: cor }}
        >
          {NIVEL_LABEL[item.nivelAlerta]}
        </span>
      </div>

      {/* Barra de progresso: estoque consolidado vs. mínimo */}
      <div>
        <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>
            <strong className="text-[var(--text-primary)]">{formatNumero(item.estoqueConsolidado)}</strong> / {formatNumero(minimo)} un.
          </span>
          <span>{coberturaPct != null ? `${coberturaPct.toFixed(0)}%` : "—"}</span>
        </div>
        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--gridline)]">
          <div
            className="h-full rounded-full"
            style={{ width: `${coberturaPct ?? 0}%`, backgroundColor: cor }}
          />
        </div>
      </div>

      {/* Indicadores numéricos em destaque */}
      <div className="grid grid-cols-3 gap-1.5">
        <MiniStatTile label="Velocidade" value={`${item.velocidadeDiariaConsolidada.toFixed(1)}/dia`} />
        <MiniStatTile label="Produção" value={item.tempoMedioProducaoDias != null ? formatDias(item.tempoMedioProducaoDias) : "—"} />
        <MiniStatTile label="Faltam" value={`${formatNumero(faltante)} un.`} tone={faltante > 0 ? "critical" : "default"} />
      </div>

      {/* Recomendação de ação (texto já decidido por construirAlertaEstoqueMinimo) */}
      <p className="text-xs text-[var(--text-secondary)]">{alerta.recomendacao}</p>

      {/* Detalhe adicional (porLoja) — fechado por padrão, mantém o card limpo */}
      <details className="group/detalhe text-xs">
        <summary className="cursor-pointer list-none text-[var(--text-muted)] hover:text-[var(--text-secondary)] [&::-webkit-details-marker]:hidden">
          <span className="inline-block transition-transform group-open/detalhe:rotate-90">▸</span>{" "}
          Ver por loja/CD ({localizacoesComEstoque})
        </summary>
        <div className="mt-2 flex flex-col gap-1 border-t border-[var(--gridline)] pt-2">
          <p className="text-[var(--text-secondary)]">{alerta.impacto}</p>
          {item.diasAteCruzarMinimo != null && (
            <p className="text-[var(--text-muted)]">Projeção: cruza o mínimo em {formatDias(item.diasAteCruzarMinimo)}.</p>
          )}
          <ul className="mt-1 flex flex-col gap-0.5">
            {item.porLoja.map((l) => (
              <li key={l.storeId} className="flex items-center justify-between gap-2 text-[var(--text-secondary)]">
                <span className="truncate">{l.storeName}</span>
                <span className="tabular-nums text-[var(--text-primary)]">{formatNumero(l.estoqueAtual)} un.</span>
              </li>
            ))}
          </ul>
        </div>
      </details>

      <a href={alerta.href} className="text-xs font-medium text-[var(--series-1)] hover:underline">
        Ver dados e editar →
      </a>
    </div>
  );
}

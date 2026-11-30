import type { VisaoConsolidadaCompras } from "@/lib/metrics";
import { StatTile } from "../../stat-tile";
import { formatNumero } from "./format";

// Visão consolidada (seção 7 do pedido) — pedido do Rodrigo (2026-11-29): tirar tudo que é
// verba/orçamento/priorização financeira daqui, foco só em quantidade física. A tabela completa
// por grupo mora no modo "Por grupo" (ModoToggle).
export function ConsolidadoView({ visao }: { visao: VisaoConsolidadaCompras; canEdit: boolean }) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label="Quantidade total sugerida" value={formatNumero(visao.quantidadeTotalSugerida)} />
      </div>
    </div>
  );
}

import type { VisaoConsolidadaCompras } from "@/lib/metrics";
import { StatTile } from "../../stat-tile";
import { formatNumero } from "./format";

// Visão consolidada (seção 7 do pedido) — pedido do Rodrigo (2026-11-29): tirar tudo que é
// verba/orçamento/priorização financeira daqui, foco só em quantidade física. A tabela completa
// por grupo mora no modo "Por grupo" (ModoToggle).
export function ConsolidadoView({ visao }: { visao: VisaoConsolidadaCompras; canEdit: boolean }) {
  const pctComAviso = visao.totalRecomendacoes > 0 ? (visao.recomendacoesComAviso / visao.totalRecomendacoes) * 100 : null;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label="Quantidade total sugerida" value={formatNumero(visao.quantidadeTotalSugerida)} />
        {/* Confiabilidade (não é valor financeiro — quantidade/qualidade de dado, por isso cabe
            aqui mesmo com a decisão de 2026-11-29 de tirar verba/orçamento desta tela) — quantas
            recomendações hoje rodam com pelo menos 1 premissa assumida (lead time/estoque de
            segurança não cadastrado, histórico insuficiente, etc). */}
        {pctComAviso != null && (
          <StatTile
            label="Recomendações com premissa assumida"
            value={`${visao.recomendacoesComAviso} de ${visao.totalRecomendacoes}`}
            subValue={`${pctComAviso.toFixed(0)}% — ver "avisos" em cada recomendação pro motivo`}
            status={pctComAviso > 50 ? "warning" : undefined}
          />
        )}
      </div>
    </div>
  );
}

import { StatTile } from "../stat-tile";
import { AtingimentoCanalChart } from "./atingimento-canal-chart";
import { EvolucaoDiariaChart } from "./evolucao-diaria-chart";
import type { DesempenhoComercialMes, PontoEvolucaoDiaria } from "@/lib/metrics";

function formatMoeda(v: number | null) {
  return v == null ? "—" : v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}
function formatPct(v: number | null) {
  return v == null ? "—" : `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
}

// Dashboard de Desempenho Comercial (pedido do Rodrigo, 2026-12-11, Parte 4) — KPIs + por canal +
// ritmo de vendas + gráficos, tudo a partir de getDesempenhoComercialMes/getEvolucaoDiariaMes
// (desempenho-comercial.ts) — nenhum cálculo novo aqui, só apresentação.
export function DesempenhoView({ desempenho, evolucaoDiaria }: { desempenho: DesempenhoComercialMes; evolucaoDiaria: PontoEvolucaoDiaria[] }) {
  const { ritmo } = desempenho;
  const statusAtingimento =
    desempenho.percentualAtingimentoTotal == null ? undefined : desempenho.percentualAtingimentoTotal >= 100 ? "good" : desempenho.percentualAtingimentoTotal >= 70 ? "warning" : "critical";

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        <StatTile label="META TOTAL DO MÊS" value={formatMoeda(desempenho.metaTotal)} />
        <StatTile label="REALIZADO" value={formatMoeda(desempenho.realizadoTotal)} />
        <StatTile label="% ATINGIMENTO" value={formatPct(desempenho.percentualAtingimentoTotal)} status={statusAtingimento} />
        <StatTile label="FALTA PARA A META" value={formatMoeda(desempenho.faltaTotal)} />
        <StatTile
          label="PROJEÇÃO DE FECHAMENTO"
          value={formatMoeda(ritmo.projecaoFechamento)}
          subValue={ritmo.mesVigente ? undefined : "só calculada pro mês vigente"}
        />
      </div>

      {/* Ritmo de vendas (pedido explícito, com o exemplo exato do Rodrigo: falta ÷ dias
          restantes) — só aparece no mês vigente, nunca um número fabricado pro passado/futuro. */}
      {ritmo.mesVigente && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
          <h2 className="mb-1 text-sm font-medium text-[var(--text-secondary)]">Ritmo de Vendas</h2>
          {ritmo.ritmoNecessario == null ? (
            <p className="text-xs text-[var(--text-muted)]">Sem meta cadastrada neste mês — não dá pra calcular ritmo necessário.</p>
          ) : (
            <p className="text-sm text-[var(--text-primary)]">
              Faltam <strong>{formatMoeda(desempenho.faltaTotal)}</strong> para a meta, com{" "}
              <strong>{ritmo.diasRestantesParaRitmo}</strong> dia(s) restante(s) (incluindo hoje) — ritmo necessário de{" "}
              <strong style={{ color: "var(--series-1)" }}>{formatMoeda(ritmo.ritmoNecessario)}/dia</strong>.
            </p>
          )}
        </div>
      )}

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
        <h2 className="mb-2 text-sm font-medium text-[var(--text-secondary)]">Desempenho por Canal</h2>
        <AtingimentoCanalChart canais={desempenho.canais} />
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--gridline)] text-[var(--text-muted)]">
                <th className="px-2 py-1.5 font-medium">Canal</th>
                <th className="px-2 py-1.5 text-right font-medium">Meta</th>
                <th className="px-2 py-1.5 text-right font-medium">Realizado</th>
                <th className="px-2 py-1.5 text-right font-medium">% Atingimento</th>
                <th className="px-2 py-1.5 text-right font-medium">Falta</th>
              </tr>
            </thead>
            <tbody>
              {desempenho.canais.map((c) => (
                <tr key={c.storeId} className="border-b border-[var(--gridline)] last:border-0">
                  <td className="px-2 py-1.5 font-medium text-[var(--text-primary)]">{c.nome}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatMoeda(c.metaMes)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatMoeda(c.realizado)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatPct(c.percentualAtingimento)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{formatMoeda(c.falta)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
        <h2 className="mb-2 text-sm font-medium text-[var(--text-secondary)]">Evolução Diária do Faturamento</h2>
        <EvolucaoDiariaChart pontos={evolucaoDiaria} />
      </div>
    </div>
  );
}

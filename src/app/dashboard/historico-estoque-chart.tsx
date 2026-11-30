"use client";

import { useMemo, useState } from "react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import type { HistoricoEstoqueResultado } from "@/lib/metrics";

const SERIE_DEF = [
  { key: "total", label: "Total", cor: "var(--text-primary)", largura: 3 },
  { key: "lojas", label: "Lojas (3)", cor: "var(--series-1)", largura: 2 },
  { key: "cd", label: "CD", cor: "var(--series-2)", largura: 2 },
  { key: "atacado", label: "Atacado", cor: "var(--status-good)", largura: 2 },
] as const;

function formatData(iso: string) {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y.slice(2)}`;
}

// Histórico de estoque por canal (pedido do Rodrigo, 2026-11-30) — componente ÚNICO reusado na
// Área Estoque e no Mapa de Compras, pra nunca ter 2 visuais divergentes pro mesmo dado. Recebe o
// resultado JÁ CALCULADO de getHistoricoEstoquePorCanal — nenhum cálculo acontece aqui, só
// apresentação (gráfico/tabela) e toggle de série visível.
export function HistoricoEstoqueChart({ resultado, titulo = "Histórico de Estoque por Canal" }: { resultado: HistoricoEstoqueResultado; titulo?: string }) {
  const [modo, setModo] = useState<"grafico" | "tabela">("grafico");
  const [seriesOcultas, setSeriesOcultas] = useState<Set<string>>(new Set());

  const dados = useMemo(() => resultado.pontos.map((p) => ({ ...p, dataFmt: formatData(p.data) })), [resultado.pontos]);

  const variacao = useMemo(() => {
    const primeiro = resultado.pontos[0];
    const ultimo = resultado.pontos[resultado.pontos.length - 1];
    if (!primeiro || !ultimo || primeiro === ultimo) return null;
    return ultimo.total - primeiro.total;
  }, [resultado.pontos]);

  function toggleSerie(key: string) {
    setSeriesOcultas((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  if (resultado.pontos.length === 0) {
    return (
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
        <h2 className="mb-1 text-sm font-medium text-[var(--text-secondary)]">{titulo}</h2>
        <p className="text-xs text-[var(--text-muted)]">Sem histórico real disponível ainda para este recorte.</p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium text-[var(--text-secondary)]">{titulo}</h2>
          <p className="text-[11px] text-[var(--text-muted)]">
            Histórico real desde {resultado.primeiroDiaReal && formatData(resultado.primeiroDiaReal)} até{" "}
            {resultado.ultimoDiaReal && formatData(resultado.ultimoDiaReal)} ({resultado.totalDiasReais} dia{resultado.totalDiasReais === 1 ? "" : "s"} real
            {resultado.totalDiasReais === 1 ? "" : "is"})
            {variacao != null && (
              <> · Variação no período: {variacao > 0 ? "+" : ""}{variacao.toLocaleString("pt-BR")} un.</>
            )}
          </p>
        </div>
        <div className="flex gap-1 rounded-md border border-[var(--border)] p-0.5">
          <button
            type="button"
            onClick={() => setModo("grafico")}
            className={`rounded px-2 py-1 text-[11px] font-medium ${modo === "grafico" ? "bg-[var(--page-plane)] text-[var(--text-primary)]" : "text-[var(--text-muted)]"}`}
          >
            Gráfico
          </button>
          <button
            type="button"
            onClick={() => setModo("tabela")}
            className={`rounded px-2 py-1 text-[11px] font-medium ${modo === "tabela" ? "bg-[var(--page-plane)] text-[var(--text-primary)]" : "text-[var(--text-muted)]"}`}
          >
            Tabela
          </button>
        </div>
      </div>

      <div className="mb-2 flex flex-wrap gap-3">
        {SERIE_DEF.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => toggleSerie(s.key)}
            className="flex items-center gap-1.5 text-[11px]"
            style={{ opacity: seriesOcultas.has(s.key) ? 0.4 : 1 }}
          >
            <span className="h-2 w-2 rounded-full" style={{ background: s.cor }} />
            <span className="text-[var(--text-secondary)]">{s.label}</span>
          </button>
        ))}
      </div>

      {modo === "grafico" ? (
        <ResponsiveContainer width="100%" height={280}>
          <LineChart data={dados} margin={{ top: 4, right: 12, left: 0, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--gridline)" vertical={false} />
            <XAxis dataKey="dataFmt" tick={{ fill: "var(--text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fill: "var(--text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} width={48} label={{ value: "peças", angle: -90, position: "insideLeft", fontSize: 10, fill: "var(--text-muted)" }} />
            <Tooltip
              contentStyle={{ background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
              formatter={(value) => (typeof value === "number" ? value.toLocaleString("pt-BR") : value)}
            />
            <Legend wrapperStyle={{ fontSize: 11, color: "var(--text-secondary)" }} />
            {SERIE_DEF.filter((s) => !seriesOcultas.has(s.key)).map((s) => (
              <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.cor} strokeWidth={s.largura} dot={{ r: 3 }} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] border-collapse text-xs">
            <thead>
              <tr className="border-b border-[var(--gridline)] text-left text-[var(--text-muted)]">
                <th className="px-3 py-2 font-medium">Data</th>
                {SERIE_DEF.filter((s) => !seriesOcultas.has(s.key)).map((s) => (
                  <th key={s.key} className="px-3 py-2 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dados.map((p) => (
                <tr key={p.data} className="border-b border-[var(--gridline)] last:border-0">
                  <td className="px-3 py-2 tabular-nums text-[var(--text-primary)]">{p.dataFmt}</td>
                  {SERIE_DEF.filter((s) => !seriesOcultas.has(s.key)).map((s) => (
                    <td key={s.key} className="px-3 py-2 text-right tabular-nums text-[var(--text-secondary)]">
                      {p[s.key].toLocaleString("pt-BR")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

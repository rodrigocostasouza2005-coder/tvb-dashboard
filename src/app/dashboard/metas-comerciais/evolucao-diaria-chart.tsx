"use client";

import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import type { PontoEvolucaoDiaria } from "@/lib/metrics";

function formatMoeda(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
}
function formatDia(dia: string) {
  return dia.slice(8, 10); // só o número do dia, eixo já tem o mês/ano no título do card
}

// Meta acumulada (linear — meta mensal dividida igualmente pelos dias, NUNCA dado observado,
// rótulo deixa isso explícito) x realizado acumulado — serve tanto "evolução diária do
// faturamento" quanto "meta acumulada vs realizado acumulado" (mesmo gráfico, mesma escala R$).
export function EvolucaoDiariaChart({ pontos }: { pontos: PontoEvolucaoDiaria[] }) {
  if (pontos.length === 0) return <p className="text-xs text-[var(--text-muted)]">Sem dado suficiente para este mês.</p>;
  const temMeta = pontos.some((p) => p.metaLinearAcumulada != null);

  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={pontos} margin={{ top: 8, right: 8, left: 0, bottom: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--gridline)" vertical={false} />
        <XAxis dataKey="dia" tickFormatter={formatDia} tick={{ fill: "var(--text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} />
        <YAxis tick={{ fill: "var(--text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} width={56} tickFormatter={(v) => formatMoeda(v)} />
        <Tooltip
          contentStyle={{ background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
          labelFormatter={(dia) => `Dia ${formatDia(String(dia ?? ""))}`}
          formatter={(value) => formatMoeda(Number(value ?? 0))}
        />
        <Legend wrapperStyle={{ fontSize: 11, color: "var(--text-secondary)" }} />
        <Line type="monotone" dataKey="realizadoAcumulado" name="Realizado (acumulado)" stroke="var(--series-1)" strokeWidth={2} dot={false} />
        {temMeta && (
          <Line type="monotone" dataKey="metaLinearAcumulada" name="Meta (linear, referência)" stroke="var(--text-secondary)" strokeDasharray="5 3" strokeWidth={2} dot={false} />
        )}
      </LineChart>
    </ResponsiveContainer>
  );
}

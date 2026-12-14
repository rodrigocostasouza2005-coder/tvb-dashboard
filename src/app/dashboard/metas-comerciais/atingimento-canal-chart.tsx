"use client";

import { BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from "recharts";
import type { DesempenhoComercialCanal } from "@/lib/metrics";

function formatMoeda(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
}

// Desempenho por canal — meta x realizado (barras pareadas, mesma escala R$ pros 2, nunca
// dual-axis) + cor da barra de realizado por situação de atingimento, mesma convenção de cor já
// usada no resto do app (status-good/warning/critical). Serve tanto "atingimento por canal"
// quanto "comparativo entre canais" (mesmo gráfico, 2 leituras).
export function AtingimentoCanalChart({ canais }: { canais: DesempenhoComercialCanal[] }) {
  const data = canais.map((c) => ({
    nome: c.nome,
    meta: c.metaMes ?? 0,
    realizado: c.realizado,
    cor: c.metaMes == null ? "var(--text-muted)" : c.percentualAtingimento != null && c.percentualAtingimento >= 100 ? "var(--status-good)" : c.percentualAtingimento != null && c.percentualAtingimento >= 70 ? "var(--status-warning)" : "var(--status-critical)",
  }));

  return (
    <ResponsiveContainer width="100%" height={280}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--gridline)" vertical={false} />
        <XAxis dataKey="nome" tick={{ fill: "var(--text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} />
        <YAxis tick={{ fill: "var(--text-muted)", fontSize: 11 }} axisLine={false} tickLine={false} width={56} tickFormatter={(v) => formatMoeda(v)} />
        <Tooltip
          contentStyle={{ background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
          formatter={(value) => formatMoeda(Number(value ?? 0))}
        />
        <Legend wrapperStyle={{ fontSize: 11, color: "var(--text-secondary)" }} />
        <Bar dataKey="meta" name="Meta" fill="var(--text-muted)" radius={[2, 2, 0, 0]} maxBarSize={28} />
        <Bar dataKey="realizado" name="Realizado" radius={[2, 2, 0, 0]} maxBarSize={28}>
          {data.map((d, i) => (
            <Cell key={i} fill={d.cor} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

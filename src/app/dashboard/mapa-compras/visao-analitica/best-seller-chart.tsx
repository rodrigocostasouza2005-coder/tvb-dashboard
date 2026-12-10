"use client";

import { PieChart, Pie, Cell, Tooltip, ResponsiveContainer } from "recharts";

type Resumo = { totalBs: number; totalNaoBs: number };

const COR_BS = "var(--status-good)";
const COR_NAO_BS = "var(--text-secondary)";

// Best Seller x Não Best Seller (seção 5.4 do briefing) — donut de participação na venda líquida
// do recorte (pedido do Rodrigo, 2026-12-10: imagem de referência do redesign original mostrava
// donut, não linha por tamanho — a comparação por tamanho já fica coberta por "Distribuição da
// Grade"/"Detalhamento por Tamanho" ao lado, então virou dado morto quando só exibido aqui).
export function BestSellerChart({ resumo }: { resumo: Resumo }) {
  const total = resumo.totalBs + resumo.totalNaoBs;
  if (total === 0) return <p className="text-xs text-[var(--text-muted)]">Sem dado suficiente para este recorte.</p>;

  const pctBs = Math.round((resumo.totalBs / total) * 1000) / 10;
  const pctNaoBs = Math.round((resumo.totalNaoBs / total) * 1000) / 10;
  const data = [
    { nome: "Best Seller", valor: resumo.totalBs, pct: pctBs, cor: COR_BS },
    { nome: "Não Best Seller", valor: resumo.totalNaoBs, pct: pctNaoBs, cor: COR_NAO_BS },
  ];

  return (
    <div className="flex items-center gap-4">
      <div className="relative h-[180px] w-[180px] shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={data}
              dataKey="valor"
              nameKey="nome"
              cx="50%"
              cy="50%"
              startAngle={90}
              endAngle={-270}
              innerRadius={55}
              outerRadius={80}
              paddingAngle={2}
              strokeWidth={0}
            >
              {data.map((d) => (
                <Cell key={d.nome} fill={d.cor} />
              ))}
            </Pie>
            <Tooltip
              contentStyle={{ background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
              formatter={(value, nome) => [`${Number(value ?? 0).toLocaleString("pt-BR")} un.`, nome]}
            />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-xl font-semibold tabular-nums text-[var(--text-primary)]">{pctBs.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</span>
          <span className="text-[10px] text-[var(--text-muted)]">Best Seller</span>
        </div>
      </div>
      <div className="flex flex-col gap-2 text-xs">
        {data.map((d) => (
          <div key={d.nome} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: d.cor }} />
            <span className="text-[var(--text-secondary)]">{d.nome}</span>
            <span className="font-semibold tabular-nums text-[var(--text-primary)]">
              {d.pct.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}% ({d.valor.toLocaleString("pt-BR")} un.)
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

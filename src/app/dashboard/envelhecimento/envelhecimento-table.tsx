"use client";

import { useMemo, useState } from "react";

type Row = {
  storeName: string;
  produto: string;
  grupo: string;
  colecao: string | null;
  tamanho: string | null;
  quantidadeDisponivel: number;
  primeiraVenda: Date | null;
  ultimaVenda: Date | null;
  diasDesdePrimeiraVenda: number;
  sellThroughRate: number | null;
  valorImobilizado: number | null;
  status: { label: string; color: string };
};

type AggRow = {
  produto: string;
  colecao: string | null;
  estoque: number;
  primeiraVenda: Date | null;
  ultimaVenda: Date | null;
  dias: number;
  sellThroughRate: number | null;
  valorImobilizado: number;
  semCusto: boolean;
  status: { label: string; color: string };
};

const selectClass =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-xs text-[var(--text-primary)]";

function formatDate(d: Date | null) {
  return d ? new Date(d).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—";
}

function ageStatus(dias: number): { label: string; color: string } {
  if (dias <= 30) return { label: "Novo", color: "var(--status-good)" };
  if (dias <= 60) return { label: "Atenção", color: "var(--status-warning)" };
  if (dias <= 90) return { label: "Velho", color: "var(--status-serious)" };
  return { label: "Muito velho", color: "var(--status-critical)" };
}

function formatBRL(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function EnvelhecimentoTable({ rows, showFinancials }: { rows: Row[]; showFinancials: boolean }) {
  const [produto, setProduto] = useState("");
  const [status, setStatus] = useState("");
  const [colecoesSel, setColecoesSel] = useState<Set<string>>(new Set());

  const colecoes = useMemo(() => [...new Set(rows.map((r) => r.colecao ?? "—"))].sort(), [rows]);

  // Agrega só por produto — todas as lojas/canais somados numa linha só (pedido do Rodrigo em
  // 2026-09-22: antes tinha 1 linha por loja pro mesmo produto, ele quer visão combinada). Pra
  // ver 1 loja isolada, já dá pra usar o filtro de loja da barra de filtros no topo da página
  // (server-side, em "rows" antes de chegar aqui).
  const aggRows = useMemo<AggRow[]>(() => {
    const map = new Map<string, AggRow>();
    for (const r of rows) {
      const key = r.produto;
      const cur = map.get(key);
      if (!cur) {
        map.set(key, {
          produto: r.produto,
          colecao: r.colecao,
          estoque: r.quantidadeDisponivel,
          primeiraVenda: r.primeiraVenda,
          ultimaVenda: r.ultimaVenda,
          dias: r.diasDesdePrimeiraVenda,
          sellThroughRate: r.sellThroughRate,
          valorImobilizado: r.valorImobilizado ?? 0,
          semCusto: r.valorImobilizado == null,
          status: r.status,
        });
      } else {
        cur.estoque += r.quantidadeDisponivel;
        cur.valorImobilizado += r.valorImobilizado ?? 0;
        if (r.valorImobilizado == null) cur.semCusto = true;
        // menor data de 1ª venda → produto mais antigo no mercado
        if (r.primeiraVenda && (!cur.primeiraVenda || r.primeiraVenda < cur.primeiraVenda)) {
          cur.primeiraVenda = r.primeiraVenda;
          cur.dias = r.diasDesdePrimeiraVenda;
          cur.status = ageStatus(r.diasDesdePrimeiraVenda);
        }
        // maior data de última venda
        if (r.ultimaVenda && (!cur.ultimaVenda || r.ultimaVenda > cur.ultimaVenda)) {
          cur.ultimaVenda = r.ultimaVenda;
        }
        // ST: média ponderada pelo estoque
        if (r.sellThroughRate !== null) {
          if (cur.sellThroughRate === null) {
            cur.sellThroughRate = r.sellThroughRate;
          } else {
            cur.sellThroughRate = (cur.sellThroughRate + r.sellThroughRate) / 2;
          }
        }
      }
    }
    return [...map.values()].sort((a, b) => b.dias - a.dias);
  }, [rows]);

  const produtos = useMemo(() => [...new Set(aggRows.map((r) => r.produto))].sort(), [aggRows]);
  const statusOptions = useMemo(() => [...new Set(aggRows.map((r) => r.status.label))].sort(), [aggRows]);

  function toggleColecao(c: string) {
    setColecoesSel((prev) => {
      const next = new Set(prev);
      if (next.has(c)) next.delete(c); else next.add(c);
      return next;
    });
  }

  const filtered = aggRows.filter(
    (r) =>
      (produto === "" || r.produto === produto) &&
      (status === "" || r.status.label === status) &&
      (colecoesSel.size === 0 || colecoesSel.has(r.colecao ?? "—"))
  );
  const visible = filtered.slice(0, 200);

  return (
    <div>
      {/* Filtro de coleção — chips multi-seleção */}
      <div className="mb-3 flex flex-wrap gap-2">
        {colecoes.map((c) => {
          const active = colecoesSel.has(c);
          return (
            <button
              key={c}
              type="button"
              onClick={() => toggleColecao(c)}
              className={`rounded-full border px-3 py-0.5 text-xs font-medium transition-colors ${
                active
                  ? "border-[var(--series-1)] bg-[var(--series-1)] text-white"
                  : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
              }`}
            >
              {c}
            </button>
          );
        })}
        {colecoesSel.size > 0 && (
          <button
            type="button"
            onClick={() => setColecoesSel(new Set())}
            className="rounded-full border border-[var(--border)] px-3 py-0.5 text-xs text-[var(--text-muted)] hover:bg-[var(--page-plane)]"
          >
            Limpar
          </button>
        )}
      </div>

      <div className="overflow-x-auto overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <table className="w-full min-w-[800px] text-sm">
          <thead>
            <tr className="border-b border-[var(--gridline)] text-left text-[var(--text-muted)]">
              <th className="px-4 py-2 font-medium">Produto</th>
              <th className="px-4 py-2 font-medium">Estoque</th>
              <th className="px-4 py-2 font-medium">1ª venda</th>
              <th className="px-4 py-2 font-medium">Dias desde 1ª venda</th>
              <th className="px-4 py-2 font-medium">Última venda</th>
              <th className="px-4 py-2 font-medium">Sell-through</th>
              {showFinancials && <th className="px-4 py-2 font-medium">Valor imobilizado</th>}
              <th className="px-4 py-2 font-medium">Status</th>
            </tr>
            <tr className="border-b border-[var(--gridline)] bg-[var(--surface-1)]">
              <th className="px-4 py-1.5">
                <select className={selectClass} value={produto} onChange={(e) => setProduto(e.target.value)}>
                  <option value="">Todos</option>
                  {produtos.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </th>
              <th className="px-4 py-1.5" colSpan={4}></th>
              <th className="px-4 py-1.5"></th>
              {showFinancials && <th className="px-4 py-1.5"></th>}
              <th className="px-4 py-1.5">
                <select className={selectClass} value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">Todos</option>
                  {statusOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r, i) => (
              <tr key={i} className="border-b border-[var(--gridline)] last:border-0 hover:bg-[var(--page-plane)]">
                <td className="px-4 py-2 font-medium">{r.produto}</td>
                <td className="px-4 py-2 tabular-nums">{r.estoque}</td>
                <td className="px-4 py-2">{formatDate(r.primeiraVenda)}</td>
                <td className="px-4 py-2 tabular-nums">{r.dias}</td>
                <td className="px-4 py-2">{formatDate(r.ultimaVenda)}</td>
                <td className="px-4 py-2 tabular-nums">
                  {r.sellThroughRate !== null ? `${r.sellThroughRate.toFixed(0)}%` : "—"}
                </td>
                {showFinancials && (
                  <td className="px-4 py-2 tabular-nums">
                    {formatBRL(r.valorImobilizado)}
                    {r.semCusto && <span className="ml-1 text-[var(--text-muted)]" title="Alguma loja deste produto não tem custo cadastrado">*</span>}
                  </td>
                )}
                <td className="px-4 py-2">
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-full" style={{ backgroundColor: r.status.color }} />
                    {r.status.label}
                  </span>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={showFinancials ? 8 : 7} className="px-4 py-6 text-center text-[var(--text-muted)]">
                  Nenhum item bate com esse filtro.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-[var(--text-muted)]">
        Mostrando {visible.length} de {filtered.length} produtos
      </p>
    </div>
  );
}

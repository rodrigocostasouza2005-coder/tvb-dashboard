"use client";

import { useMemo, useState } from "react";
import { PhoneLink } from "../phone-link";

type ClienteRow = {
  clienteNome: string;
  telefone: string | null;
  cidade: string;
  estado: string;
  pedidos: number;
  unidades: number;
  receita: number;
  cmv: number;
  lucroBruto: number;
  margemPct: number | null;
  ultimaCompra: Date | null;
  primeiraCompra: Date | null;
  isNovo: boolean;
};

function formatBRL(value: number) {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatPct(value: number | null) {
  return value === null ? "—" : `${value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

function formatDate(date: Date | null) {
  if (!date) return "—";
  return new Date(date).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

const selectClass =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-xs text-[var(--text-primary)]";

const LIMIT = 150;

export function ClientesTable({
  rows,
  showReceita = true,
  filtrosQuery = "",
}: {
  rows: ClienteRow[];
  showReceita?: boolean;
  // Query string com store/marca/tabelaPreco atuais (montada no server component), pra levar
  // pra Ficha do Cliente — client component não recebe função do server, então recebe a string
  // já pronta e só acrescenta o "cliente" no clique.
  filtrosQuery?: string;
}) {
  const [search, setSearch] = useState("");
  const [estadoFiltro, setEstadoFiltro] = useState("");

  function clienteHref(nome: string) {
    const p = new URLSearchParams(filtrosQuery);
    p.set("cliente", nome);
    return `/dashboard/clientes-ficha?${p.toString()}`;
  }

  const estados = useMemo(() => [...new Set(rows.map((r) => r.estado))].sort(), [rows]);

  // Sort by receita desc by default (rows already sorted from server, but filter may reorder)
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (estadoFiltro === "" || r.estado === estadoFiltro) &&
        (q === "" || r.clienteNome.toLowerCase().includes(q))
    );
  }, [rows, search, estadoFiltro]);

  const visible = filtered.slice(0, LIMIT);

  return (
    <div>
      {/* Search input */}
      <div className="mb-3">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Buscar cliente..."
          className="w-full max-w-xs rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />
      </div>

      <div className="overflow-x-auto overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <table className="w-full min-w-[800px] text-sm">
          <thead>
            <tr className="border-b border-[var(--gridline)] text-left text-[var(--text-muted)]">
              <th className="px-4 py-2 font-medium">Cliente</th>
              <th className="px-4 py-2 font-medium">Contato</th>
              <th className="px-4 py-2 font-medium">Cidade</th>
              <th className="px-4 py-2 font-medium">Estado</th>
              <th className="px-4 py-2 font-medium text-right">Pedidos</th>
              <th className="px-4 py-2 font-medium text-right">Unidades brutas</th>
              {showReceita && <th className="px-4 py-2 font-medium text-right">Receita bruta</th>}
              {showReceita && <th className="px-4 py-2 font-medium text-right">CMV estimado</th>}
              {showReceita && <th className="px-4 py-2 font-medium text-right">Lucro bruto</th>}
              {showReceita && <th className="px-4 py-2 font-medium text-right">Margem %</th>}
              <th className="px-4 py-2 font-medium">Última compra</th>
              <th className="px-4 py-2 font-medium">Novo?</th>
            </tr>
            <tr className="border-b border-[var(--gridline)] bg-[var(--surface-1)]">
              <th className="px-4 py-1.5" colSpan={3}></th>
              <th className="px-4 py-1.5">
                <select
                  className={selectClass}
                  value={estadoFiltro}
                  onChange={(e) => setEstadoFiltro(e.target.value)}
                >
                  <option value="">Todos</option>
                  {estados.map((e) => (
                    <option key={e} value={e}>
                      {e}
                    </option>
                  ))}
                </select>
              </th>
              <th className="px-4 py-1.5" colSpan={8}></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r, i) => (
              <tr
                key={i}
                className="border-b border-[var(--gridline)] last:border-0 hover:bg-[var(--page-plane)]"
              >
                <td className="px-4 py-2 font-medium text-[var(--text-primary)]">
                  <a href={clienteHref(r.clienteNome)} className="hover:underline">{r.clienteNome}</a>
                </td>
                <td className="px-4 py-2">
                  {r.telefone ? (
                    <PhoneLink telefone={r.telefone} />
                  ) : (
                    <span className="text-[var(--text-muted)]">—</span>
                  )}
                </td>
                <td className="px-4 py-2 text-[var(--text-secondary)]">{r.cidade}</td>
                <td className="px-4 py-2 text-[var(--text-secondary)]">{r.estado}</td>
                <td className="px-4 py-2 tabular-nums text-right text-[var(--text-secondary)]">
                  {r.pedidos.toLocaleString("pt-BR")}
                </td>
                <td className="px-4 py-2 tabular-nums text-right text-[var(--text-secondary)]">
                  {r.unidades.toLocaleString("pt-BR")}
                </td>
                {showReceita && (
                  <td className="px-4 py-2 tabular-nums text-right font-medium text-[var(--text-primary)]">
                    {formatBRL(r.receita)}
                  </td>
                )}
                {showReceita && (
                  <td className="px-4 py-2 tabular-nums text-right text-[var(--text-secondary)]">{formatBRL(r.cmv)}</td>
                )}
                {showReceita && (
                  <td className="px-4 py-2 tabular-nums text-right font-medium text-[var(--text-primary)]">{formatBRL(r.lucroBruto)}</td>
                )}
                {showReceita && (
                  <td className="px-4 py-2 tabular-nums text-right font-semibold text-[var(--text-primary)]">{formatPct(r.margemPct)}</td>
                )}
                <td className="px-4 py-2 text-[var(--text-secondary)]">{formatDate(r.ultimaCompra)}</td>
                <td className="px-4 py-2">
                  {r.isNovo ? (
                    <span className="inline-block rounded-full bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800 dark:bg-green-900 dark:text-green-300">
                      Novo
                    </span>
                  ) : (
                    <span className="text-[var(--text-muted)]">—</span>
                  )}
                </td>
              </tr>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={showReceita ? 12 : 8} className="px-4 py-6 text-center text-[var(--text-muted)]">
                  Nenhum cliente encontrado.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-[var(--text-muted)]">
        Mostrando {visible.length} de {filtered.length} clientes
      </p>
    </div>
  );
}

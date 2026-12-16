"use client";

import { useMemo, useState } from "react";
import type { ItemMinimoManual, NivelAlertaMinimoManual } from "@/lib/metrics";
import { AlertaCardSku } from "./alerta-card-sku";

// Filtros + ordenação 100% client-side, em cima do array já buscado no servidor (page.tsx) — sem
// nova query, sem reload (pedido explícito do Rodrigo). Estrutura própria de dropdown controlado
// (em vez de reaproveitar FilterDropdown/CheckboxList de ../filter-bar.tsx, que são pensados pra
// GetForm/URL params com checkbox não-controlado — aqui o estado é só deste componente).

type Ordenacao = "padrao" | "deficit";
type NivelFiltro = "TODOS" | Extract<NivelAlertaMinimoManual, "CRITICO" | "ATENCAO">;

function deficitDe(item: ItemMinimoManual): number {
  return Math.max(0, -(item.diferenca ?? 0));
}

function useDistinct(itens: ItemMinimoManual[], campo: "grupo" | "cor" | "tamanho"): string[] {
  return useMemo(() => {
    const set = new Set<string>();
    for (const item of itens) {
      const valor = item[campo];
      if (valor) set.add(valor);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [itens, campo]);
}

function Dropdown({
  label,
  count,
  children,
}: {
  label: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <details className="group relative">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--page-plane)] [&::-webkit-details-marker]:hidden">
        {label}
        {count > 0 && <span className="rounded-full bg-[var(--series-1)] px-1.5 text-[10px] font-medium text-white">{count}</span>}
        <span aria-hidden className="text-[10px] text-[var(--text-muted)] transition-transform group-open:rotate-180">
          ▾
        </span>
      </summary>
      <div className="absolute left-0 z-20 mt-2 min-w-[200px] rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-3 shadow-lg">
        {children}
      </div>
    </details>
  );
}

function CheckboxOptions({
  options,
  selected,
  onToggle,
}: {
  options: string[];
  selected: Set<string>;
  onToggle: (valor: string) => void;
}) {
  return (
    <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto text-xs">
      {options.map((opt) => (
        <label key={opt} className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={selected.has(opt)}
            onChange={() => onToggle(opt)}
            className="accent-[var(--series-1)]"
          />
          {opt}
        </label>
      ))}
    </div>
  );
}

export function FiltrosAlertas({ itens }: { itens: ItemMinimoManual[] }) {
  const grupos = useDistinct(itens, "grupo");
  const cores = useDistinct(itens, "cor");
  const tamanhos = useDistinct(itens, "tamanho");

  const [grupoSel, setGrupoSel] = useState<Set<string>>(new Set());
  const [corSel, setCorSel] = useState<Set<string>>(new Set());
  const [tamanhoSel, setTamanhoSel] = useState<Set<string>>(new Set());
  const [nivel, setNivel] = useState<NivelFiltro>("TODOS");
  const [ordenacao, setOrdenacao] = useState<Ordenacao>("padrao");

  function toggle(set: Set<string>, setSet: (s: Set<string>) => void, valor: string) {
    const novo = new Set(set);
    if (novo.has(valor)) novo.delete(valor);
    else novo.add(valor);
    setSet(novo);
  }

  const filtrados = useMemo(() => {
    let lista = itens.filter((item) => {
      if (grupoSel.size > 0 && !grupoSel.has(item.grupo)) return false;
      if (corSel.size > 0 && (!item.cor || !corSel.has(item.cor))) return false;
      if (tamanhoSel.size > 0 && (!item.tamanho || !tamanhoSel.has(item.tamanho))) return false;
      if (nivel !== "TODOS" && item.nivelAlerta !== nivel) return false;
      return true;
    });
    if (ordenacao === "deficit") {
      lista = [...lista].sort((a, b) => deficitDe(b) - deficitDe(a) || a.produto.localeCompare(b.produto, "pt-BR"));
    }
    return lista;
  }, [itens, grupoSel, corSel, tamanhoSel, nivel, ordenacao]);

  // Agrupamento GRUPO > COR (pedido explícito: "organizados por grupo e cor", não só por produto
  // como era antes) — só agrupamento de apresentação, a ordem relativa dentro de cada grupo/cor
  // segue a ordem já resolvida acima (padrão = a mesma de getEstoqueMinimoManual; déficit = desc).
  const porGrupo = useMemo(() => {
    const mapa = new Map<string, Map<string, ItemMinimoManual[]>>();
    for (const item of filtrados) {
      let porCor = mapa.get(item.grupo);
      if (!porCor) {
        porCor = new Map();
        mapa.set(item.grupo, porCor);
      }
      const chaveCor = item.cor ?? "Sem cor definida";
      const lista = porCor.get(chaveCor) ?? [];
      lista.push(item);
      porCor.set(chaveCor, lista);
    }
    return [...mapa.entries()]
      .map(([grupo, porCor]) => ({
        grupo,
        porCor: [...porCor.entries()],
        criticos: [...porCor.values()].flat().filter((i) => i.nivelAlerta === "CRITICO").length,
        total: [...porCor.values()].flat().length,
      }))
      .sort((a, b) => b.criticos - a.criticos || a.grupo.localeCompare(b.grupo, "pt-BR"));
  }, [filtrados]);

  const algumFiltroAtivo = grupoSel.size > 0 || corSel.size > 0 || tamanhoSel.size > 0 || nivel !== "TODOS";

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Dropdown label="Grupo" count={grupoSel.size}>
          <CheckboxOptions options={grupos} selected={grupoSel} onToggle={(v) => toggle(grupoSel, setGrupoSel, v)} />
        </Dropdown>
        <Dropdown label="Cor" count={corSel.size}>
          <CheckboxOptions options={cores} selected={corSel} onToggle={(v) => toggle(corSel, setCorSel, v)} />
        </Dropdown>
        <Dropdown label="Tamanho" count={tamanhoSel.size}>
          <CheckboxOptions options={tamanhos} selected={tamanhoSel} onToggle={(v) => toggle(tamanhoSel, setTamanhoSel, v)} />
        </Dropdown>

        <select
          value={nivel}
          onChange={(e) => setNivel(e.target.value as NivelFiltro)}
          className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]"
        >
          <option value="TODOS">Todos os níveis</option>
          <option value="CRITICO">Só crítico</option>
          <option value="ATENCAO">Só atenção</option>
        </select>

        <select
          value={ordenacao}
          onChange={(e) => setOrdenacao(e.target.value as Ordenacao)}
          className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]"
        >
          <option value="padrao">Ordem padrão</option>
          <option value="deficit">Maior déficit primeiro</option>
        </select>

        {algumFiltroAtivo && (
          <button
            type="button"
            onClick={() => {
              setGrupoSel(new Set());
              setCorSel(new Set());
              setTamanhoSel(new Set());
              setNivel("TODOS");
            }}
            className="text-xs text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:underline"
          >
            Limpar filtros
          </button>
        )}

        <span className="ml-auto text-[11px] text-[var(--text-muted)]">
          {filtrados.length} de {itens.length} SKU{itens.length !== 1 ? "s" : ""}
        </span>
      </div>

      {porGrupo.length === 0 ? (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-6 text-center text-sm text-[var(--text-muted)]">
          Nenhum SKU encontrado para os filtros selecionados.
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {porGrupo.map(({ grupo, porCor, criticos, total }) => (
            <details key={grupo} className="group rounded-lg border border-[var(--border)] bg-[var(--surface-1)]" open={criticos > 0}>
              <summary className="flex w-full cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-2.5 hover:bg-[var(--page-plane)] [&::-webkit-details-marker]:hidden">
                <span className="flex items-center gap-1.5 text-sm font-medium text-[var(--text-primary)]">
                  <span aria-hidden className="inline-block shrink-0 text-[var(--text-muted)] transition-transform group-open:rotate-90">
                    ▸
                  </span>
                  {grupo}
                  <span className="text-xs font-normal text-[var(--text-muted)]">
                    ({total} SKU{total !== 1 ? "s" : ""})
                  </span>
                </span>
                {criticos > 0 && (
                  <span
                    className="whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold"
                    style={{ backgroundColor: "color-mix(in srgb, var(--status-critical) 15%, transparent)", color: "var(--status-critical)" }}
                  >
                    {criticos} crítico{criticos !== 1 ? "s" : ""}
                  </span>
                )}
              </summary>

              <div className="flex flex-col gap-4 border-t border-[var(--gridline)] px-4 py-3">
                {porCor.map(([cor, itensCor]) => (
                  <div key={cor}>
                    <p className="mb-2 text-xs font-medium text-[var(--text-muted)]">
                      {cor} <span className="font-normal">({itensCor.length})</span>
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                      {itensCor.map((item) => (
                        <AlertaCardSku key={item.cod} item={item} />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

"use client";

import { useMemo, useState, useTransition } from "react";
import type { ConsolidadoMapaCompras } from "@/lib/metrics";
import { buscarConsolidadoAction } from "./actions";
import { TabelaConsolidado } from "./tabela-consolidado";

// Filtros de Grupo + Tamanho(s) que atualizam a tabela SEM recarregar a página (pedido explícito
// do Rodrigo, seções 2/5) — chama a Server Action direto (useTransition), nunca router.push/
// revalidatePath. Mesmo espírito do achado documentado em visao-analitica/mapa-estoque-demanda.tsx
// (router.push em cima de um Server Component pesado refaz TODAS as queries da página à toa) — mas
// aqui nem existe essa opção: a página nunca carrega os dados pesados de getMapaDeComprasDetalhado
// pra esta aba, só grupos/tamanhos disponíveis, então ir buscar os dados do grupo escolhido tem
// que ser um fetch à parte mesmo.
export function ConsolidadoMapaComprasView({ grupos, tamanhosPorGrupo }: { grupos: string[]; tamanhosPorGrupo: Record<string, string[]> }) {
  const [grupo, setGrupo] = useState<string>("");
  const [tamanhosSelecionados, setTamanhosSelecionados] = useState<string[]>([]); // vazio = todos
  const [dados, setDados] = useState<ConsolidadoMapaCompras | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const tamanhosDoGrupo = useMemo(() => (grupo ? (tamanhosPorGrupo[grupo] ?? []) : []), [grupo, tamanhosPorGrupo]);

  function buscar(novoGrupo: string, novosTamanhos: string[]) {
    if (!novoGrupo) {
      setDados(null);
      return;
    }
    setErro(null);
    startTransition(async () => {
      try {
        const resultado = await buscarConsolidadoAction(novoGrupo, novosTamanhos);
        setDados(resultado);
      } catch (e) {
        setErro(e instanceof Error ? e.message : "Falha ao buscar o consolidado.");
      }
    });
  }

  function handleGrupoChange(novoGrupo: string) {
    setGrupo(novoGrupo);
    setTamanhosSelecionados([]); // trocar de grupo limpa a seleção de tamanho (grade muda por grupo)
    buscar(novoGrupo, []);
  }

  function handleTamanhoToggle(tamanho: string) {
    const jaSelecionado = tamanhosSelecionados.includes(tamanho);
    const novos = jaSelecionado ? tamanhosSelecionados.filter((t) => t !== tamanho) : [...tamanhosSelecionados, tamanho];
    setTamanhosSelecionados(novos);
    buscar(grupo, novos);
  }

  function handleTodosTamanhos() {
    setTamanhosSelecionados([]);
    buscar(grupo, []);
  }

  function handleLimparTamanhos() {
    // "Limpar seleção" volta ao estado padrão (todos os tamanhos do grupo, sem filtro) — mesmo
    // efeito de clicar em "Todos", só que a partir do botão de limpar.
    handleTodosTamanhos();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-3">
        <div className="flex items-center gap-2">
          <label htmlFor="consolidado-grupo" className="text-xs font-medium text-[var(--text-secondary)]">
            Grupo
          </label>
          <select
            id="consolidado-grupo"
            value={grupo}
            onChange={(e) => handleGrupoChange(e.target.value)}
            className="rounded-md border border-[var(--border)] bg-[var(--page-plane)] px-2 py-1.5 text-xs"
          >
            <option value="">Selecione um grupo...</option>
            {grupos.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </div>

        {grupo && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-[var(--text-secondary)]">Tamanhos:</span>
            <button
              type="button"
              onClick={handleTodosTamanhos}
              className="rounded-md border px-2 py-1 text-xs"
              style={{
                borderColor: tamanhosSelecionados.length === 0 ? "var(--series-1)" : "var(--border)",
                color: tamanhosSelecionados.length === 0 ? "var(--series-1)" : "var(--text-secondary)",
                fontWeight: tamanhosSelecionados.length === 0 ? 600 : 400,
              }}
            >
              Todos
            </button>
            {tamanhosDoGrupo.map((t) => {
              const ativo = tamanhosSelecionados.includes(t);
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => handleTamanhoToggle(t)}
                  className="rounded-md border px-2 py-1 text-xs"
                  style={{
                    borderColor: ativo ? "var(--series-1)" : "var(--border)",
                    background: ativo ? "var(--series-1)" : "transparent",
                    color: ativo ? "white" : "var(--text-secondary)",
                  }}
                >
                  {t}
                </button>
              );
            })}
            {tamanhosSelecionados.length > 0 && (
              <button type="button" onClick={handleLimparTamanhos} className="text-xs text-[var(--text-muted)] underline-offset-2 hover:underline">
                Limpar seleção
              </button>
            )}
          </div>
        )}

        {isPending && <span className="text-xs text-[var(--text-muted)]">Carregando...</span>}
      </div>

      {erro && <p className="text-xs text-[var(--status-critical)]">{erro}</p>}

      {!grupo ? (
        <p className="p-4 text-sm text-[var(--text-muted)]">Selecione um grupo pra ver o consolidado.</p>
      ) : dados ? (
        <TabelaConsolidado dados={dados} />
      ) : (
        <p className="p-4 text-sm text-[var(--text-muted)]">{isPending ? "Carregando..." : "Sem dado."}</p>
      )}
    </div>
  );
}

"use client";

import { useState } from "react";
import { TipoCompraProduto } from "@prisma/client";
import { classificarSituacaoTamanho } from "@/lib/metrics/mapa-compras-visao-analitica";
import type { GrupoMatrizUnificado, ProdutoMatriz } from "../matriz-helpers";

const SITUACAO_LABEL: Record<string, { label: string; cor: string }> = {
  ruptura: { label: "Ruptura", cor: "var(--status-critical)" },
  ajustar: { label: "Ajustar", cor: "var(--status-warning)" },
  equilibrio: { label: "Equilíbrio", cor: "var(--status-good)" },
  excesso: { label: "Excesso", cor: "var(--status-serious)" },
};

function Badge({ situacao }: { situacao: string }) {
  const info = SITUACAO_LABEL[situacao] ?? SITUACAO_LABEL.equilibrio;
  return (
    <span
      className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap"
      style={{ backgroundColor: `color-mix(in srgb, ${info.cor} 18%, transparent)`, color: info.cor }}
    >
      {info.label}
    </span>
  );
}

// 1 produto = 1 linha compacta (nome + situação + cobertura + falta comprar, se houver) — mesma
// fonte de dado já calculada em produto.meses (getMapaDeComprasDetalhado via matriz-helpers.ts),
// nenhuma query nova. "Situação" reaproveita a MESMA classificação de estoque-vs-ideal já usada
// na grade por tamanho (classificarSituacaoTamanho, mapa-compras-visao-analitica.ts) aplicada ao
// nível do produto, comparando o último mês REALIZADO (não projetado, mesma convenção do painel
// de detalhe — ver mesAtual em produto-detalhe-panel.tsx).
function LinhaProdutoCompacta({
  grupoNome,
  tipo,
  produto,
  selecionado,
  onSelect,
}: {
  grupoNome: string;
  tipo: TipoCompraProduto;
  produto: ProdutoMatriz;
  selecionado: boolean;
  onSelect: (sel: { grupo: string; tipo: TipoCompraProduto; produto: ProdutoMatriz }) => void;
}) {
  const mesesRealizados = produto.meses.filter((m) => m.tipo === "realizado");
  const mesAtual = mesesRealizados[mesesRealizados.length - 1] ?? produto.meses[0];
  const situacao = mesAtual ? classificarSituacaoTamanho(mesAtual.estoqueFinal, mesAtual.estoqueIdeal) : "equilibrio";
  const faltaTotal = produto.meses.reduce((s, m) => s + (m.faltaComprar ?? 0), 0);

  return (
    <button
      type="button"
      onClick={() => onSelect({ grupo: grupoNome, tipo, produto })}
      className="flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-xs transition-colors hover:bg-[var(--page-plane)]"
      style={{
        borderColor: selecionado ? "var(--series-1)" : "var(--gridline)",
        backgroundColor: selecionado ? "color-mix(in srgb, var(--series-1) 7%, transparent)" : "var(--surface-1)",
      }}
    >
      <span className="min-w-0 flex-1 truncate font-medium text-[var(--text-primary)]">{produto.produto}</span>
      {produto.cods.length > 1 && <span className="shrink-0 text-[10px] text-[var(--text-muted)]">({produto.cods.length} tam.)</span>}
      {mesAtual?.coberturaAtual != null && (
        <span className="shrink-0 text-[10px] text-[var(--text-muted)]">{mesAtual.coberturaAtual.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}m cobertura</span>
      )}
      {faltaTotal > 0 && (
        <span className="shrink-0 text-[10px] font-semibold" style={{ color: "var(--status-critical)" }}>
          falta {faltaTotal.toLocaleString("pt-BR")}
        </span>
      )}
      <Badge situacao={situacao} />
    </button>
  );
}

// Seletor compacto grupo→produto (pedido do Rodrigo, 2026-12-11): alternativa à tabela densa
// MatrizCompras como MODO PADRÃO de navegação — cada produto vira 1 linha curta em vez de um
// bloco expansível com até 8 métricas mensais. A tabela densa continua disponível via toggle "Ver
// tabela completa" (nunca removida — só deixa de ser o único jeito de navegar).
export function SeletorProdutoCompacto({
  grupos,
  produtoSelecionado,
  onSelect,
}: {
  grupos: GrupoMatrizUnificado[];
  produtoSelecionado: string | null;
  onSelect: (sel: { grupo: string; tipo: TipoCompraProduto; produto: ProdutoMatriz }) => void;
}) {
  // Grupo mais relevante (mais itens com falta/ruptura) já começa aberto — os demais fechados,
  // mesmo espírito de "o que precisa de atenção já aparece pronto pra ler" já usado em
  // distribuicao-table.tsx (ProdutoTabela, open={precisaAtencao}).
  const [abertos, setAbertos] = useState<Set<string>>(() => {
    const comAtencao = grupos.find((g) =>
      [...g.bestSeller.produtos, ...g.drop.produtos].some((p) => p.meses.some((m) => (m.faltaComprar ?? 0) > 0))
    );
    return new Set(comAtencao ? [comAtencao.grupo] : grupos.length === 1 ? [grupos[0].grupo] : []);
  });

  function toggle(grupoNome: string) {
    setAbertos((prev) => {
      const next = new Set(prev);
      if (next.has(grupoNome)) next.delete(grupoNome);
      else next.add(grupoNome);
      return next;
    });
  }

  if (grupos.length === 0) {
    return <p className="rounded-lg border border-dashed border-[var(--border)] p-6 text-center text-xs text-[var(--text-muted)]">Nenhum produto no filtro atual.</p>;
  }

  return (
    <div className="flex flex-col gap-2">
      {grupos.map((grupo) => {
        const produtosDoGrupo: { tipo: TipoCompraProduto; produto: ProdutoMatriz }[] = [
          ...grupo.bestSeller.produtos.map((p) => ({ tipo: TipoCompraProduto.BEST_SELLER, produto: p })),
          ...grupo.drop.produtos.map((p) => ({ tipo: TipoCompraProduto.DROP, produto: p })),
        ];
        const aberto = abertos.has(grupo.grupo);
        return (
          <div key={grupo.grupo} className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)]">
            <button
              type="button"
              onClick={() => toggle(grupo.grupo)}
              className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-sm font-semibold text-[var(--text-primary)]"
            >
              <span className="inline-block w-3 text-[var(--text-muted)] transition-transform" style={{ transform: aberto ? "rotate(90deg)" : "rotate(0deg)" }}>
                ▸
              </span>
              {grupo.grupo}
              <span className="text-xs font-normal text-[var(--text-muted)]">({produtosDoGrupo.length})</span>
            </button>
            {aberto && (
              <div className="flex flex-col gap-1.5 border-t border-[var(--gridline)] p-2">
                {produtosDoGrupo.map(({ tipo, produto }) => (
                  <LinhaProdutoCompacta
                    key={`${tipo}::${produto.produto}`}
                    grupoNome={grupo.grupo}
                    tipo={tipo}
                    produto={produto}
                    selecionado={produtoSelecionado === `${grupo.grupo}::${produto.produto}`}
                    onSelect={onSelect}
                  />
                ))}
                {produtosDoGrupo.length === 0 && <p className="px-2 py-1 text-xs text-[var(--text-muted)]">Nenhum produto classificado neste grupo.</p>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

"use client";

import { useState } from "react";
import { TipoCompraProduto } from "@prisma/client";
import { MatrizCompras } from "../mapa-compras-grid";
import type { GrupoMatrizUnificado, ProdutoMatriz } from "../matriz-helpers";
import { ProdutoDetalhePanel, type ProdutoSelecionado } from "./produto-detalhe-panel";
import type { TamanhoBreakdownRow } from "@/lib/metrics";

// "Mapa de Estoque e Demanda" (redesign 2026-11-29) — a MESMA MatrizCompras que já existia só na
// aba Planejamento Mensal, agora também dentro da Visão Analítica, com um painel lateral de
// detalhe do produto selecionado (seção 5/6 do pedido do Rodrigo). Estado de seleção fica aqui
// (client, local) pra reagir na hora, sem round-trip de servidor — produto.recomendacao/.meses já
// vêm prontos nas props, nenhum dado novo é buscado ao selecionar.
export function MapaEstoqueEDemanda({
  grupos,
  canEdit,
  tamanhoPorProduto,
  busca,
  basePath,
}: {
  grupos: GrupoMatrizUnificado[];
  canEdit: boolean;
  tamanhoPorProduto: Map<string, TamanhoBreakdownRow[]>;
  busca: string;
  basePath: string;
}) {
  const [selecionado, setSelecionado] = useState<ProdutoSelecionado | null>(null);

  function handleSelect(sel: { grupo: string; tipo: TipoCompraProduto; produto: ProdutoMatriz }) {
    setSelecionado(sel);
  }

  const chaveSelecionada = selecionado ? `${selecionado.grupo}::${selecionado.produto.produto}` : null;
  const tamanhosDoSelecionado = selecionado ? (tamanhoPorProduto.get(selecionado.produto.produto) ?? []) : [];

  return (
    <div className="mb-6 grid grid-cols-1 gap-4 xl:grid-cols-[1fr_360px]">
      <div>
        <h2 className="mb-2 flex items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)]">
          <span aria-hidden>▦</span> Mapa de Estoque e Demanda
          <span className="ml-auto flex items-center gap-3 text-[11px] font-normal text-[var(--text-muted)]">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--text-primary)]" /> Realizado
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--series-1)]" /> Projetado
            </span>
          </span>
        </h2>
        <MatrizCompras
          grupos={grupos}
          canEdit={canEdit}
          tamanhoPorProduto={tamanhoPorProduto}
          busca={busca}
          onSelect={handleSelect}
          produtoSelecionado={chaveSelecionada}
        />
      </div>
      <ProdutoDetalhePanel selecionado={selecionado} tamanhos={tamanhosDoSelecionado} basePath={basePath} />
    </div>
  );
}

"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { TipoCompraProduto } from "@prisma/client";
import { MatrizCompras } from "../mapa-compras-grid";
import type { GrupoMatrizUnificado, ProdutoMatriz } from "../matriz-helpers";
import { ProdutoDetalhePanel, type ProdutoSelecionado } from "./produto-detalhe-panel";
import { SeletorProdutoCompacto } from "./seletor-produto-compacto";
import type { TamanhoBreakdownRow } from "@/lib/metrics";

// "Mapa de Estoque e Demanda" (redesign 2026-11-29) — a MESMA MatrizCompras que já existia só na
// aba Planejamento Mensal, agora também dentro da Visão Analítica, com um painel lateral de
// detalhe do produto selecionado (seção 5/6 do pedido do Rodrigo). Estado de seleção fica aqui
// (client, local) pra reagir na hora, sem round-trip de servidor — produto.recomendacao/.meses já
// vêm prontos nas props, nenhum dado novo é buscado ao selecionar.
//
// URL própria por produto (pedido do Rodrigo, 2026-12-11): antes a seleção só existia como este
// state local — recarregar a página ou compartilhar o link perdia o produto aberto. Inicializa a
// partir de produtoInicial (resolvido em page.tsx a partir de ?produto=grupo::produto) e
// sincroniza a URL a cada seleção/fechamento, mesmo padrão de router.push+startTransition já
// usado em tabs-nav.tsx — preserva os demais filtros já na URL, nunca os sobrescreve.
export function MapaEstoqueEDemanda({
  grupos,
  canEdit,
  tamanhoPorProduto,
  busca,
  basePath,
  produtoInicial,
}: {
  grupos: GrupoMatrizUnificado[];
  canEdit: boolean;
  tamanhoPorProduto: Map<string, TamanhoBreakdownRow[]>;
  busca: string;
  basePath: string;
  produtoInicial?: ProdutoSelecionado | null;
}) {
  const [selecionado, setSelecionado] = useState<ProdutoSelecionado | null>(produtoInicial ?? null);
  const searchParams = useSearchParams();
  // Modo compacto (lista 1-linha-por-produto) é o padrão agora (pedido do Rodrigo, 2026-12-11) —
  // a tabela densa de sempre (MatrizCompras) continua disponível via toggle "Ver tabela completa",
  // nunca removida.
  const [modoTabela, setModoTabela] = useState(false);

  // Sincroniza a URL via history.pushState DIRETO (não router.push) — ESCOLHA DELIBERADA, não
  // descoberta por acaso: router.push aqui dispara uma navegação real do App Router, que como
  // page.tsx é Server Component e lê searchParams.produto (pra resolver produtoInicial),
  // re-executa TODAS as queries pesadas da página a cada clique — medido em dev, ~30s por clique.
  // Isso contradiz o motivo original deste componente guardar seleção em state local ("reagir na
  // hora, sem round-trip de servidor", ver comentário do arquivo). history.pushState atualiza só a
  // barra de endereço (link copiável, sobrevive a reload via produtoInicial na PRÓXIMA navegação
  // real) sem acionar NENHUM fetch — o padrão oficialmente recomendado pro App Router pra URL
  // companheira de state 100% client-side.
  function handleSelect(sel: { grupo: string; tipo: TipoCompraProduto; produto: ProdutoMatriz }) {
    setSelecionado(sel);
    const params = new URLSearchParams(searchParams.toString());
    params.set("produto", `${sel.grupo}::${sel.produto.produto}`);
    window.history.pushState(null, "", `${basePath}?${params.toString()}`);
  }

  const chaveSelecionada = selecionado ? `${selecionado.grupo}::${selecionado.produto.produto}` : null;
  const tamanhosDoSelecionado = selecionado ? (tamanhoPorProduto.get(selecionado.produto.produto) ?? []) : [];

  // Mesmo filtro de busca já usado dentro de MatrizCompras (mapa-compras-grid.tsx:536) — duplicado
  // aqui só pro modo compacto, que não passa pela MatrizCompras; MESMA regra (nome ou cod), pra
  // nunca divergir de qual produto aparece num modo e não no outro.
  const buscaLower = busca.trim().toLowerCase();
  const matchProduto = (p: ProdutoMatriz) => p.produto.toLowerCase().includes(buscaLower) || p.cods.some((c) => c.toLowerCase().includes(buscaLower));
  const gruposParaCompacto = buscaLower
    ? grupos
        .map((g) => ({
          ...g,
          bestSeller: { ...g.bestSeller, produtos: g.bestSeller.produtos.filter(matchProduto) },
          drop: { ...g.drop, produtos: g.drop.produtos.filter(matchProduto) },
        }))
        .filter((g) => g.bestSeller.produtos.length > 0 || g.drop.produtos.length > 0)
    : grupos;

  return (
    <div className="mb-6 grid grid-cols-1 gap-4 xl:grid-cols-[1fr_360px]">
      <div>
        <h2 className="mb-2 flex flex-wrap items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)]">
          <span aria-hidden>▦</span> Mapa de Estoque e Demanda
          <span className="ml-auto flex items-center gap-3 text-[11px] font-normal text-[var(--text-muted)]">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--text-primary)]" /> Realizado
            </span>
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-[var(--series-1)]" /> Projetado
            </span>
          </span>
          <button
            type="button"
            onClick={() => setModoTabela((v) => !v)}
            className="rounded-md border border-[var(--border)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
          >
            {modoTabela ? "Ver lista compacta" : "Ver tabela completa"}
          </button>
        </h2>
        {modoTabela ? (
          <MatrizCompras
            grupos={grupos}
            canEdit={canEdit}
            tamanhoPorProduto={tamanhoPorProduto}
            busca={busca}
            onSelect={handleSelect}
            produtoSelecionado={chaveSelecionada}
          />
        ) : (
          <SeletorProdutoCompacto grupos={gruposParaCompacto} produtoSelecionado={chaveSelecionada} onSelect={handleSelect} />
        )}
      </div>
      <ProdutoDetalhePanel selecionado={selecionado} tamanhos={tamanhosDoSelecionado} basePath={basePath} />
    </div>
  );
}

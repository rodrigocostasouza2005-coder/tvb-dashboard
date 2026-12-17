"use client";

import { useRef, useState } from "react";

// Achado real na revisão visual da Posição por Vendas (2026-12-15, screenshot contra dado real do
// dev): a tabela de reposição facilmente passa de 150+ linhas numa única loja — sem nenhuma forma
// de busca, achar 1 produto específico exige rolar a página inteira. Wrapper client puramente
// ADITIVO: recebe a tabela já pronta via `children` (zero mudança na consulta/serialização de
// dado, zero duplicação da lógica de renderização) e só esconde/mostra `<tr>` por texto, no DOM —
// nunca refiltra nem recalcula nada de negócio, só apresentação.
export function BuscaTabela({ children, placeholder }: { children: React.ReactNode; placeholder: string }) {
  const [busca, setBusca] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  function filtrar(valor: string) {
    setBusca(valor);
    const termo = valor.trim().toLowerCase();
    // :not([data-busca-sem-resultado]) exclui a própria linha de aviso "sem resultado" — sem
    // isso ela seria tratada como dado filtrável (e poderia até "bater" com o próprio texto do
    // aviso, ex: buscar "resultado").
    const linhas = containerRef.current?.querySelectorAll("tbody tr:not([data-busca-sem-resultado])") ?? [];
    let visiveis = 0;
    linhas.forEach((tr) => {
      const bate = termo === "" || (tr.textContent ?? "").toLowerCase().includes(termo);
      (tr as HTMLElement).style.display = bate ? "" : "none";
      if (bate) visiveis++;
    });
    const aviso = containerRef.current?.querySelector("[data-busca-sem-resultado]");
    if (aviso) (aviso as HTMLElement).style.display = termo !== "" && visiveis === 0 ? "" : "none";
  }

  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <input
          type="text"
          value={busca}
          onChange={(e) => filtrar(e.target.value)}
          placeholder={placeholder}
          className="w-full max-w-xs rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1.5 text-xs"
        />
        {busca && (
          <button
            type="button"
            onClick={() => filtrar("")}
            className="text-xs text-[var(--text-muted)] underline-offset-2 hover:underline"
          >
            Limpar
          </button>
        )}
      </div>
      <div ref={containerRef}>{children}</div>
    </div>
  );
}

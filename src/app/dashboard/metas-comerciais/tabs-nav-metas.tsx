"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";

// Sub-aba Metas / Desempenho dentro da mesma página "Metas Comerciais" (decisão confirmada: 1 só
// entrada no menu, 1 só ponto de controle de acesso) — mesmo padrão exato de tabs-nav.tsx do Mapa
// de Compras (router.push + startTransition, scroll:false, preserva os outros searchParams).
const ABAS = [
  { key: "metas", label: "Metas" },
  { key: "desempenho", label: "Desempenho" },
] as const;

export function TabsNavMetas({ basePath, abaAtiva }: { basePath: string; abaAtiva: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  function irPara(aba: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("aba", aba);
    startTransition(() => {
      router.push(`${basePath}?${params.toString()}`, { scroll: false });
    });
  }

  return (
    <div
      className="mb-4 flex gap-1 border-b border-[var(--border)]"
      style={{ opacity: isPending ? 0.6 : 1, transition: "opacity 0.15s ease" }}
    >
      {ABAS.map((aba) => {
        const ativa = aba.key === abaAtiva;
        return (
          <button
            key={aba.key}
            type="button"
            onClick={() => irPara(aba.key)}
            className="border-b-2 px-3 py-2 text-sm transition-colors"
            style={{
              borderColor: ativa ? "var(--series-1)" : "transparent",
              color: ativa ? "var(--text-primary)" : "var(--text-secondary)",
              fontWeight: ativa ? 600 : 400,
            }}
          >
            {aba.label}
          </button>
        );
      })}
    </div>
  );
}

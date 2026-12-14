import Link from "next/link";
import { atualizarMetaComercialAction } from "./actions";

const MES_NOMES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

export type LinhaTabelaMetas = {
  storeId: string;
  code: string;
  nome: string;
  valorMeta: number | null; // null = canal sem meta cadastrada neste mês, NUNCA 0 fake
};

function formatMoeda(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

// Listagem de metas de 1 mês — SEMPRE mostra os 5 canais (ORDEM_CANAL), mesmo o que não tem meta
// cadastrada ainda (linha com "sem meta", nunca 0 fake) — getMetasComerciais já filtra só o que
// existe no banco, o merge contra a lista completa de canais acontece em page.tsx.
//
// Server Component (igual ao resto do app, "inteiramente server-rendered por searchParams" — ver
// detalhamento-modal.tsx) — edição inline usa Server Action direto num <form>, sem precisar de
// client-state; "histórico" é um Link que seta ?historico=storeId, não um client fetch.
export function TabelaMetas({
  linhas,
  ano,
  mes,
  canEdit,
  historicoHrefFor,
}: {
  linhas: LinhaTabelaMetas[];
  ano: number;
  mes: number;
  canEdit: boolean;
  historicoHrefFor: (storeId: string) => string;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface-1)]">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-[var(--gridline)] bg-[var(--page-plane)] text-[var(--text-muted)]">
            <th className="px-3 py-2 font-medium">Canal</th>
            <th className="px-3 py-2 text-right font-medium">
              Meta — {MES_NOMES[mes - 1]}/{ano}
            </th>
            <th className="px-3 py-2 text-right font-medium"></th>
          </tr>
        </thead>
        <tbody>
          {linhas.map((linha) => (
            <tr key={linha.storeId} className="border-b border-[var(--gridline)] last:border-0">
              <td className="px-3 py-2 font-medium text-[var(--text-primary)]">{linha.nome}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                {canEdit ? (
                  <form action={atualizarMetaComercialAction} className="flex items-center justify-end gap-1">
                    <input type="hidden" name="storeId" value={linha.storeId} />
                    <input type="hidden" name="ano" value={ano} />
                    <input type="hidden" name="mes" value={mes} />
                    <span className="text-[10px] text-[var(--text-muted)]">R$</span>
                    <input
                      type="number"
                      name="valorMeta"
                      defaultValue={linha.valorMeta ?? ""}
                      min={0}
                      step={100}
                      placeholder="sem meta"
                      className="w-28 rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-1.5 py-1 text-right text-xs tabular-nums text-[var(--text-primary)]"
                    />
                    <button type="submit" className="rounded-md border border-[var(--border)] px-1.5 py-1 text-[10px] text-[var(--text-muted)] hover:bg-[var(--page-plane)]" title="Salvar">
                      ✓
                    </button>
                  </form>
                ) : linha.valorMeta != null ? (
                  formatMoeda(linha.valorMeta)
                ) : (
                  <span className="text-[var(--text-muted)]">sem meta</span>
                )}
              </td>
              <td className="px-3 py-2 text-right">
                <Link href={historicoHrefFor(linha.storeId)} className="text-[10px] text-[var(--series-1)] hover:underline">
                  histórico
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

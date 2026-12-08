import { getSessionUser } from "@/lib/auth";
import { getStockAging, getAllStores, getMarcas, getTabelasPreco, getDistinctColecoes } from "@/lib/metrics";
import { canSeeFinancials, getGrupoRestriction, getStoreRestriction, getTabelaPrecoRestrictionSemAtacado } from "@/lib/permissions";
import { parseFilters, type RawSearchParams } from "@/lib/filters";
import { requireTabAccess } from "@/lib/tabs";
import { FilterBar } from "../filter-bar";
import { CollapsibleFilters } from "../collapsible-filters";
import { StatTile } from "../stat-tile";
import { PieChart } from "../pie-chart";
import { EnvelhecimentoTable } from "./envelhecimento-table";

function ageStatus(dias: number): { label: string; color: string } {
  if (dias <= 30) return { label: "Novo", color: "var(--status-good)" };
  if (dias <= 60) return { label: "Atenção", color: "var(--status-warning)" };
  if (dias <= 90) return { label: "Velho", color: "var(--status-serious)" };
  return { label: "Muito velho", color: "var(--status-critical)" };
}

export default async function EnvelhecimentoPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const user = await getSessionUser();
  if (!user) return null;
  requireTabAccess(user, user.role, "envelhecimento");
  const filtrosOpen = (await searchParams).filtros === "1";

  const grupoIn = await getGrupoRestriction(user.role);
  const allowedStores = getStoreRestriction(user);
  const allowedTabelasPreco = getTabelaPrecoRestrictionSemAtacado(user);
  const filters = {
    ...parseFilters(await searchParams, { allowedStoreIds: allowedStores, allowedTabelasPreco }),
    grupoIn,
  };

  const [allRows, stores, marcas, tabelasPreco, colecoes] = await Promise.all([
    getStockAging(filters),
    getAllStores(allowedStores),
    getMarcas(),
    getTabelasPreco(allowedTabelasPreco),
    getDistinctColecoes(),
  ]);

  // Itens que nunca venderam ficam de fora da tabela de envelhecimento: com só ~dias de
  // histórico real de vendas (sync via API começou em 2026-08-07), a maior parte do estoque
  // ainda não teve chance de vender nesse período — misturar os dois faz "nunca vendeu" (tratado
  // como "infinitamente velho") dominar a lista inteira e esconder os itens que realmente
  // envelheceram vendendo pouco, que é o dado que interessa aqui.
  const rows = allRows.filter(
    (r): r is typeof r & { diasDesdePrimeiraVenda: number } => r.diasDesdePrimeiraVenda !== null
  );
  const neverSoldCount = allRows.length - rows.length;

  // Valor imobilizado agregado (unifica estoque parado + valor em R$ numa tela só, item #4 da
  // matriz de priorização "evolução completa") — soma só as linhas com custo conhecido, nunca
  // trata ausência de valorCusto como R$0.
  const valorImobilizadoTotal = rows.reduce((s, r) => s + (r.valorImobilizado ?? 0), 0);
  const semCustoCount = rows.filter((r) => r.valorImobilizado == null).length;
  const showFinancials = canSeeFinancials(user);
  const formatBRL = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  return (
    <div>
      <CollapsibleFilters defaultOpen={filtrosOpen}>
        <FilterBar
          action="/dashboard/envelhecimento"
          stores={stores}
          marcas={marcas}
          tabelasPreco={tabelasPreco}
          colecoes={colecoes}
          showTabelaPreco
          showDate={false}
          filters={filters}
          showMarca={false}
        />
      </CollapsibleFilters>
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        Idade contada a partir da <strong>primeira venda</strong> daquele produto naquela loja (não
        da última) — pra saber desde quando ele realmente começou a vender. Só mostra itens com
        estoque disponível agora e que já venderam pelo menos uma vez.
      </p>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label="Itens com histórico de venda" value={String(rows.length)} />
        <StatTile
          label="Em estoque, nunca vendido"
          value={String(neverSoldCount)}
          status={neverSoldCount > 0 ? "warning" : "good"}
        />
        {showFinancials && (
          <StatTile
            label="Valor imobilizado (com histórico de venda)"
            value={formatBRL(valorImobilizadoTotal)}
            subValue={semCustoCount > 0 ? `${semCustoCount} linha(s) sem custo cadastrado, não entram nesse total` : undefined}
          />
        )}
      </div>
      {neverSoldCount > 0 && (
        <p className="mb-3 text-xs text-[var(--text-muted)]">
          {neverSoldCount} itens em estoque ainda não têm nenhuma venda registrada no período
          coberto pela sync — pode ser estoque parado ou só falta de histórico (a sync via API
          começou recentemente). Acompanhe esse número ao longo do tempo.
        </p>
      )}

      {rows.length > 0 && (
        <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
          <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Distribuição por idade</h2>
          <PieChart
            data={Object.entries(
              rows.reduce<Record<string, number>>((acc, r) => {
                const label = ageStatus(r.diasDesdePrimeiraVenda).label;
                acc[label] = (acc[label] ?? 0) + 1;
                return acc;
              }, {})
            ).map(([label, value]) => ({ label, value, percentual: (value / rows.length) * 100 }))}
          />
        </section>
      )}

      <EnvelhecimentoTable
        rows={rows.map((r) => ({ ...r, status: ageStatus(r.diasDesdePrimeiraVenda) }))}
        showFinancials={showFinancials}
      />
    </div>
  );
}

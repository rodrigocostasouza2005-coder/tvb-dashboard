import { getSessionUser } from "@/lib/auth";
import {
  getSellthroughByColecao,
  getSellthroughColecaoDetalhe,
  getColecoes,
  getStores,
  getMarcas,
  getTabelasPreco,
} from "@/lib/metrics";
import { getGrupoRestriction, getStoreRestriction, getMarcaRestriction, getTabelaPrecoRestrictionSemAtacado } from "@/lib/permissions";
import { parseFilters, type RawSearchParams } from "@/lib/filters";
import { requireTabAccess } from "@/lib/tabs";
import { FilterBar } from "../filter-bar";
import { GetForm } from "../get-form";
import { CollapsibleFilters } from "../collapsible-filters";
import { ColecaoSellthroughTable } from "./colecao-sellthrough-table";
import { ColecaoDetalheChart } from "./colecao-detalhe-chart";
import { ColecaoDetalheTable } from "./colecao-detalhe-table";

export default async function SellthroughPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const user = await getSessionUser();
  if (!user) return null;
  requireTabAccess(user, user.role, "sellthrough");

  const rawParams = await searchParams;
  const filtrosOpen = rawParams.filtros === "1";
  // Nome de parâmetro próprio (não "colecao") pra não colidir com o filtro básico de Coleção
  // (multi-seleção, no topo) — esse aqui é um drilldown de 1 coleção só, pro detalhe por produto.
  const colecaoParam = typeof rawParams.colecaoDetalhe === "string" && rawParams.colecaoDetalhe ? rawParams.colecaoDetalhe : undefined;

  const grupoIn = await getGrupoRestriction(user.role);
  const allowedStores = getStoreRestriction(user);
  const allowedMarcas = getMarcaRestriction(user);
  const allowedTabelasPreco = getTabelaPrecoRestrictionSemAtacado(user);
  const filters = {
    ...parseFilters(rawParams, { allowedStoreIds: allowedStores, allowedMarcas, allowedTabelasPreco }),
    grupoIn,
  };

  const [colecaoRows, detalheRows, colecoes, stores, marcas, tabelasPreco] = await Promise.all([
    getSellthroughByColecao(filters),
    getSellthroughColecaoDetalhe(filters, colecaoParam),
    getColecoes(filters),
    getStores(allowedStores),
    getMarcas(allowedMarcas),
    getTabelasPreco(allowedTabelasPreco),
  ]);

  // Achado em auditoria (2026-11-28): os 4 cards abaixo são rotulados "geral" (catálogo inteiro,
  // respeitando só os filtros base da FilterBar), mas até aqui somavam `detalheRows` — que fica
  // ESCOPADO pra 1 coleção só assim que o usuário usa o drill-down "Detalhe por produto" mais
  // abaixo (colecaoParam). Resultado real: escolher uma coleção no drill-down fazia "Sell-through
  // geral"/"Produzido"/"Vendas"/"Brindes" encolherem silenciosamente pra refletir só aquela
  // coleção, sem nenhum indício visual de que o número deixou de ser "geral" — o drill-down (uma
  // seção abaixo, sem relação visual com os cards) passou a determinar o que os cards do TOPO
  // mostram. Corrigido pra sempre derivar de `colecaoRows` (getSellthroughByColecao, nunca
  // filtrado por colecaoDetalhe) — os 4 cards agora são de verdade o catálogo inteiro, sempre;
  // `detalheRows` continua usado só no gráfico/tabela de detalhe abaixo, onde o escopo por
  // coleção É o comportamento pretendido.
  const totalProduzido = colecaoRows.reduce((s, r) => s + r.produzido, 0);
  const totalSaida = colecaoRows.reduce((s, r) => s + r.saida, 0);
  const totalVendido = colecaoRows.reduce((s, r) => s + r.vendido, 0);
  const totalBrinde = colecaoRows.reduce((s, r) => s + r.brinde, 0);
  const stGeral = totalProduzido > 0 ? (totalSaida / totalProduzido) * 100 : null;

  return (
    <div>
      <CollapsibleFilters defaultOpen={filtrosOpen}>
        <FilterBar
          action="/dashboard/sellthrough"
          stores={stores}
          marcas={marcas}
          tabelasPreco={tabelasPreco}
          colecoes={colecoes}
          showTabelaPreco
          showDate={false}
          filters={filters}
        />
      </CollapsibleFilters>

      {/* Stat cards */}
      <div className="mb-6 grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <p className="text-xs text-[var(--text-muted)]">Sell-through geral</p>
          <p className="mt-1 text-2xl font-bold">{stGeral != null ? `${stGeral.toFixed(1)}%` : "—"}</p>
          <p className="text-xs text-[var(--text-muted)]">saída / (estoque atual + saída)</p>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <p className="text-xs text-[var(--text-muted)]">Produzido</p>
          <p className="mt-1 text-2xl font-bold">{totalProduzido.toLocaleString("pt-BR")}</p>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <p className="text-xs text-[var(--text-muted)]">Vendas</p>
          <p className="mt-1 text-2xl font-bold">{totalVendido.toLocaleString("pt-BR")}</p>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <p className="text-xs text-[var(--text-muted)]">Brindes</p>
          <p className="mt-1 text-2xl font-bold">{totalBrinde.toLocaleString("pt-BR")}</p>
        </div>
      </div>

      {/* Tabela de coleções — ordenada por sell-through */}
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">Sell-through por coleção</h2>
        <a href="/dashboard/curva-vida-colecao" className="text-xs text-[var(--series-1)] hover:underline">
          Ver Cohort →
        </a>
      </div>
      <p className="mb-3 text-xs text-[var(--text-muted)]">
        Sell-through = saída / (estoque atual + saída), onde saída = vendas − devoluções + brindes. Cobre toda a vida de cada coleção.
      </p>
      <ColecaoSellthroughTable rows={colecaoRows} />

      {/* Filtro de coleção + detalhe grupo→produto */}
      <div className="mt-8 mb-3 flex items-center gap-3">
        <h2 className="text-base font-semibold">Detalhe por produto</h2>
        <GetForm action="/dashboard/sellthrough" className="flex items-center gap-2">
          <select
            name="colecaoDetalhe"
            defaultValue={colecaoParam ?? ""}
            className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-sm text-[var(--text-primary)]"
          >
            <option value="">Todas as coleções</option>
            {colecoes.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <button type="submit" className="rounded-md bg-[var(--series-1)] px-3 py-1.5 text-xs font-medium text-white">
            Filtrar
          </button>
        </GetForm>
      </div>

      {detalheRows.length > 0 && (
        <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
          <h3 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Sell-through por produto</h3>
          <ColecaoDetalheChart rows={detalheRows} />
        </section>
      )}

      <ColecaoDetalheTable rows={detalheRows} />
    </div>
  );
}

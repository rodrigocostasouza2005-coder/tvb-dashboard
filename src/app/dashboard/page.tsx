import { getSessionUser } from "@/lib/auth";
import { requireTabAccess } from "@/lib/tabs";
import {
  getKpiSummary,
  getSalesByDimension,
  getSalesByDay,
  getSalesByDayPerStore,
  getSalesByDayPerColecao,
  getStores,
  getMarcas,
  getTabelasPreco,
  getDistinctColecoes,
  getLastSyncs,
  getNovosERecorrentesClientes,
  getVariacaoReceitaLiquidaPorGrupo,
  getVisaoConsolidadaCompras,
  getMonthlySnapshotKpi,
  getVisaoGeralDistribuicao,
} from "@/lib/metrics";
import {
  canSeeFinancials,
  getGrupoRestriction,
  getStoreRestriction,
  getMarcaRestriction,
  getTabelaPrecoRestrictionSemAtacado,
} from "@/lib/permissions";
import { parseFilters, parseDimension, type RawSearchParams } from "@/lib/filters";
import { FilterBar } from "./filter-bar";
import { CollapsibleFilters } from "./collapsible-filters";
import { StatTile } from "./stat-tile";
import { DimensionToggle } from "./dimension-toggle";
import { SalesTrendChart } from "./sales-trend-chart";
import { TopBarChart } from "./top-bar-chart";
import { StoreCompareChart } from "./store-compare-chart";
import { VariacaoGrupoChart } from "./variacao-grupo-chart";

function formatBRL(value: number) {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatDateTime(date: Date) {
  // Sem timeZone explícito, o servidor formata em UTC (não no fuso de Brasília) — mostrava
  // 2-3h a mais que o horário real.
  return date.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
}

const SOURCE_LABEL: Record<string, string> = {
  SALES: "Vendas",
  STOCK: "Estoque",
  RETURNS: "Devoluções",
  PRODUCTION: "Produção",
  GIFTS: "Brinde",
};

// Ordem fixa de exibição — todo runSync() grava as 5 fontes quase no mesmo instante, então
// ordenar por horário fica meio aleatório; essa ordem é sempre a mesma, mais fácil de escanear.
const SOURCE_ORDER = ["SALES", "STOCK", "RETURNS", "PRODUCTION", "GIFTS"];

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const user = await getSessionUser();
  if (!user) return null;
  requireTabAccess(user, user.role, "visao-geral");

  const grupoIn = await getGrupoRestriction(user.role);
  const allowedStores = getStoreRestriction(user);
  const allowedMarcas = getMarcaRestriction(user);
  const allowedTabelasPreco = getTabelaPrecoRestrictionSemAtacado(user);
  const rawParams = await searchParams;
  const filtrosOpen = rawParams.filtros === "1";
  const filters = {
    ...parseFilters(rawParams, { allowedStoreIds: allowedStores, allowedMarcas, allowedTabelasPreco }),
    grupoIn,
  };
  const dimension = parseDimension(rawParams);
  const [kpi, salesByDimension, salesByColecao, salesByDayPerColecao, salesByDay, salesByDayPerStore, stores, marcas, tabelasPreco, colecoes, syncs, clientesNovosRecorrentes, variacaoGrupo, visaoCompras, kpiPedidos, visaoDistribuicao] =
    await Promise.all([
      getKpiSummary(filters),
      getSalesByDimension(filters, dimension),
      getSalesByDimension(filters, "colecao"),
      getSalesByDayPerColecao(filters),
      getSalesByDay(filters),
      getSalesByDayPerStore(filters),
      getStores(allowedStores),
      getMarcas(allowedMarcas),
      getTabelasPreco(allowedTabelasPreco),
      getDistinctColecoes(),
      getLastSyncs(),
      getNovosERecorrentesClientes(filters),
      getVariacaoReceitaLiquidaPorGrupo(filters),
      // Capital imobilizado (Best Seller + Drop já classificados) — pedido de governança/BI
      // (missão "evolução completa", Pilar III, 2026-12). Deliberadamente NÃO exibido no Mapa de
      // Compras: Rodrigo pediu (2026-11-29) pra tirar todo valor financeiro daquela tela, foco só
      // em quantidade física — a Visão Geral já mostra outros R$ (receita, devolução), então é o
      // lugar coerente pra esse indicador.
      getVisaoConsolidadaCompras({ grupoIn }),
      // Ticket médio (Pilar IV, item #3 da matriz de priorização) — reaproveita
      // getMonthlySnapshotKpi (já usado/testado na Lâmina Mensal, conta PEDIDO distinto via
      // storeId+dapicVendaId, não linha de item).
      //
      // Achado real (2026-12, revisão do Rodrigo no Preview): a Visão Geral usa
      // allowedTabelasPreco = getTabelaPrecoRestrictionSemAtacado(user) — ou seja, "Tabela
      // atacado" já é excluída de TODOS os números desta página por regra estabelecida (atacado
      // fica isolado na própria aba, nunca misturado no resto do Radar). Isso significa que
      // "participação por canal B2B/B2C" aqui SEMPRE mostraria Atacado=0%, não por falta de venda
      // real, mas porque o filtro de base já removeu esse dado antes de qualquer classificação de
      // canal rodar — métrica estruturalmente enganosa, removida. canal="todos" (não mais
      // b2b+b2c separados) é o número certo pra ticket médio nesse escopo.
      getMonthlySnapshotKpi(filters, "todos"),
      // Ruptura silenciosa (Pilar II, item #5 da matriz) — produto com estoque, mas faltando
      // tamanho que vendeu nos últimos 90 dias. Hoje só aparecia dentro da aba Inteligência de
      // Distribuição; expor aqui também pra não depender de abrir aquela tela pra notar o risco.
      // Mesmo motor (cacheado, 15min) — não duplica cálculo.
      getVisaoGeralDistribuicao({ grupoIn, storeIdsPermitidas: allowedStores }),
    ]);

  const showFinancials = canSeeFinancials(user);
  const top10 = salesByDimension.slice(0, 10);
  const dimensionLabel = dimension === "produto" ? "Produto" : dimension === "tamanho" ? "Tamanho" : "Grupo";
  const top10Colecao = salesByColecao.slice(0, 10);

  // Ticket médio usa receita BRUTA / pedidos, nunca líquida — mesma regra documentada em
  // lamina-mensal/page.tsx (devolução do mês pode ser de pedido de mês anterior, dividir líquida
  // pelo nº de pedidos deste período puxaria o ticket pra baixo sem relação real).
  const ticketMedio = kpiPedidos.orderCount > 0 ? kpiPedidos.revenueBruta / kpiPedidos.orderCount : null;

  return (
    <div>
      <CollapsibleFilters defaultOpen={filtrosOpen}>
        <FilterBar
          action="/dashboard"
          stores={stores}
          marcas={marcas}
          tabelasPreco={tabelasPreco}
          colecoes={colecoes}
          showTabelaPreco
          filters={filters}
        />
      </CollapsibleFilters>

      {/* Reorganizado em grupos com hierarquia (achado do Rodrigo, 2026-12): os KPIs novos
          (ticket médio, canal, capital imobilizado, ruptura silenciosa) viraram um grid só com
          tudo misturado — cada grupo abaixo é uma pergunta diferente ("como vendemos" / "pra
          quem" / "quem comprou" / "o que temos de estoque"), não uma lista plana de números. */}
      <section className="mb-6">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">Vendas</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <StatTile label="Unidades vendidas (brutas)" value={kpi.unitsSold.toLocaleString("pt-BR")} />
          {showFinancials && <StatTile label="Receita bruta" value={formatBRL(kpi.revenue)} />}
          {showFinancials && (
            <StatTile
              label="Receita líquida"
              value={formatBRL(kpi.revenue - kpi.valueReturned)}
              subValue={`devoluções: ${formatBRL(kpi.valueReturned)}`}
            />
          )}
          {showFinancials && ticketMedio != null && (
            <StatTile label="Ticket médio" value={formatBRL(ticketMedio)} subValue={`${kpiPedidos.orderCount.toLocaleString("pt-BR")} pedidos`} />
          )}
          <StatTile
            label="Devoluções"
            value={kpi.unitsReturned.toLocaleString("pt-BR")}
            subValue={showFinancials ? formatBRL(kpi.valueReturned) : undefined}
            trend={kpi.unitsReturned > 0 ? "down" : undefined}
          />
        </div>
      </section>


      <section className="mb-6">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">Estoque</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <StatTile label="Estoque atual" value={kpi.currentStock.toLocaleString("pt-BR")} />
          {showFinancials && (
            <StatTile
              label="Capital imobilizado (Best Seller + Drop)"
              value={formatBRL(visaoCompras.capitalImobilizadoTotal)}
              subValue={[
                visaoCompras.skusSemCustoCount > 0
                  ? `${visaoCompras.skusSemCustoCount} SKU(s) sem custo cadastrado, não entram nesse total`
                  : null,
                // Empresa toda por design (mesmo comportamento do Mapa de Compras) — avisa aqui
                // porque o card ao lado (Estoque atual) responde a loja/marca/tabela normalmente,
                // e sem o aviso parece bug quando o filtro muda e o número não acompanha.
                "Empresa toda — não filtra por loja/marca/tabela de preço",
              ]
                .filter(Boolean)
                .join(" · ")}
            />
          )}
          <a href="/dashboard/distribuicao-estoque" className="block">
            <StatTile
              label="Ruptura silenciosa"
              value={visaoDistribuicao.produtosGradeIncompleta.toLocaleString("pt-BR")}
              // Filtra por loja, mas não por marca/tabela de preço (limitação herdada de
              // Distribuição — ComparacaoFiltro não tem esses campos) — avisa pra não parecer bug
              // quando só esses 2 filtros mudam e o número não acompanha.
              subValue="produtos com tamanho vendido nos últimos 90 dias e 0 em estoque — ver Distribuição. Filtra por loja; não filtra por marca/tabela de preço"
              status={visaoDistribuicao.produtosGradeIncompleta > 0 ? "warning" : "good"}
            />
          </a>
        </div>
      </section>

      <section className="mb-6">
        <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-[var(--text-muted)]">Clientes</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
          <StatTile
            label="Clientes novos"
            value={clientesNovosRecorrentes.novos.toLocaleString("pt-BR")}
            trend={clientesNovosRecorrentes.novos > 0 ? "up" : undefined}
          />
          <StatTile
            label="Clientes recorrentes"
            value={clientesNovosRecorrentes.recorrentes.toLocaleString("pt-BR")}
            trend={clientesNovosRecorrentes.recorrentes > 0 ? "up" : undefined}
          />
        </div>
      </section>

      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
        <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Vendas ao longo do período</h2>
        <SalesTrendChart data={salesByDay} showRevenue={showFinancials} />
      </section>

      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
        <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Comparativo entre lojas (unidades líquidas)</h2>
        <StoreCompareChart data={salesByDayPerStore.data} series={salesByDayPerStore.series} />
      </section>

      <section className="mb-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium text-[var(--text-secondary)]">
            Top {dimensionLabel.toLowerCase()} {showFinancials ? "por receita" : "por vendas"}
          </h2>
          <DimensionToggle basePath="/dashboard" searchParams={rawParams} current={dimension} />
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
            <TopBarChart
              data={top10}
              valueKey={showFinancials ? "revenue" : "unitsSold"}
              showCurrency={showFinancials}
            />
          </div>
          <div className="overflow-x-auto overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--gridline)] text-left text-[var(--text-muted)]">
                  <th className="px-4 py-2 font-medium">{dimensionLabel}</th>
                  <th className="px-4 py-2 font-medium">Unidades brutas</th>
                  {showFinancials && <th className="px-4 py-2 font-medium">Receita bruta</th>}
                </tr>
              </thead>
              <tbody>
                {top10.map((g) => (
                  <tr key={g.key} className="border-b border-[var(--gridline)] last:border-0 hover:bg-[var(--page-plane)]">
                    <td className="px-4 py-2 font-medium">{g.key}</td>
                    <td className="px-4 py-2 tabular-nums">{g.unitsSold.toLocaleString("pt-BR")}</td>
                    {showFinancials && <td className="px-4 py-2 tabular-nums">{formatBRL(g.revenue)}</td>}
                  </tr>
                ))}
                {top10.length === 0 && (
                  <tr>
                    <td colSpan={showFinancials ? 3 : 2} className="px-4 py-6 text-center text-[var(--text-muted)]">
                      Sem vendas no período/filtro selecionado.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {showFinancials && (
        <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
          <h2 className="mb-1 text-sm font-medium text-[var(--text-secondary)]">
            Variação de receita líquida por grupo
          </h2>
          <p className="mb-3 text-xs text-[var(--text-muted)]">
            Vs. o período imediatamente anterior, de mesma duração. Receita líquida = bruta − devoluções (mesma regra do resto do Radar).
          </p>
          <VariacaoGrupoChart rows={variacaoGrupo} />
        </section>
      )}

      <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
        <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Comparativo por coleção (unidades líquidas)</h2>
        <StoreCompareChart data={salesByDayPerColecao.data} series={salesByDayPerColecao.series} />
      </section>

      <section className="mb-6">
        <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">
          Ranking por coleção (total do período) {showFinancials ? "(receita bruta)" : "(unidades brutas)"}
        </h2>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)] p-4">
            <TopBarChart
              data={top10Colecao}
              valueKey={showFinancials ? "revenue" : "unitsSold"}
              showCurrency={showFinancials}
            />
          </div>
          <div className="overflow-x-auto overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--gridline)] text-left text-[var(--text-muted)]">
                  <th className="px-4 py-2 font-medium">Coleção</th>
                  <th className="px-4 py-2 font-medium">Unidades brutas</th>
                  {showFinancials && <th className="px-4 py-2 font-medium">Receita bruta</th>}
                </tr>
              </thead>
              <tbody>
                {top10Colecao.map((c) => (
                  <tr key={c.key} className="border-b border-[var(--gridline)] last:border-0 hover:bg-[var(--page-plane)]">
                    <td className="px-4 py-2 font-medium">{c.key}</td>
                    <td className="px-4 py-2 tabular-nums">{c.unitsSold.toLocaleString("pt-BR")}</td>
                    {showFinancials && <td className="px-4 py-2 tabular-nums">{formatBRL(c.revenue)}</td>}
                  </tr>
                ))}
                {top10Colecao.length === 0 && (
                  <tr>
                    <td colSpan={showFinancials ? 3 : 2} className="px-4 py-6 text-center text-[var(--text-muted)]">
                      Sem vendas no período/filtro selecionado.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">
          Sincronizações — todas as fontes
        </h2>
        <ul className="flex flex-wrap gap-3 text-xs">
          {[...syncs]
            .sort((a, b) => SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source))
            .map((s) => (
              <li
                key={s.id}
                className="flex items-center gap-2 rounded-md border border-[var(--border)] px-3 py-1.5 text-[var(--text-muted)]"
              >
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: s.status === "SUCCESS" ? "var(--status-good)" : "var(--status-critical)" }}
                />
                <span className="font-medium text-[var(--text-primary)]">{SOURCE_LABEL[s.source] ?? s.source}</span>
                <span>{formatDateTime(s.startedAt)}</span>
                <span>{s.status === "SUCCESS" ? `ok (${s.recordsSynced})` : "falhou"}</span>
              </li>
            ))}
          {syncs.length === 0 && <li className="text-[var(--text-muted)]">Nenhuma sincronização registrada ainda.</li>}
        </ul>
      </section>
    </div>
  );
}

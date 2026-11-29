import Image from "next/image";
import { getSessionUser } from "@/lib/auth";
import { getMonthlySnapshotKpi, getMonthlySalesByStore, getMonthlyReturnsTotal, getSalesByDimension, getReturnsByDimension, netByReturns, getTopClientes, getStores, type DashboardFilters, type Canal } from "@/lib/metrics";
import { canSeeFinancials, getStoreRestriction, getMarcaRestriction, getTabelaPrecoRestriction, getGrupoRestriction } from "@/lib/permissions";
import { parseFilters, brasiliaDayStart, brasiliaDayEnd, todayBrasiliaStr, type RawSearchParams } from "@/lib/filters";
import { requireTabAccess } from "@/lib/tabs";
import { waHref } from "@/lib/whatsapp";
import { formatTelefoneDisplay } from "@/lib/phone";
import { StatTile } from "../stat-tile";
import { TrendChart } from "./trend-chart";
import { CollapsibleFilters } from "../collapsible-filters";
import { LaminaExport } from "./lamina-export";

const DATA_START_MONTH = "2025-09";

function formatBRL(value: number) {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

const MONTH_NAMES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro",
];

function formatMonthLabel(monthStr: string) {
  const [year, m] = monthStr.split("-");
  return `${MONTH_NAMES[parseInt(m) - 1]} de ${year}`;
}

function formatMonthShort(monthStr: string) {
  const [year, m] = monthStr.split("-");
  return `${MONTH_NAMES[parseInt(m) - 1].slice(0, 3)}/${year.slice(2)}`;
}

function pct(current: number, prev: number) {
  if (!prev) return null;
  return ((current - prev) / prev) * 100;
}

function monthRange(monthStr: string) {
  const [year, m] = monthStr.split("-").map(Number);
  const from = brasiliaDayStart(`${monthStr}-01`);
  const lastDay = new Date(year, m, 0).getDate();
  const todayStr = todayBrasiliaStr(new Date());
  const isCurrentMonth = todayStr.slice(0, 7) === monthStr;
  const to = isCurrentMonth ? brasiliaDayEnd(todayStr) : brasiliaDayEnd(`${monthStr}-${String(lastDay).padStart(2, "0")}`);
  return { from, to };
}

function monthEndStr(monthStr: string) {
  const [year, m] = monthStr.split("-").map(Number);
  const lastDay = new Date(year, m, 0).getDate();
  const todayStr = todayBrasiliaStr(new Date());
  return todayStr.slice(0, 7) === monthStr ? todayStr : `${monthStr}-${String(lastDay).padStart(2, "0")}`;
}

function shiftMonth(monthStr: string, delta: number) {
  const [year, m] = monthStr.split("-").map(Number);
  const d = new Date(year, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function allMonthsSince(startMonth: string, endMonth: string) {
  const months: string[] = [];
  let cursor = startMonth;
  while (cursor <= endMonth) {
    months.push(cursor);
    cursor = shiftMonth(cursor, 1);
  }
  return months.reverse();
}

function trendPoint(change: number | null) {
  if (change === null) return undefined;
  return change >= 0 ? ("good" as const) : ("critical" as const);
}

function changeLabel(change: number | null, compareLabel: string) {
  if (change === null) return undefined;
  return `${change >= 0 ? "▲" : "▼"} ${Math.abs(change).toFixed(1)}% vs ${compareLabel}`;
}

export default async function LaminaMensalPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const user = await getSessionUser();
  if (!user) return null;
  requireTabAccess(user, user.role, "lamina-mensal");

  const rawParams = await searchParams;
  const filtrosOpen = rawParams.filtros === "1";
  const todayMonth = todayBrasiliaStr(new Date()).slice(0, 7);
  const month = typeof rawParams.month === "string" && /^\d{4}-\d{2}$/.test(rawParams.month)
    ? rawParams.month
    : todayMonth;
  // Comparação é opt-in — só mostra variação (▲/▼) quando o usuário escolhe um mês e aperta
  // "Comparar" (pedido do Rodrigo em 2026-09-08). Sem isso, "compareMonth" ainda existe como
  // valor padrão pro <select>, mas não busca nem exibe nada.
  const isComparing = typeof rawParams.compare === "string" && /^\d{4}-\d{2}$/.test(rawParams.compare);
  const compareMonth = typeof rawParams.compare === "string" && /^\d{4}-\d{2}$/.test(rawParams.compare)
    ? rawParams.compare
    : shiftMonth(month, -1);
  const canal: Canal = rawParams.canal === "b2b" || rawParams.canal === "b2c" ? rawParams.canal : "todos";

  const grupoIn = await getGrupoRestriction(user.role);
  const allowedStores = getStoreRestriction(user);
  const allowedMarcas = getMarcaRestriction(user);
  const allowedTabelasPreco = getTabelaPrecoRestriction(user);

  // Reaproveita a mesma lógica de seleção+permissão de loja do resto do dashboard (parâmetro
  // "store", grupos "id1|id2" expandidos, cruzado com o que o usuário pode ver) — só usa o
  // storeIds daqui, from/to são recalculados abaixo a partir do mês escolhido.
  const selectedStoreIds = parseFilters(rawParams, { allowedStoreIds: allowedStores }).storeIds ?? allowedStores;
  const storeOptions = await getStores(allowedStores);

  const baseRestriction = {
    storeIds: selectedStoreIds,
    marcas: allowedMarcas,
    tabelasPreco: allowedTabelasPreco,
    grupoIn,
  };

  const { from: curFrom, to: curTo } = monthRange(month);
  const { from: cmpFrom, to: cmpTo } = monthRange(compareMonth);
  const trendStartMonth = shiftMonth(month, -5);
  const { from: trendFrom } = monthRange(trendStartMonth);

  const curFilters: DashboardFilters = { ...baseRestriction, from: curFrom, to: curTo };
  const cmpFilters: DashboardFilters = { ...baseRestriction, from: cmpFrom, to: cmpTo };
  const trendFilters: DashboardFilters = { ...baseRestriction, from: trendFrom, to: curTo };

  const showFinancials = canSeeFinancials(user);

  function clienteFichaHref(nome: string) {
    const p = new URLSearchParams();
    p.set("cliente", nome);
    p.set("from", `${month}-01`);
    p.set("to", monthEndStr(month));
    return `/dashboard/clientes-ficha?${p.toString()}`;
  }

  // cmpKpi só é buscado quando o usuário está de fato comparando — com zerado, pct() abaixo já
  // devolve null (prev=0 é falsy), e os badges de variação somem sozinhos sem precisar de outra
  // condição espalhada pelo JSX.
  const zeroKpi = { unitsBruta: 0, revenueBruta: 0, orderCount: 0, unitsReturned: 0, valueReturned: 0 };
  const [curKpi, cmpKpi, trendRaw, returnsPorMes, topGruposBruta, returnsPorGrupo, topProdutosBruta, returnsPorProduto, topClientes] = await Promise.all([
    getMonthlySnapshotKpi(curFilters, canal),
    isComparing ? getMonthlySnapshotKpi(cmpFilters, canal) : Promise.resolve(zeroKpi),
    getMonthlySalesByStore(trendFilters, canal),
    canal !== "b2b" ? getMonthlyReturnsTotal(trendFilters) : Promise.resolve(new Map<string, number>()),
    getSalesByDimension(curFilters, "grupo", canal),
    canal !== "b2b" ? getReturnsByDimension(curFilters, "grupo") : Promise.resolve([]),
    getSalesByDimension(curFilters, "produto", canal),
    canal !== "b2b" ? getReturnsByDimension(curFilters, "produto") : Promise.resolve([]),
    showFinancials ? getTopClientes(curFilters, null, 5, canal, true) : Promise.resolve([]),
  ]);

  // Devolução é sempre B2C — quando canal="b2b" nem buscamos devolução acima (líquida = bruta).
  const topGrupos = netByReturns(topGruposBruta, returnsPorGrupo).sort((a, b) => b.revenue - a.revenue);
  const topProdutos = netByReturns(topProdutosBruta, returnsPorProduto).sort((a, b) => b.revenue - a.revenue);

  const trendData = trendRaw.data.map((d) => {
    const bruta = trendRaw.series.reduce((s, k) => s + (d.revenue[k] ?? 0), 0);
    const devolvido = returnsPorMes.get(d.month) ?? 0;
    return { month: d.month, revenue: bruta - devolvido };
  });

  // Devolução é sempre B2C (confirmado pelo Rodrigo) — getMonthlySnapshotKpi já zera
  // valueReturned/unitsReturned quando canal="b2b", então líquida = bruta nesse caso
  // automaticamente, sem precisar de um caso especial aqui.
  const curRevenueLiquida = curKpi.revenueBruta - curKpi.valueReturned;
  const cmpRevenueLiquida = cmpKpi.revenueBruta - cmpKpi.valueReturned;
  const curUnitsLiquida = curKpi.unitsBruta - curKpi.unitsReturned;
  const cmpUnitsLiquida = cmpKpi.unitsBruta - cmpKpi.unitsReturned;
  // Ticket médio usa BRUTA, não líquida — devolução do mês pode ser de um pedido de mês
  // anterior (returnDate != saleDate do pedido original), então dividir líquida pelo número
  // de pedidos DESSE mês puxava o ticket pra baixo sem relação real com os pedidos contados.
  const curTicket = curKpi.orderCount > 0 ? curKpi.revenueBruta / curKpi.orderCount : 0;
  const cmpTicket = cmpKpi.orderCount > 0 ? cmpKpi.revenueBruta / cmpKpi.orderCount : 0;

  const revenueBrutaChange = pct(curKpi.revenueBruta, cmpKpi.revenueBruta);
  const revenueLiquidaChange = pct(curRevenueLiquida, cmpRevenueLiquida);
  const unitsBrutaChange = pct(curKpi.unitsBruta, cmpKpi.unitsBruta);
  const unitsLiquidaChange = pct(curUnitsLiquida, cmpUnitsLiquida);
  const ticketChange = pct(curTicket, cmpTicket);
  const ordersChange = pct(curKpi.orderCount, cmpKpi.orderCount);

  const compareLabel = formatMonthShort(compareMonth);

  const top5 = topProdutos.slice(0, 5);
  const maxRevenue = Math.max(1, ...top5.map((p) => p.revenue));
  const top5Grupos = topGrupos.slice(0, 5);
  const maxRevenueGrupo = Math.max(1, ...top5Grupos.map((p) => p.revenue));

  const isCurrentMonth = month === todayMonth;
  const monthOptions = allMonthsSince(DATA_START_MONTH, todayMonth);

  // Toggle multi-select de loja (mesmo param "store" que o resto do dashboard usa) — clicar
  // adiciona/remove aquela loja da seleção, mantendo as outras já marcadas.
  const rawStoreSelection = Array.isArray(rawParams.store) ? rawParams.store : rawParams.store ? [rawParams.store] : [];

  // Preserva a seleção de loja em qualquer outro link (mês/comparar/canal) — só troca o
  // parâmetro pedido em overrides.
  const baseQuery = (overrides: Record<string, string>) => {
    const params = new URLSearchParams({ month, compare: compareMonth, canal, ...overrides });
    for (const v of rawStoreSelection) params.append("store", v);
    return `/dashboard/lamina-mensal?${params.toString()}`;
  };

  function storeToggleHref(optionId: string) {
    const next = rawStoreSelection.includes(optionId)
      ? rawStoreSelection.filter((v) => v !== optionId)
      : [...rawStoreSelection, optionId];
    const params = new URLSearchParams({ month, compare: compareMonth, canal, filtros: "1" });
    for (const v of next) params.append("store", v);
    return `/dashboard/lamina-mensal?${params.toString()}`;
  }
  const allStoresHref = (() => {
    const params = new URLSearchParams({ month, compare: compareMonth, canal, filtros: "1" });
    return `/dashboard/lamina-mensal?${params.toString()}`;
  })();

  // A lâmina exportada não leva os controles de filtro (são interativos) — essa linha deixa o
  // recorte auto-explicativo pra quem só recebe a imagem/PDF, sem precisar abrir o dashboard.
  const escopoPartes: string[] = [];
  if (canal !== "todos") escopoPartes.push(canal === "b2b" ? "Canal: Atacado (B2B)" : "Canal: Varejo (B2C)");
  if (rawStoreSelection.length > 0) {
    const nomes = storeOptions.filter((s) => rawStoreSelection.includes(s.id)).map((s) => s.name);
    if (nomes.length) escopoPartes.push(`Lojas: ${nomes.join(", ")}`);
  }

  return (
    <div className="mx-auto max-w-3xl">
      {/* Barra de navegação — não faz parte da lâmina exportada (é interativa) */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
        <h1 className="text-lg font-semibold text-[var(--text-primary)]">Lâmina Mensal</h1>
        <div className="flex items-center gap-2 text-sm">
          <a href={baseQuery({ month: shiftMonth(month, -1) })} className="rounded-md border border-[var(--border)] px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--page-plane)]">
            ← {formatMonthShort(shiftMonth(month, -1))}
          </a>
          {!isCurrentMonth && (
            <a href={baseQuery({ month: shiftMonth(month, 1) })} className="rounded-md border border-[var(--border)] px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--page-plane)]">
              {formatMonthShort(shiftMonth(month, 1))} →
            </a>
          )}
        </div>
      </div>

      {/* Controles: comparar com / canal / loja */}
      <CollapsibleFilters defaultOpen={filtrosOpen}>
        <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
          <form method="get" action="/dashboard/lamina-mensal" className="flex items-end gap-2 text-sm">
            <input type="hidden" name="month" value={month} />
            <input type="hidden" name="canal" value={canal} />
            <input type="hidden" name="filtros" value="1" />
            {rawStoreSelection.map((v) => (
              <input key={v} type="hidden" name="store" value={v} />
            ))}
            <label className="flex flex-col gap-1">
              <span className="text-xs text-[var(--text-muted)]">Comparar com</span>
              <select
                name="compare"
                defaultValue={compareMonth}
                className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-[var(--text-primary)]"
              >
                {monthOptions.filter((m) => m !== month).map((m) => (
                  <option key={m} value={m}>{formatMonthLabel(m)}</option>
                ))}
              </select>
            </label>
            <button type="submit" className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-3 py-1.5 text-[var(--text-secondary)] hover:bg-[var(--page-plane)]">
              Comparar
            </button>
            {isCurrentMonth && isComparing && (
              <span className="text-[11px] text-[var(--text-muted)]">
                ⚠ {formatMonthLabel(month)} ainda não terminou — comparação parcial vs. mês completo.
              </span>
            )}
          </form>

          <div className="flex gap-1">
            {([
              { value: "todos", label: "Todos" },
              { value: "b2b", label: "B2B (atacado)" },
              { value: "b2c", label: "B2C (varejo)" },
            ] as const).map((opt) => (
              <a
                key={opt.value}
                href={baseQuery({ canal: opt.value, filtros: "1" })}
                className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                  canal === opt.value
                    ? "border-[var(--series-1)] bg-[var(--series-1)] text-white"
                    : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
                }`}
              >
                {opt.label}
              </a>
            ))}
          </div>
        </div>

        {storeOptions.length > 1 && (
          <div className="mb-6 flex flex-wrap items-center gap-1.5 -mt-3">
            <span className="mr-1 text-xs text-[var(--text-muted)]">Loja:</span>
            <a
              href={allStoresHref}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                rawStoreSelection.length === 0
                  ? "border-[var(--series-1)] bg-[var(--series-1)] text-white"
                  : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
              }`}
            >
              Todas
            </a>
            {storeOptions.map((s) => (
              <a
                key={s.id}
                href={storeToggleHref(s.id)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  rawStoreSelection.includes(s.id)
                    ? "border-[var(--series-1)] bg-[var(--series-1)] text-white"
                    : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
                }`}
              >
                {s.name}
              </a>
            ))}
          </div>
        )}
      </CollapsibleFilters>

      {/* Área exportável — tudo daqui pra baixo vira a imagem/PDF baixado */}
      <LaminaExport filename={`TVB-Lamina-${month}`}>
        <div className="mx-auto rounded-xl border border-[var(--border)] bg-[var(--surface-1)] p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)] sm:p-8">
          {/* Letterhead */}
          <div className="mb-5 flex items-center justify-between gap-4 border-b-2 border-[var(--series-1)] pb-4">
            <div className="flex items-center gap-3">
              <div className="rounded-md bg-white p-1 leading-[0]">
                <Image src="/tvb-logo.png" alt="TVB Shorts" width={36} height={28} className="rounded-sm" />
              </div>
              <div>
                <div className="text-xs font-medium tracking-wide text-[var(--text-muted)] uppercase">TVB Shorts</div>
                <h2 className="text-xl font-semibold text-[var(--text-primary)]">Lâmina Mensal — {formatMonthLabel(month)}</h2>
                {escopoPartes.length > 0 && (
                  <p className="mt-0.5 text-xs text-[var(--text-secondary)]">{escopoPartes.join(" · ")}</p>
                )}
              </div>
            </div>
          </div>

          {/* KPIs principais */}
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {showFinancials && (
              <>
                <StatTile
                  label="Receita bruta"
                  value={formatBRL(curKpi.revenueBruta)}
                  subValue={changeLabel(revenueBrutaChange, compareLabel)}
                  status={trendPoint(revenueBrutaChange)}
                />
                <StatTile
                  label="Receita líquida"
                  value={formatBRL(curRevenueLiquida)}
                  subValue={changeLabel(revenueLiquidaChange, compareLabel)}
                  status={trendPoint(revenueLiquidaChange)}
                />
                <StatTile
                  label="Ticket médio"
                  value={formatBRL(curTicket)}
                  subValue={changeLabel(ticketChange, compareLabel)}
                  status={trendPoint(ticketChange)}
                />
              </>
            )}
            <StatTile
              label="Peças brutas"
              value={curKpi.unitsBruta.toLocaleString("pt-BR")}
              subValue={changeLabel(unitsBrutaChange, compareLabel)}
              status={trendPoint(unitsBrutaChange)}
            />
            <StatTile
              label="Peças líquidas"
              value={curUnitsLiquida.toLocaleString("pt-BR")}
              subValue={changeLabel(unitsLiquidaChange, compareLabel)}
              status={trendPoint(unitsLiquidaChange)}
            />
            <StatTile
              label="Pedidos"
              value={curKpi.orderCount.toLocaleString("pt-BR")}
              subValue={changeLabel(ordersChange, compareLabel)}
              status={trendPoint(ordersChange)}
            />
          </div>

          {isCurrentMonth && isComparing && (
            <p className="mb-6 -mt-4 flex items-center gap-1 text-xs text-[var(--text-muted)]">
              <span aria-hidden="true">⚠</span>
              {formatMonthLabel(month)} ainda não terminou — as variações (▲/▼) acima comparam um mês
              parcial contra {compareLabel} completo, não dois meses equivalentes.
            </p>
          )}

          {canal === "b2b" && (
            <p className="mb-6 -mt-4 text-xs text-[var(--text-muted)]">
              * B2B não tem devolução (é sempre B2C) — líquida = bruta nessa visão.
            </p>
          )}

          {/* Tendência */}
          {showFinancials && trendData.length >= 2 && (
            <section className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--page-plane)] p-4">
              <h3 className="mb-1 text-sm font-medium text-[var(--text-secondary)]">Tendência de receita líquida (últimos 6 meses)</h3>
              <TrendChart data={trendData} />
            </section>
          )}

          {/* Principais grupos + Principais produtos lado a lado — cabem os dois na largura fixa da lâmina */}
          <div className="mb-4 grid grid-cols-2 gap-4">
            <section className="rounded-lg border border-[var(--border)] bg-[var(--page-plane)] p-4">
              <h3 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Principais grupos (receita líquida)</h3>
              {top5Grupos.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">Sem vendas no período.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {top5Grupos.map((g, i) => (
                    <li key={g.key} className="flex items-center gap-2">
                      <span className="w-4 text-xs font-medium text-[var(--text-muted)]">{i + 1}</span>
                      <span className="flex-1 truncate text-sm text-[var(--text-primary)]">{g.key}</span>
                      <div className="h-2 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--surface-1)]">
                        <div
                          className="h-full rounded-full bg-[var(--series-1)]"
                          style={{ width: `${(g.revenue / maxRevenueGrupo) * 100}%` }}
                        />
                      </div>
                      <span className="w-20 shrink-0 text-right text-xs tabular-nums text-[var(--text-secondary)]">
                        {showFinancials ? formatBRL(g.revenue) : `${g.unitsSold.toLocaleString("pt-BR")} un.`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="rounded-lg border border-[var(--border)] bg-[var(--page-plane)] p-4">
              <h3 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Principais produtos (receita líquida)</h3>
              {top5.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">Sem vendas no período.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {top5.map((p, i) => (
                    <li key={p.key} className="flex items-center gap-2">
                      <span className="w-4 text-xs font-medium text-[var(--text-muted)]">{i + 1}</span>
                      <span className="flex-1 truncate text-sm text-[var(--text-primary)]">{p.key}</span>
                      <div className="h-2 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--surface-1)]">
                        <div
                          className="h-full rounded-full bg-[var(--series-1)]"
                          style={{ width: `${(p.revenue / maxRevenue) * 100}%` }}
                        />
                      </div>
                      <span className="w-20 shrink-0 text-right text-xs tabular-nums text-[var(--text-secondary)]">
                        {showFinancials ? formatBRL(p.revenue) : `${p.unitsSold.toLocaleString("pt-BR")} un.`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {showFinancials && (
            <section className="rounded-lg border border-[var(--border)] bg-[var(--page-plane)] p-4">
              <h3 className="mb-3 text-sm font-medium text-[var(--text-secondary)]">Top 5 clientes do mês</h3>
              {topClientes.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">Sem clientes identificados no período.</p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {topClientes.map((c, i) => {
                    const telefone = c.telefone;
                    return (
                      <li key={c.cliente} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="w-4 shrink-0 text-xs font-medium text-[var(--text-muted)]">{i + 1}</span>
                          <a href={clienteFichaHref(c.cliente)} className="truncate text-sm text-[var(--text-primary)] hover:underline">{c.cliente}</a>
                          {telefone && (
                            <a
                              href={waHref(telefone)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="shrink-0 text-xs tabular-nums text-[var(--series-1)] hover:underline"
                            >
                              {formatTelefoneDisplay(telefone)}
                            </a>
                          )}
                        </span>
                        <span className="shrink-0 text-right text-xs tabular-nums text-[var(--text-primary)]">
                          {formatBRL(c.receitaLiquida)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          <p className="mt-6 border-t border-[var(--border)] pt-3 text-center text-xs text-[var(--text-muted)]">
            TVB Radar — gerado em {new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}
          </p>
        </div>
      </LaminaExport>
    </div>
  );
}

import { getSessionUser } from "@/lib/auth";
import {
  getMapaDeComprasDetalhado,
  getClassificacaoFilterOptions,
  getClassificacaoPorProduto,
  getVisaoConsolidadaCompras,
  getRecomendacoesBestSeller,
  getRecomendacoesDrop,
  getTamanhoBreakdown,
  getAvaliacaoDecisoesPorProdutoGrupoPeriodo,
  getPosicoesEstoque,
  getDistinctGrupos,
  getDistinctTamanhos,
  getPremissasCrescimento,
  getVisaoAnaliticaMapaCompras,
  getHistoricoEstoquePorCanal,
  getContextoComercialMes,
  getTamanhosPorGrupo,
} from "@/lib/metrics";
import { StatusComercialProduto, TipoCompraProduto } from "@prisma/client";
import { getGrupoRestriction } from "@/lib/permissions";
import { requireTabAccess } from "@/lib/tabs";
import { toArray, todayBrasiliaStr, type RawSearchParams } from "@/lib/filters";
import { MatrizCompras } from "./mapa-compras-grid";
import { InteligenciaFiltros } from "./inteligencia/filtros";
import { ConsolidadoView } from "./inteligencia/consolidado-view";
import { AvaliacaoDecisoesView } from "./avaliacao/avaliacao-view";
import { particionarMatrizCompras } from "./matriz-helpers";
import { TabsNav } from "./tabs-nav";
import { FiltrosAnalitica } from "./visao-analitica/filtros-analitica";
import { VisaoAnaliticaView } from "./visao-analitica/visao-analitica-view";
import { MapaEstoqueEDemanda } from "./visao-analitica/mapa-estoque-demanda";
import { IndicadoresComerciaisCompras } from "./planejamento-mensal/indicadores-comerciais-compras";
import { ContextoComercialCompras } from "./planejamento-mensal/contexto-comercial-compras";
import { PremissasDrawer } from "./premissas-drawer";
import { DetalhamentoModal } from "./detalhamento-modal";
import { ConsolidadoMapaComprasView } from "./consolidado/consolidado-mapa-compras";

const BASE_PATH = "/dashboard/mapa-compras";

export default async function MapaComprasPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const user = await getSessionUser();
  if (!user) return null;
  requireTabAccess(user, user.role, "mapa-compras");

  const rawParams = await searchParams;
  const aba = rawParams.aba === "planejamento" ? "planejamento" : rawParams.aba === "consolidado" ? "consolidado" : "analitica";
  const grupoFiltro = toArray(rawParams.grupo);
  const colecaoFiltro = toArray(rawParams.colecao);
  const statusFiltro = toArray(rawParams.status).filter((s): s is StatusComercialProduto =>
    Object.values(StatusComercialProduto).includes(s as StatusComercialProduto)
  );
  const horizonteDias = Number(rawParams.horizonte) || 30;
  const busca = typeof rawParams.busca === "string" ? rawParams.busca : "";

  // Filtros da Visão Analítica (seção 4/5.1) — `grupo` é compartilhado com InteligenciaFiltros
  // (seção 19: filtros comuns entre as 2 abas); os demais são específicos desta aba.
  const bestSellerFiltro = rawParams.bestSeller === "bs" || rawParams.bestSeller === "nbs" ? rawParams.bestSeller : "todos";
  const posicaoFiltro = typeof rawParams.posicao === "string" ? rawParams.posicao : "";
  const tamanhoFiltro = typeof rawParams.tamanho === "string" ? rawParams.tamanho : "";
  const periodoDias = Number(rawParams.periodo) || 90;

  const premissasAbertas = rawParams.premissas === "1";
  const detalheGrupo = typeof rawParams.detalheGrupo === "string" ? rawParams.detalheGrupo : null;
  const detalheMes = typeof rawParams.detalheMes === "string" ? rawParams.detalheMes : null;
  // Produto selecionado no "Mapa de Estoque e Demanda" (pedido do Rodrigo, 2026-12-11): antes só
  // existia como state local do React — perdia a seleção ao recarregar e não dava pra compartilhar
  // link. Chave composta "grupo::produto" (mesma usada internamente em mapa-compras-grid.tsx para
  // produtoSelecionado), resolvida contra gruposMatriz logo abaixo.
  const produtoParam = typeof rawParams.produto === "string" ? rawParams.produto : null;

  const grupoRestricaoPermissao = await getGrupoRestriction(user.role);
  const grupoIn =
    grupoFiltro.length > 0 ? grupoFiltro.filter((g) => !grupoRestricaoPermissao || grupoRestricaoPermissao.includes(g)) : grupoRestricaoPermissao;
  const colecaoIn = colecaoFiltro.length > 0 ? colecaoFiltro : undefined;
  const statusComercialIn = statusFiltro.length > 0 ? statusFiltro : undefined;

  const comprasFiltro = { grupoIn, colecaoIn, statusComercialIn, horizonteDiasOverride: horizonteDias };
  // Cobertura, Crescimento e Premissas alimentam a recomendação de compra da empresa toda — só
  // ADMIN/GESTAO edita (actions.ts já trava isso no servidor; aqui só escondemos o controle de
  // quem não pode).
  const canEdit = user.role === "ADMIN" || user.role === "GESTAO";

  const [
    grupos,
    classificacaoPorProduto,
    bsRows,
    dropRows,
    filtroOpcoes,
    visao,
    avaliacoesDecisoes,
    posicoesEstoque,
    distinctGrupos,
    distinctTamanhos,
    premissas,
  ] = await Promise.all([
    getMapaDeComprasDetalhado({ grupoIn, colecaoIn }),
    getClassificacaoPorProduto(),
    getRecomendacoesBestSeller(comprasFiltro),
    getRecomendacoesDrop(comprasFiltro),
    getClassificacaoFilterOptions(),
    getVisaoConsolidadaCompras(comprasFiltro),
    getAvaliacaoDecisoesPorProdutoGrupoPeriodo(),
    getPosicoesEstoque(),
    getDistinctGrupos(),
    getDistinctTamanhos(),
    getPremissasCrescimento(),
  ]);

  const todosProdutos = [...new Set(grupos.flatMap((g) => g.produtos.map((p) => p.produto)))];

  const bsPorCod = new Map(bsRows.map((r) => [r.cod, r]));
  const dropPorCod = new Map(dropRows.map((r) => [r.cod, r]));
  const todosMeses = grupos[0]?.meses.map((m) => m.mes) ?? [];
  const gruposMatriz = particionarMatrizCompras(grupos, classificacaoPorProduto, bsPorCod, dropPorCod, todosMeses);

  // Resolve produtoParam ("grupo::produto") contra gruposMatriz — mesma fonte já calculada,
  // nenhuma query nova. Null quando o param não bate com nada (produto saiu do filtro atual,
  // link antigo, etc) — MapaEstoqueEDemanda trata like "nenhum selecionado", nunca lança erro.
  const produtoInicial = (() => {
    if (!produtoParam) return null;
    const [grupoNome, ...resto] = produtoParam.split("::");
    const produtoNome = resto.join("::");
    const grupo = gruposMatriz.find((g) => g.grupo === grupoNome);
    if (!grupo) return null;
    const bs = grupo.bestSeller.produtos.find((p) => p.produto === produtoNome);
    if (bs) return { grupo: grupoNome, tipo: TipoCompraProduto.BEST_SELLER, produto: bs };
    const drop = grupo.drop.produtos.find((p) => p.produto === produtoNome);
    if (drop) return { grupo: grupoNome, tipo: TipoCompraProduto.DROP, produto: drop };
    return null;
  })();

  // Resumo da Compra da Visão Analítica reaproveita bsRows/dropRows filtrados pelo MESMO grupo
  // (ver visao-analitica-view.tsx) — nunca um 2º cálculo divergente.
  const todasPosicoes = [...posicoesEstoque.lojas, ...(posicoesEstoque.cdSite ? [posicoesEstoque.cdSite] : [])];
  const posicaoSelecionada = todasPosicoes.find((p) => p.posicaoId === posicaoFiltro);

  // Auditoria de performance 2026-12-15 (navegação lenta no dashboard): estas 3 consultas eram
  // disparadas em SEQUÊNCIA (await, uma após a outra), mas nenhuma delas depende do resultado das
  // outras duas (tamanhoPorProduto só depende de `grupos`/grupoIn, já resolvidos acima;
  // visaoAnalitica só depende de posicaoSelecionada, também já resolvido acima; historicoEstoque
  // só depende de grupoIn). Medido no dev (instrumentação temporária, removida): em sequência,
  // getTamanhoBreakdown ~2.3s + getVisaoAnaliticaMapaCompras ~9.7s + getHistoricoEstoquePorCanal
  // ~12.2s somavam ~24s SÓ nesse trecho, de um total de ~25-30s da rota inteira. Juntando num único
  // Promise.all (mesmo resultado, mesmo cálculo, só concorrência) o tempo desse trecho passa a ser
  // o da mais lenta das três (~12.2s), não a soma — sem mudar nenhum número exibido.
  const [tamanhoPorProduto, visaoAnalitica, historicoEstoque] = await Promise.all([
    todosProdutos.length > 0
      ? getTamanhoBreakdown({ from: new Date(0), to: new Date(), grupoIn }, todosProdutos)
      : Promise.resolve(new Map()),
    aba === "analitica"
      ? getVisaoAnaliticaMapaCompras({
          grupoIn: grupoIn && grupoIn.length > 0 ? grupoIn : undefined,
          colecaoIn: colecaoIn && colecaoIn.length > 0 ? colecaoIn : undefined,
          bestSeller: bestSellerFiltro,
          storeIds: posicaoSelecionada?.storeIds,
          tamanho: tamanhoFiltro || undefined,
          periodoDias,
        })
      : Promise.resolve(null),
    // Histórico de estoque por canal (seção 3 do pedido do Rodrigo, 2026-11-30) — mesma fonte
    // compartilhada com a Área Estoque (getHistoricoEstoquePorCanal), filtrado pelo mesmo grupo já
    // ativo nesta aba, só pra validar a compra sugerida, nunca uma recomendação nova.
    aba === "analitica"
      ? getHistoricoEstoquePorCanal({ grupoIn: grupoIn && grupoIn.length > 0 ? grupoIn : undefined })
      : Promise.resolve(null),
  ]);

  // Parte 5 do módulo Metas Comerciais (2026-12-11) — contexto comercial é sempre do mês ATUAL
  // (Brasília), independente dos meses de projeção filtrados nesta tela — "ritmo pra bater a meta
  // agora" não depende de qual mês futuro o comprador está olhando na matriz.
  const contextoComercial =
    aba === "planejamento"
      ? await (() => {
          const [anoAtualStr, mesAtualStr] = todayBrasiliaStr(new Date()).split("-");
          return getContextoComercialMes(Number(anoAtualStr), Number(mesAtualStr));
        })()
      : null;

  // Aba "Consolidado" (pedido do Rodrigo, 2026-12-14) — só busca grupos+tamanhos disponíveis
  // (listas leves, já cacheadas, ver getDistinctGrupos/getTamanhosPorGrupo em core.ts); o
  // consolidado de verdade (grupo+tamanho escolhidos) é buscado à parte via Server Action
  // (consolidado/actions.ts), nunca aqui no carregamento da página — essa aba não precisa de
  // nenhum grupo pré-selecionado pra abrir.
  const tamanhosPorGrupoConsolidado = aba === "consolidado" ? await getTamanhosPorGrupo() : null;

  function queryAtual(): Record<string, string | string[] | undefined> {
    return {
      aba,
      grupo: grupoFiltro,
      colecao: colecaoFiltro,
      status: statusFiltro,
      horizonte: String(horizonteDias),
      busca,
      bestSeller: bestSellerFiltro,
      posicao: posicaoFiltro,
      tamanho: tamanhoFiltro,
      periodo: String(periodoDias),
    };
  }

  function hrefSemParams(...nomes: string[]): string {
    const params = new URLSearchParams();
    const atual = queryAtual();
    for (const [k, v] of Object.entries(atual)) {
      if (nomes.includes(k)) continue;
      if (typeof v === "string" && v) params.set(k, v);
      else if (Array.isArray(v)) for (const vv of v) params.append(k, vv);
    }
    return `${BASE_PATH}?${params.toString()}`;
  }

  function hrefComParam(chave: string, valor: string): string {
    const params = new URLSearchParams();
    const atual = queryAtual();
    for (const [k, v] of Object.entries(atual)) {
      if (k === chave) continue;
      if (typeof v === "string" && v) params.set(k, v);
      else if (Array.isArray(v)) for (const vv of v) params.append(k, vv);
    }
    params.set(chave, valor);
    return `${BASE_PATH}?${params.toString()}`;
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">Mapa de Compras</h1>
          <p className="text-sm text-[var(--text-muted)]">Inteligência de demanda, estoque, crescimento e planejamento de compras.</p>
        </div>
        <a
          href={hrefComParam("premissas", "1")}
          className="rounded-md border border-[var(--series-1)] px-3 py-1.5 text-xs font-medium text-[var(--series-1)] hover:bg-[color-mix(in_srgb,var(--series-1)_12%,transparent)]"
        >
          Premissas de Projeção
        </a>
      </div>

      <TabsNav basePath={BASE_PATH} abaAtiva={aba} />

      {aba === "analitica" && visaoAnalitica ? (
        <>
          {/* Pedido do Rodrigo 2026-11-29: selecionar um grupo de produto e a tela inteira virar
              o mapa de compras dedicado dele, com efeito imediato (sem botão Aplicar) — ver
              feedback_inline_controls. Substitui o select de Grupo que existia dentro do form de
              filtros (preservado via hidden input lá, pra não se perder ao aplicar outro filtro). */}
          <div className="mb-3 flex flex-wrap gap-1.5">
            <a
              href={hrefSemParams("grupo")}
              className={`rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap ${
                grupoFiltro.length === 0
                  ? "border-[var(--series-1)] bg-[color-mix(in_srgb,var(--series-1)_15%,transparent)] text-[var(--series-1)]"
                  : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
              }`}
            >
              Todos
            </a>
            {distinctGrupos.map((g) => (
              <a
                key={g}
                href={hrefComParam("grupo", g)}
                className={`rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap ${
                  grupoFiltro[0] === g
                    ? "border-[var(--series-1)] bg-[color-mix(in_srgb,var(--series-1)_15%,transparent)] text-[var(--series-1)]"
                    : "border-[var(--border)] bg-[var(--surface-1)] text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
                }`}
              >
                {g}
              </a>
            ))}
          </div>

          <FiltrosAnalitica
            basePath={BASE_PATH}
            abaAtiva={aba}
            colecoes={filtroOpcoes.colecoes}
            posicoes={todasPosicoes}
            tamanhos={distinctTamanhos}
            value={{
              grupo: grupoFiltro[0] ?? "",
              colecao: colecaoFiltro[0] ?? "",
              bestSeller: bestSellerFiltro,
              posicaoId: posicaoFiltro,
              tamanho: tamanhoFiltro,
              periodoDias,
              busca,
            }}
          />
          <VisaoAnaliticaView
            resultado={visaoAnalitica}
            bsRows={grupoIn && grupoIn.length > 0 ? bsRows.filter((r) => grupoIn.includes(r.grupo)) : bsRows}
            dropRows={grupoIn && grupoIn.length > 0 ? dropRows.filter((r) => grupoIn.includes(r.grupo)) : dropRows}
            nomeEscopo={grupoFiltro[0] ?? "o catálogo filtrado"}
            historicoEstoque={historicoEstoque ?? { pontos: [], primeiroDiaReal: null, ultimoDiaReal: null, totalDiasReais: 0 }}
          />

          {/* Redesign 2026-11-29: a tabela mensal (antes só na aba Planejamento Mensal) agora
              também aparece aqui, com o painel de detalhe do produto selecionado ao lado — a
              Visão Analítica vira a tela unificada pedida pelo Rodrigo. */}
          <MapaEstoqueEDemanda
            grupos={gruposMatriz}
            canEdit={canEdit}
            tamanhoPorProduto={tamanhoPorProduto}
            busca={busca}
            basePath={BASE_PATH}
            produtoInicial={produtoInicial}
          />
        </>
      ) : aba === "planejamento" ? (
        <>
          <div className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-3">
            <h2 className="mb-2 text-sm font-medium text-[var(--text-secondary)]">
              Como chegamos no número de "Vendas" projetadas (colunas futuras, por produto)
            </h2>
            <ol className="list-decimal space-y-1 pl-5 text-xs text-[var(--text-muted)]">
              <li>Pega a receita líquida do GRUPO (não do produto) no mesmo mês do ano anterior.</li>
              <li>
                Aplica o crescimento efetivo das <a href={hrefComParam("premissas", "1")} className="text-[var(--series-1)] hover:underline">Premissas de Projeção</a> (cenário × ajuste
                do grupo + ajuste manual do mês), multiplicado pelo momentum real recente.
              </li>
              <li>
                Reparte essa receita projetada do grupo entre os produtos dele, usando o % de
                participação de cada produto na receita do grupo no último mês completo realizado —
                esse percentual fica fixo, não muda mês a mês.
              </li>
              <li>
                Converte a fatia de receita projetada de cada produto em unidades, dividindo pelo preço
                médio de venda desse produto (média dos últimos 3 meses; sem venda nesse período, cai
                pra média do histórico inteiro). Produto sem nenhuma venda histórica projeta 0.
              </li>
            </ol>
          </div>

          {contextoComercial && <ContextoComercialCompras contexto={contextoComercial} />}

          <IndicadoresComerciaisCompras grupos={grupos} queryBase={queryAtual()} />

          <InteligenciaFiltros
            basePath={BASE_PATH}
            grupos={filtroOpcoes.grupos}
            colecoes={filtroOpcoes.colecoes}
            statusComercialDisponiveis={filtroOpcoes.statusComercialEmUso}
            value={{ grupoIn: grupoFiltro, colecaoIn: colecaoFiltro, statusComercialIn: statusFiltro, horizonteDias, busca }}
          />

          <MatrizCompras grupos={gruposMatriz} canEdit={canEdit} tamanhoPorProduto={tamanhoPorProduto} busca={busca} />
        </>
      ) : aba === "consolidado" && tamanhosPorGrupoConsolidado ? (
        <ConsolidadoMapaComprasView grupos={distinctGrupos} tamanhosPorGrupo={tamanhosPorGrupoConsolidado} />
      ) : null}

      {/* Achado na auditoria de layout (2026-11-28): esta seção (Verba sugerida/Priorização de
          orçamento, Fila de revisão & Alertas, Avaliação de decisões) ficava ANTES do conteúdo das
          2 abas — como a Fila de revisão abre automaticamente quando há pendências (hoje, 200
          produtos no catálogo de dev), o usuário tinha que rolar por centenas de cards antes de
          ver o dashboard novo de qualquer uma das abas. Preservada 100% (mesmos componentes, mesmo
          comportamento de abrir sozinha quando há pendência), só movida pra DEPOIS do conteúdo
          principal da aba ativa — nunca escondida, só não compete mais pela primeira dobra. */}
      <hr className="my-6 border-[var(--border)]" />

      <ConsolidadoView visao={visao} canEdit={canEdit} />

      <details className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface-1)]">
        <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-[var(--text-secondary)]">
          Avaliação de decisões de compra (recomendado vs. realizado)
          {avaliacoesDecisoes.length > 0 && (
            <span className="ml-2 rounded-full bg-[var(--border)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
              {avaliacoesDecisoes.length}
            </span>
          )}
        </summary>
        <div className="border-t border-[var(--border)] p-4">
          <AvaliacaoDecisoesView avaliacoes={avaliacoesDecisoes} />
        </div>
      </details>

      {premissasAbertas && (
        <PremissasDrawer
          fecharHref={hrefSemParams("premissas")}
          premissas={premissas}
          posicoes={todasPosicoes}
          grupos={distinctGrupos}
          canEdit={canEdit}
        />
      )}

      {detalheGrupo && detalheMes && (
        <DetalhamentoModal
          grupo={detalheGrupo}
          mes={detalheMes}
          premissas={premissas}
          fecharHref={hrefSemParams("detalheGrupo", "detalheMes")}
        />
      )}
    </div>
  );
}

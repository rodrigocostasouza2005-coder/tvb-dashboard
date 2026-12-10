"use client";

import { useState, useRef, useEffect } from "react";
import { TipoCompraProduto } from "@prisma/client";
import { updateCoberturaMetaAction } from "./actions";
import { ConfirmarDecisaoForm } from "./inteligencia/forms";
import type { GrupoMatrizUnificado, ProdutoMatriz } from "./matriz-helpers";
import type { TamanhoBreakdownRow } from "@/lib/metrics";

type MesLinha = GrupoMatrizUnificado["totalMeses"][number];

const MES_NOMES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
function formatMes(mes: string) {
  const [y, m] = mes.split("-");
  return `${MES_NOMES[parseInt(m) - 1]}/${y.slice(2)}`;
}

const METRICAS: { key: keyof MesLinha; label: string; destaque?: boolean; decimal?: boolean }[] = [
  { key: "estoqueInicial", label: "Estoque inicial" },
  { key: "recebimento", label: "Recebimento" },
  { key: "vendas", label: "Vendas (líquido)" },
  { key: "bonificacoes", label: "Bonificações" },
  { key: "estoqueFinal", label: "Estoque final", destaque: true },
  { key: "estoqueIdeal", label: "Estoque ideal (cobertura)" },
  { key: "coberturaAtual", label: "Cobertura (meses)", decimal: true },
  { key: "faltaComprar", label: "Falta comprar", destaque: true },
];

// Redesign 2026-11-30 (pedido do Rodrigo, ao vivo no dev): as 8 métricas por produto ficavam
// todas despejadas junto, sem hierarquia ("eu não quero nesse layout"). Nenhuma informação foi
// removida — só reorganizada em 2 níveis: CHAVE (Estoque final + Falta comprar, o que decide se
// "está bem" ou "precisa comprar") sempre visível ao expandir um produto; DETALHE (as outras 6)
// atrás de um 2º toggle "ver detalhe completo", fechado por padrão.
const METRICAS_CHAVE = METRICAS.filter((m) => m.destaque);
const METRICAS_DETALHE = METRICAS.filter((m) => !m.destaque);

function fmtUn(v: number | null) {
  return v == null ? "—" : v.toLocaleString("pt-BR");
}

function tituloCelula(mes: MesLinha, metrica: (typeof METRICAS)[number], valor: number | null): string | undefined {
  if (metrica.key === "estoqueFinal") {
    return `Estoque final: ${fmtUn(mes.estoqueFinal)} un. · Ideal: ${fmtUn(mes.estoqueIdeal)} un. · Cobertura: ${
      mes.coberturaAtual != null ? mes.coberturaAtual.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) : "—"
    } meses · ${mes.tipo === "projetado" ? "projetado" : "realizado"}`;
  }
  if (metrica.key === "faltaComprar" && (valor ?? 0) > 0) {
    return `Falta comprar: ${fmtUn(valor)} un. (ideal ${fmtUn(mes.estoqueIdeal)} − estoque final ${fmtUn(mes.estoqueFinal)})`;
  }
  return undefined;
}

function Celula({ valor, mes, metrica }: { valor: number | null; mes: MesLinha; metrica: (typeof METRICAS)[number] }) {
  const isFalta = metrica.key === "faltaComprar";
  const faltaPositiva = isFalta && (valor ?? 0) > 0;
  const vazio =
    valor === null ||
    (valor === 0 && (isFalta || (mes.tipo === "realizado" ? metrica.key !== "estoqueFinal" && metrica.key !== "estoqueInicial" : false)));
  return (
    <td
      title={tituloCelula(mes, metrica, valor)}
      className="min-w-[76px] border-b border-[var(--gridline)] px-2 py-1.5 text-right text-xs tabular-nums"
      style={{
        backgroundColor: faltaPositiva
          ? "color-mix(in srgb, var(--status-critical) 10%, transparent)"
          : mes.tipo === "projetado"
            ? "color-mix(in srgb, var(--series-1) 4%, transparent)"
            : undefined,
        color: faltaPositiva ? "var(--status-critical)" : metrica.destaque ? "var(--text-primary)" : "var(--text-secondary)",
        fontWeight: metrica.destaque ? 600 : 400,
      }}
    >
      {vazio ? (
        <span className="text-[var(--text-muted)]">—</span>
      ) : metrica.decimal ? (
        valor!.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
      ) : (
        valor!.toLocaleString("pt-BR")
      )}
    </td>
  );
}

function BlocoLinhas({ meses, indent = false, metricas = METRICAS }: { meses: MesLinha[]; indent?: boolean; metricas?: typeof METRICAS }) {
  return (
    <>
      {metricas.map((metrica) => (
        <tr key={metrica.label} className="hover:bg-[var(--page-plane)]">
          <td
            className={`sticky left-0 z-10 border-b border-[var(--gridline)] bg-[var(--surface-1)] px-3 py-1.5 text-xs whitespace-nowrap ${indent ? "pl-8 text-[var(--text-muted)]" : "text-[var(--text-secondary)]"}`}
          >
            {metrica.label}
          </td>
          {meses.map((mes) => (
            <Celula key={mes.mes} valor={mes[metrica.key] as number | null} mes={mes} metrica={metrica} />
          ))}
        </tr>
      ))}
    </>
  );
}

// Sparkline inline (SVG puro, sem dependência nova) do Estoque Final mês a mês — visível já no
// produto FECHADO, pra dar uma leitura visual imediata sem precisar expandir nada. Ponto vermelho
// marca mês com "falta comprar" > 0; linha pontilhada marca o início da projeção.
function Sparkline({ meses }: { meses: MesLinha[] }) {
  if (meses.length === 0) return null;
  const valores = meses.map((m) => m.estoqueFinal ?? 0);
  const max = Math.max(1, ...valores);
  const w = 108;
  const h = 22;
  const pad = 2;
  const step = valores.length > 1 ? (w - pad * 2) / (valores.length - 1) : 0;
  const pontos = valores.map((v, i): [number, number] => [pad + i * step, h - pad - (v / max) * (h - pad * 2)]);
  const primeiroProjIdx = meses.findIndex((m) => m.tipo === "projetado");
  return (
    <svg width={w} height={h} className="inline-block shrink-0 align-middle" aria-hidden>
      {primeiroProjIdx > 0 && (
        <line x1={pontos[primeiroProjIdx][0]} y1={0} x2={pontos[primeiroProjIdx][0]} y2={h} stroke="var(--border)" strokeDasharray="2 2" strokeWidth={1} />
      )}
      <polyline points={pontos.map(([x, y]) => `${x},${y}`).join(" ")} fill="none" stroke="var(--series-1)" strokeWidth={1.5} />
      {meses.map((m, i) =>
        (m.faltaComprar ?? 0) > 0 ? <circle key={i} cx={pontos[i][0]} cy={pontos[i][1]} r={1.7} fill="var(--status-critical)" /> : null
      )}
    </svg>
  );
}

function Badge({ cor, children, title }: { cor: string; children: React.ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className="whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold"
      style={{ backgroundColor: `color-mix(in srgb, ${cor} 15%, transparent)`, color: cor }}
    >
      {children}
    </span>
  );
}

// Linha de recomendação (não é mês nenhum — é o número explicável que vem da Inteligência de
// Compras, horizonte/orçamento, separado da grade mês a mês) + premissas/avisos num <details>
// nativo (sem JS extra) + a ação de confirmar decisão humana (seção 9), reaproveitada tal como já
// existia.
function LinhaRecomendacao({ tipo, grupoNome, produto, mesesHeader, canEdit }: { tipo: TipoCompraProduto; grupoNome: string; produto: ProdutoMatriz; mesesHeader: string[]; canEdit: boolean }) {
  const r = produto.recomendacao;
  return (
    <tr>
      <td className="sticky left-0 z-10 bg-[var(--page-plane)] px-3 py-1.5 pl-8" colSpan={1}>
        <div className="flex flex-wrap items-center gap-1.5">
          {produto.divergente && (
            <Badge cor="var(--status-warning)" title="As cores deste produto têm classificações diferentes entre si (Best Seller/Drop) — mostrado no lado que teve mais receita.">
              classificação divergente por cor
            </Badge>
          )}
          {r == null ? (
            <span className="text-[10px] text-[var(--text-muted)]">Sem dado suficiente pra calcular recomendação.</span>
          ) : tipo === TipoCompraProduto.BEST_SELLER ? (
            <>
              <Badge cor={!r.confiavel ? "var(--status-warning)" : "var(--status-good)"}>
                Sugestão de compra: {r.quantidadeSugerida.toLocaleString("pt-BR")} un{r.valorEstimado != null ? ` (R$ ${r.valorEstimado.toLocaleString("pt-BR", { maximumFractionDigits: 0 })})` : ""}
              </Badge>
              {r.coberturaAtualDias != null && (
                <span className="text-[10px] text-[var(--text-muted)]">cobertura atual: {r.coberturaAtualDias.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}d</span>
              )}
            </>
          ) : (
            <>
              {r.sellThroughAtual != null && (
                <Badge cor="var(--text-secondary)">Sell-through: {r.sellThroughAtual.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%</Badge>
              )}
              {r.riscoRuptura && <Badge cor="var(--status-critical)">Risco de ruptura</Badge>}
              {r.riscoSobra && <Badge cor="var(--status-warning)">Risco de sobra</Badge>}
              {r.bloqueadoRecompra && <Badge cor="var(--text-muted)">Recompra bloqueada</Badge>}
              {r.precisaConfirmacaoHumana && <Badge cor="var(--status-warning)">Precisa confirmação</Badge>}
              {!r.bloqueadoRecompra && r.quantidadeSugerida > 0 && (
                <Badge cor="var(--status-good)">
                  Sugestão: {r.quantidadeSugerida.toLocaleString("pt-BR")} un{r.valorEstimado != null ? ` (R$ ${r.valorEstimado.toLocaleString("pt-BR", { maximumFractionDigits: 0 })})` : ""}
                </Badge>
              )}
            </>
          )}
          {r != null && (r.premissas.length > 0 || r.avisos.length > 0) && (
            <details className="inline-block">
              <summary className="cursor-pointer text-[10px] text-[var(--text-muted)] underline">premissas/avisos</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10px] text-[var(--text-muted)]">
                {[...r.premissas, ...r.avisos].map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </details>
          )}
          {canEdit && r != null && !r.bloqueadoRecompra && r.quantidadeSugerida > 0 && (
            // cods[0]: quando o produto tem mais de 1 tamanho/SKU classificado, a decisão grava
            // contra o primeiro cod como representante — a quantidade aprovada já é a soma de
            // todos os tamanhos (ver agregarBestSeller/agregarDrop em matriz-helpers.ts).
            <ConfirmarDecisaoForm
              cod={produto.cods[0]}
              grupo={grupoNome}
              tipoCompra={tipo}
              quantidadeSugerida={r.quantidadeSugerida}
              premissas={{ premissas: r.premissas, avisos: r.avisos }}
            />
          )}
        </div>
      </td>
      {mesesHeader.map((mes) => (
        <td key={mes} className="bg-[var(--page-plane)]" />
      ))}
    </tr>
  );
}

function TamanhoLinha({ linhas, mesesHeader }: { linhas: TamanhoBreakdownRow[]; mesesHeader: string[] }) {
  return (
    <tr>
      <td className="sticky left-0 z-10 bg-[var(--surface-1)] px-3 py-1.5 pl-10" colSpan={1}>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
          {linhas.length === 0 ? (
            <span className="text-[var(--text-muted)]">Sem detalhe por tamanho.</span>
          ) : (
            linhas.map((l) => (
              <span key={l.tamanho} className="whitespace-nowrap rounded-md border border-[var(--gridline)] px-1.5 py-0.5">
                <strong>{l.tamanho}</strong>: estoque {l.estoque.toLocaleString("pt-BR")} · vendido {l.vendido.toLocaleString("pt-BR")}
              </span>
            ))
          )}
        </div>
      </td>
      {mesesHeader.map((mes) => (
        <td key={mes} className="bg-[var(--surface-1)]" />
      ))}
    </tr>
  );
}

function ProdutoBloco({
  tipo,
  grupoNome,
  produto,
  mesesHeader,
  canEdit,
  tamanhoPorProduto,
  onSelect,
  selecionado,
}: {
  tipo: TipoCompraProduto;
  grupoNome: string;
  produto: ProdutoMatriz;
  mesesHeader: string[];
  canEdit: boolean;
  tamanhoPorProduto: Map<string, TamanhoBreakdownRow[]>;
  onSelect?: (sel: { grupo: string; tipo: TipoCompraProduto; produto: ProdutoMatriz }) => void;
  selecionado?: boolean;
}) {
  const [aberto, setAberto] = useState(false);
  const [detalheCompleto, setDetalheCompleto] = useState(false);
  const tamanhos = tamanhoPorProduto.get(produto.produto) ?? [];
  const faltaTotalProduto = produto.meses.reduce((s, m) => s + (m.faltaComprar ?? 0), 0);

  return (
    <>
      <tr
        className={selecionado ? "outline outline-2 -outline-offset-2 outline-[var(--series-1)]" : undefined}
        style={selecionado ? { backgroundColor: "color-mix(in srgb, var(--series-1) 7%, transparent)" } : undefined}
      >
        <td className="sticky left-0 z-10 bg-[var(--page-plane)] px-3 py-1.5 pl-6 text-xs font-medium whitespace-nowrap text-[var(--text-primary)]" colSpan={1}>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setAberto((v) => !v)} className="flex items-center gap-1.5" title={aberto ? "Recolher" : "Ver detalhe mensal"}>
              <span className="inline-block w-3 text-[var(--text-muted)] transition-transform duration-150" style={{ transform: aberto ? "rotate(90deg)" : "rotate(0deg)" }}>
                ▸
              </span>
            </button>
            {onSelect ? (
              <button
                type="button"
                onClick={() => onSelect({ grupo: grupoNome, tipo, produto })}
                className="hover:underline"
                title="Selecionar pra ver o detalhe completo"
              >
                {produto.produto}
              </button>
            ) : (
              produto.produto
            )}
            {tamanhos.length > 0 && <span className="text-[10px] font-normal text-[var(--text-muted)]">({tamanhos.length} tam.)</span>}
            <Sparkline meses={produto.meses} />
            {faltaTotalProduto > 0 && (
              <Badge cor="var(--status-critical)" title="Soma de 'falta comprar' em todos os meses mostrados">
                falta {faltaTotalProduto.toLocaleString("pt-BR")}
              </Badge>
            )}
          </div>
        </td>
        {mesesHeader.map((mes) => (
          <td key={mes} className="bg-[var(--page-plane)]" />
        ))}
      </tr>
      {aberto && <TamanhoLinha linhas={tamanhos} mesesHeader={mesesHeader} />}
      {aberto && <LinhaRecomendacao tipo={tipo} grupoNome={grupoNome} produto={produto} mesesHeader={mesesHeader} canEdit={canEdit} />}
      {aberto && <BlocoLinhas meses={produto.meses} indent metricas={METRICAS_CHAVE} />}
      {aberto && (
        <tr>
          <td className="sticky left-0 z-10 bg-[var(--surface-1)] py-1 pl-10" colSpan={1}>
            <button type="button" onClick={() => setDetalheCompleto((v) => !v)} className="text-[10px] font-medium text-[var(--series-1)] hover:underline">
              {detalheCompleto ? "ocultar" : "ver"} detalhe mês a mês completo (estoque inicial, recebimento, vendas, bonificações, ideal, cobertura)
            </button>
          </td>
          {mesesHeader.map((mes) => (
            <td key={mes} className="bg-[var(--surface-1)]" />
          ))}
        </tr>
      )}
      {aberto && detalheCompleto && <BlocoLinhas meses={produto.meses} indent metricas={METRICAS_DETALHE} />}
    </>
  );
}

// Sub-bloco fixo dentro de um grupo (BESTSELLER ou Drop) — mesmo idioma de expand/collapse já
// usado em todo o resto da tela (useState boolean + ▸ rotacionado): o subtotal do sub-bloco
// fica sempre visível; expandir revela os produtos individuais classificados nele (o "ver quais
// produtos são Bestseller" que o Rodrigo pediu).
function SubBlocoClassificacao({
  tipo,
  label,
  cor,
  grupoNome,
  meses,
  produtos,
  mesesHeader,
  canEdit,
  tamanhoPorProduto,
  onSelect,
  produtoSelecionado,
  abrirAutomaticamente,
}: {
  tipo: TipoCompraProduto;
  label: string;
  cor: string;
  grupoNome: string;
  meses: MesLinha[];
  produtos: ProdutoMatriz[];
  mesesHeader: string[];
  canEdit: boolean;
  tamanhoPorProduto: Map<string, TamanhoBreakdownRow[]>;
  onSelect?: (sel: { grupo: string; tipo: TipoCompraProduto; produto: ProdutoMatriz }) => void;
  produtoSelecionado?: string | null;
  // Seleção em 1 clique (pedido do Rodrigo, 2026-12-10): quando o clique na linha do GRUPO já
  // seleciona um produto representativo deste sub-bloco (ver GrupoBloco), ele nasce já aberto —
  // sem isso o painel lateral mostraria o produto escolhido mas a lista continuaria fechada,
  // obrigando um 2º clique manual só pra ver onde ele está.
  abrirAutomaticamente?: boolean;
}) {
  const [aberto, setAberto] = useState(abrirAutomaticamente ?? false);

  return (
    <>
      <tr>
        <td className="sticky left-0 z-10 bg-[var(--surface-1)] px-3 py-1.5 pl-6" colSpan={1}>
          <button type="button" onClick={() => setAberto((v) => !v)} className="flex items-center gap-1.5 text-left text-xs font-bold tracking-wide uppercase" style={{ color: cor }}>
            <span className="inline-block w-3 transition-transform" style={{ transform: aberto ? "rotate(90deg)" : "rotate(0deg)" }}>
              ▸
            </span>
            {label}
            <span className="text-[10px] font-normal text-[var(--text-muted)]">({produtos.length})</span>
          </button>
        </td>
        {mesesHeader.map((mes) => (
          <td key={mes} className="bg-[var(--surface-1)]" />
        ))}
      </tr>
      <BlocoLinhas meses={meses} indent />
      {aberto &&
        produtos.map((produto) => (
          <ProdutoBloco
            key={produto.produto}
            tipo={tipo}
            grupoNome={grupoNome}
            produto={produto}
            mesesHeader={mesesHeader}
            canEdit={canEdit}
            tamanhoPorProduto={tamanhoPorProduto}
            onSelect={onSelect}
            selecionado={produtoSelecionado === `${grupoNome}::${produto.produto}`}
          />
        ))}
    </>
  );
}

function GrupoBloco({
  grupo,
  mesesHeader,
  canEdit,
  tamanhoPorProduto,
  onSelect,
  produtoSelecionado,
}: {
  grupo: GrupoMatrizUnificado;
  mesesHeader: string[];
  canEdit: boolean;
  tamanhoPorProduto: Map<string, TamanhoBreakdownRow[]>;
  onSelect?: (sel: { grupo: string; tipo: TipoCompraProduto; produto: ProdutoMatriz }) => void;
  produtoSelecionado?: string | null;
}) {
  const [aberto, setAberto] = useState(false);
  const faltaTotal = grupo.totalMeses.reduce((s, m) => s + m.faltaComprar, 0);
  const totalProdutos = grupo.bestSeller.produtos.length + grupo.drop.produtos.length;

  // Seleção em 1 clique (pedido do Rodrigo, 2026-12-10): antes, ver o detalhe de QUALQUER
  // produto exigia 3 cliques (expandir grupo → expandir Best Seller/Drop → clicar produto) —
  // ponto mais torto do redesign de 29/11 em relação à imagem de referência, que sugeria clique
  // direto na linha do grupo. Agora o próprio clique no grupo já seleciona um produto
  // representativo (o 1º Best Seller, senão o 1º Drop) pro painel lateral, e abre direto o
  // sub-bloco em que ele está — só resta 1 clique a mais se o usuário quiser trocar de produto.
  const tipoRepresentativo = grupo.bestSeller.produtos.length > 0 ? TipoCompraProduto.BEST_SELLER : TipoCompraProduto.DROP;
  const produtoRepresentativo = grupo.bestSeller.produtos[0] ?? grupo.drop.produtos[0];

  function handleHeaderClick() {
    const abrindo = !aberto;
    setAberto(abrindo);
    if (abrindo && onSelect && produtoRepresentativo) {
      onSelect({ grupo: grupo.grupo, tipo: tipoRepresentativo, produto: produtoRepresentativo });
    }
  }

  return (
    <>
      <tr className="border-t-2 border-[var(--border)]">
        <td className="sticky left-0 z-10 bg-[var(--surface-1)] px-3 py-2" colSpan={1}>
          <button type="button" onClick={handleHeaderClick} className="flex items-center gap-1.5 text-left text-sm font-semibold text-[var(--text-primary)]">
            <span className="inline-block w-3 text-[var(--text-muted)] transition-transform" style={{ transform: aberto ? "rotate(90deg)" : "rotate(0deg)" }}>
              ▸
            </span>
            {grupo.grupo}
            <span className="text-xs font-normal text-[var(--text-muted)]">({totalProdutos})</span>
          </button>
        </td>
        {mesesHeader.map((mes, i) => (
          <td key={mes} className="bg-[var(--surface-1)] px-2 py-2">
            {i === 0 && canEdit && (
              <form action={updateCoberturaMetaAction} className="flex items-center gap-1 whitespace-nowrap">
                <input type="hidden" name="grupo" value={grupo.grupo} />
                <span className="text-[10px] text-[var(--text-muted)]">Cobertura</span>
                <input
                  type="number"
                  name="mesesCobertura"
                  defaultValue={grupo.coberturaMeses}
                  min={0.1}
                  step={0.1}
                  className="w-12 rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-1 py-0.5 text-right text-[10px] tabular-nums text-[var(--text-primary)]"
                />
                <button type="submit" className="rounded-md border border-[var(--border)] px-1 text-[10px] text-[var(--text-muted)] hover:bg-[var(--page-plane)]" title="Salvar">
                  ✓
                </button>
              </form>
            )}
            {i === 0 && !canEdit && (
              <span className="text-[10px] whitespace-nowrap text-[var(--text-muted)]">Cobertura {grupo.coberturaMeses.toLocaleString("pt-BR")} meses</span>
            )}
            {i === 1 && faltaTotal > 0 && <Badge cor="var(--status-critical)">falta {faltaTotal.toLocaleString("pt-BR")} no total</Badge>}
          </td>
        ))}
      </tr>
      <BlocoLinhas meses={grupo.totalMeses} />
      {aberto && (
        <>
          <SubBlocoClassificacao
            tipo={TipoCompraProduto.BEST_SELLER}
            label="BESTSELLER"
            cor="var(--series-1)"
            grupoNome={grupo.grupo}
            meses={grupo.bestSeller.meses}
            produtos={grupo.bestSeller.produtos}
            mesesHeader={mesesHeader}
            canEdit={canEdit}
            tamanhoPorProduto={tamanhoPorProduto}
            onSelect={onSelect}
            produtoSelecionado={produtoSelecionado}
            abrirAutomaticamente={!!onSelect && tipoRepresentativo === TipoCompraProduto.BEST_SELLER}
          />
          <SubBlocoClassificacao
            tipo={TipoCompraProduto.DROP}
            label="Drop"
            cor="var(--series-2)"
            grupoNome={grupo.grupo}
            meses={grupo.drop.meses}
            produtos={grupo.drop.produtos}
            mesesHeader={mesesHeader}
            canEdit={canEdit}
            tamanhoPorProduto={tamanhoPorProduto}
            onSelect={onSelect}
            produtoSelecionado={produtoSelecionado}
            abrirAutomaticamente={!!onSelect && tipoRepresentativo === TipoCompraProduto.DROP}
          />
        </>
      )}
    </>
  );
}

export function MatrizCompras({
  grupos,
  canEdit,
  tamanhoPorProduto,
  busca,
  onSelect,
  produtoSelecionado,
}: {
  grupos: GrupoMatrizUnificado[];
  canEdit: boolean;
  tamanhoPorProduto: Map<string, TamanhoBreakdownRow[]>;
  busca: string;
  // Opcional: só a Visão Analítica (redesign 2026-11-29) passa isso, pra abrir o painel de
  // detalhe do produto selecionado ao lado da tabela. Planejamento Mensal não passa — continua
  // sem painel lateral, clique só expande/colapsa como sempre foi.
  onSelect?: (sel: { grupo: string; tipo: TipoCompraProduto; produto: ProdutoMatriz }) => void;
  produtoSelecionado?: string | null;
}) {
  const mesesHeader = grupos[0]?.totalMeses.map((m) => m.mes) ?? [];
  const buscaLower = busca.trim().toLowerCase();
  const scrollRef = useRef<HTMLDivElement>(null);

  // Scroll horizontal inicial: começa ~2 meses antes do início da projeção, em vez de sempre
  // abrir lá no Set/25 (mês mais antigo) — foco imediato no "presente" sem perder o histórico
  // recente de 1 scroll pra trás.
  useEffect(() => {
    const idxProjecao = grupos[0]?.totalMeses.findIndex((m) => m.tipo === "projetado") ?? -1;
    if (idxProjecao <= 0 || !scrollRef.current) return;
    const COL_WIDTH = 76;
    const BUFFER_MESES = 2;
    scrollRef.current.scrollLeft = Math.max(0, (idxProjecao - BUFFER_MESES) * COL_WIDTH);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const matchProduto = (p: ProdutoMatriz) => p.produto.toLowerCase().includes(buscaLower) || p.cods.some((c) => c.toLowerCase().includes(buscaLower));

  const gruposFiltrados = buscaLower
    ? grupos
        .map((g) => ({
          ...g,
          bestSeller: { ...g.bestSeller, produtos: g.bestSeller.produtos.filter(matchProduto) },
          drop: { ...g.drop, produtos: g.drop.produtos.filter(matchProduto) },
        }))
        .filter((g) => g.bestSeller.produtos.length > 0 || g.drop.produtos.length > 0)
    : grupos;

  return (
    <div className="mb-6">
      <div ref={scrollRef} className="max-h-[75vh] overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface-1)] shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th className="sticky top-0 left-0 z-20 min-w-[220px] border-b border-[var(--gridline)] bg-[var(--surface-1)] px-3 py-2 text-left text-xs font-medium text-[var(--text-muted)]">
                Família / Produto
              </th>
              {mesesHeader.map((mes, i) => {
                const tipoMes = gruposFiltrados[0]?.totalMeses.find((m) => m.mes === mes)?.tipo;
                const tipoMesAnterior = i > 0 ? gruposFiltrados[0]?.totalMeses.find((m) => m.mes === mesesHeader[i - 1])?.tipo : undefined;
                // "Início da projeção" (pedido do redesign): borda mais forte na 1ª coluna
                // projetada, pra marcar visualmente onde o realizado vira projeção.
                const inicioProjecao = tipoMes === "projetado" && tipoMesAnterior === "realizado";
                return (
                  <th
                    key={mes}
                    className="sticky top-0 z-10 min-w-[76px] border-b border-[var(--gridline)] px-2 py-2 text-right text-xs font-medium whitespace-nowrap text-[var(--text-muted)]"
                    style={{
                      backgroundColor: tipoMes === "projetado" ? "color-mix(in srgb, var(--series-1) 8%, var(--surface-1))" : "var(--surface-1)",
                      borderLeft: inicioProjecao ? "2px solid var(--series-1)" : undefined,
                    }}
                    title={inicioProjecao ? "Início da projeção" : undefined}
                  >
                    {formatMes(mes)}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {gruposFiltrados.map((grupo) => (
              <GrupoBloco
                key={grupo.grupo}
                grupo={grupo}
                mesesHeader={mesesHeader}
                canEdit={canEdit}
                tamanhoPorProduto={tamanhoPorProduto}
                onSelect={onSelect}
                produtoSelecionado={produtoSelecionado}
              />
            ))}
            {gruposFiltrados.length === 0 && (
              <tr>
                <td colSpan={mesesHeader.length + 1} className="px-4 py-6 text-center text-[var(--text-muted)]">
                  Nenhum produto no filtro atual.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

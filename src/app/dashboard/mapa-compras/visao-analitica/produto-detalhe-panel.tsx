"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { BarChart, Bar, Cell, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { TipoCompraProduto } from "@prisma/client";
import { MiniStatTile } from "../../stat-tile";
import type { ProdutoMatriz } from "../matriz-helpers";
import type { TamanhoBreakdownRow } from "@/lib/metrics";

const MES_NOMES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
function formatMes(mes: string) {
  const [y, m] = mes.split("-");
  return `${MES_NOMES[parseInt(m) - 1]}/${y.slice(2)}`;
}

// Compra sugerida POR TAMANHO (pedido do Rodrigo, 2026-12-10, imagem de referência do redesign
// original) — o sistema só calcula uma quantidade sugerida AGREGADA por produto (getRecomendacoes
// Best Seller/Drop em compras-inteligencia.ts), nunca desagregada por tamanho. Em vez de inventar
// um cálculo novo de recomendação por tamanho (mudaria a lógica de negócio da Inteligência de
// Compras), isso aqui é só uma DISTRIBUIÇÃO do número real já calculado, proporcional à
// participação real de cada tamanho na venda do período (método do maior resto — garante que a
// soma bate exatamente com a quantidade sugerida real, nunca "perde" ou "inventa" unidade).
// Deliberadamente devolve null quando não há venda real no período pra pesar a distribuição —
// melhor não mostrar nada a chutar uma divisão igual sem nenhum sinal de demanda por trás.
function alocarCompraSugeridaPorTamanho(tamanhos: TamanhoBreakdownRow[], quantidadeSugeridaTotal: number): Map<string, number> | null {
  const totalVendido = tamanhos.reduce((s, t) => s + t.vendido, 0);
  if (totalVendido <= 0 || quantidadeSugeridaTotal <= 0) return null;
  const base = tamanhos.map((t) => {
    const bruto = (t.vendido / totalVendido) * quantidadeSugeridaTotal;
    return { tamanho: t.tamanho, piso: Math.floor(bruto), resto: bruto - Math.floor(bruto) };
  });
  const somaPiso = base.reduce((s, b) => s + b.piso, 0);
  const falta = quantidadeSugeridaTotal - somaPiso;
  const porMaiorResto = [...base].sort((a, b) => b.resto - a.resto);
  const resultado = new Map(base.map((b) => [b.tamanho, b.piso]));
  for (let i = 0; i < falta && i < porMaiorResto.length; i++) {
    const t = porMaiorResto[i].tamanho;
    resultado.set(t, (resultado.get(t) ?? 0) + 1);
  }
  return resultado;
}

export type ProdutoSelecionado = {
  grupo: string;
  tipo: TipoCompraProduto;
  produto: ProdutoMatriz;
};

// Painel de detalhe do produto selecionado na Mapa de Estoque e Demanda (seção 5 do redesign
// pedido pelo Rodrigo, 2026-11-29) — só reaproveita dado JÁ CALCULADO (produto.meses vem de
// getMapaDeComprasDetalhado, produto.recomendacao vem de getRecomendacoesBestSeller/Drop via
// matriz-helpers.ts, tamanhoPorProduto vem de getTamanhoBreakdown). Nenhum cálculo novo aqui.
export function ProdutoDetalhePanel({
  selecionado,
  tamanhos,
  basePath,
}: {
  selecionado: ProdutoSelecionado | null;
  tamanhos: TamanhoBreakdownRow[];
  basePath: string;
}) {
  const searchParams = useSearchParams();

  // Tamanho em destaque dentro da grade (pedido do Rodrigo, 2026-12-16): além do gráfico com
  // todos os tamanhos juntos, um seletor de 1 clique isola a combinação produto+tamanho exata.
  // Deliberadamente NÃO sincronizado na URL (diferente de grupo/produto): é um estado de foco
  // transitório sobre uma seleção que já está na URL, não uma "página" que faça sentido
  // compartilhar/favoritar sozinha — manter fora da URL evita mais um parâmetro pra orquestrar
  // junto do histórico pushState (ver comentário em mapa-estoque-demanda.tsx) sem ganho real de
  // navegação. Reseta sempre que o produto selecionado muda, pra nunca carregar tamanho de um
  // produto anterior "herdado" silenciosamente pro produto novo.
  // Reset ajustado DURANTE o render (padrão oficial do React pra "resetar estado quando uma prop
  // muda", sem useEffect) — evita o round-trip extra de um efeito disparando outro setState depois
  // do commit (cascading render), que o eslint-plugin-react-hooks já reclama no projeto.
  const [tamanhoSelecionado, setTamanhoSelecionado] = useState<string | null>(null);
  const chaveProdutoAtual = selecionado ? `${selecionado.grupo}::${selecionado.produto.produto}` : null;
  const [chaveProdutoAnterior, setChaveProdutoAnterior] = useState(chaveProdutoAtual);
  if (chaveProdutoAtual !== chaveProdutoAnterior) {
    setChaveProdutoAnterior(chaveProdutoAtual);
    setTamanhoSelecionado(null);
  }

  if (!selecionado) {
    return (
      <div className="flex h-full min-h-[200px] items-center justify-center rounded-lg border border-dashed border-[var(--border)] p-6 text-center text-xs text-[var(--text-muted)]">
        Selecione um produto na tabela ao lado para ver o detalhe (estoque, demanda, grade por tamanho e compra sugerida).
      </div>
    );
  }

  const { grupo, tipo, produto } = selecionado;
  const r = produto.recomendacao;

  // "Estoque Atual" = último mês REALIZADO (não projetado) — mesma convenção da tabela mensal.
  const mesesRealizados = produto.meses.filter((m) => m.tipo === "realizado");
  const mesAtual = mesesRealizados[mesesRealizados.length - 1] ?? produto.meses[0];
  // Estoque ideal do MESMO mês de referência, pra comparar maçã com maçã (a tabela mensal já
  // mostra o ideal mês a mês — aqui só destacamos o do mês de referência do "Estoque Atual").
  const estoqueIdealRef = mesAtual?.estoqueIdeal ?? null;

  const ultimoMes = produto.meses[produto.meses.length - 1];
  const verDetalhesHref = (() => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("detalheGrupo", grupo);
    if (ultimoMes) params.set("detalheMes", ultimoMes.mes);
    return `${basePath}?${params.toString()}`;
  })();

  const compraSugeridaPorTamanho = r ? alocarCompraSugeridaPorTamanho(tamanhos, r.quantidadeSugerida) : null;
  const dadoGrade = tamanhos.map((t) => ({
    tamanho: t.tamanho,
    "Estoque atual": t.estoque,
    "Vendido no período": t.vendido,
    ...(compraSugeridaPorTamanho ? { "Compra sugerida (estimada)": compraSugeridaPorTamanho.get(t.tamanho) ?? 0 } : {}),
  }));
  // Linha da grade correspondente ao tamanho em destaque (se houver) — mesmos dados de
  // `tamanhos`/`compraSugeridaPorTamanho` já usados no gráfico abaixo, nenhuma query nova.
  const linhaTamanhoSelecionado = tamanhoSelecionado ? (tamanhos.find((t) => t.tamanho === tamanhoSelecionado) ?? null) : null;
  const compraSugeridaTamanhoSelecionado =
    linhaTamanhoSelecionado && compraSugeridaPorTamanho ? (compraSugeridaPorTamanho.get(linhaTamanhoSelecionado.tamanho) ?? 0) : null;
  const dadoDemanda = produto.meses.map((m) => ({
    mes: formatMes(m.mes),
    "Vendas (líquido)": m.tipo === "realizado" ? m.vendas : null,
    Projeção: m.tipo === "projetado" ? m.vendas : null,
  }));

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">{produto.produto}</h3>
          <span
            className="whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold"
            style={{
              backgroundColor: `color-mix(in srgb, ${tipo === TipoCompraProduto.BEST_SELLER ? "var(--series-1)" : "var(--series-2)"} 15%, transparent)`,
              color: tipo === TipoCompraProduto.BEST_SELLER ? "var(--series-1)" : "var(--series-2)",
            }}
          >
            {tipo === TipoCompraProduto.BEST_SELLER ? "Best Seller" : "Drop"}
          </span>
          {produto.divergente && (
            <span className="whitespace-nowrap rounded-full bg-[color-mix(in_srgb,var(--status-warning)_15%,transparent)] px-2 py-0.5 text-[10px] font-semibold text-[var(--status-warning)]">
              classificação divergente por tamanho
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
          Família: {grupo} {produto.cods.length > 0 && <>· {produto.cods.length} SKU(s)</>}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <MiniStatTile label="Estoque Atual" value={mesAtual ? mesAtual.estoqueFinal.toLocaleString("pt-BR") : "—"} />
        <MiniStatTile label="Estoque Ideal (mês ref.)" value={estoqueIdealRef != null ? estoqueIdealRef.toLocaleString("pt-BR") : "—"} />
        <MiniStatTile
          label="Cobertura atual"
          value={r?.coberturaAtualDias != null ? `${r.coberturaAtualDias.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dias` : "—"}
        />
        <MiniStatTile
          label="Compra Sugerida"
          value={r ? `${r.quantidadeSugerida.toLocaleString("pt-BR")} un.` : "—"}
          tone={r && r.quantidadeSugerida > 0 ? "warning" : "default"}
        />
      </div>

      <div>
        <h4 className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">Estoque e vendas por tamanho (grade real do produto)</h4>
        {dadoGrade.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">Sem detalhe por tamanho disponível para este produto.</p>
        ) : (
          <>
            {/* Seletor de tamanho (chips, 1 clique) — clicar de novo no mesmo chip desseleciona e
                volta pra visão geral. Mesmo padrão visual de "selecionado" já usado nos cards de
                produto em seletor-produto-compacto.tsx (borda + fundo tingido em var(--series-1)). */}
            <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="Selecionar tamanho">
              {tamanhos.map((t) => {
                const ativo = t.tamanho === tamanhoSelecionado;
                return (
                  <button
                    key={t.tamanho}
                    type="button"
                    aria-pressed={ativo}
                    onClick={() => setTamanhoSelecionado(ativo ? null : t.tamanho)}
                    className="rounded-md border px-2 py-1 text-xs font-medium transition-colors"
                    style={{
                      borderColor: ativo ? "var(--series-1)" : "var(--gridline)",
                      backgroundColor: ativo ? "color-mix(in srgb, var(--series-1) 12%, transparent)" : "var(--page-plane)",
                      color: ativo ? "var(--series-1)" : "var(--text-secondary)",
                    }}
                  >
                    {t.tamanho}
                  </button>
                );
              })}
            </div>

            {linhaTamanhoSelecionado && (
              <div
                className="mb-2 rounded-md border p-2.5"
                style={{ borderColor: "color-mix(in srgb, var(--series-1) 30%, var(--border))", backgroundColor: "color-mix(in srgb, var(--series-1) 6%, transparent)" }}
              >
                <p className="mb-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  Tamanho <span className="font-semibold text-[var(--series-1)]">{linhaTamanhoSelecionado.tamanho}</span> — só esta combinação produto+tamanho
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <MiniStatTile label="Estoque atual" value={linhaTamanhoSelecionado.estoque.toLocaleString("pt-BR")} />
                  <MiniStatTile label="Vendido no período" value={linhaTamanhoSelecionado.vendido.toLocaleString("pt-BR")} />
                  <MiniStatTile
                    label="Compra sugerida (estimada)"
                    value={compraSugeridaTamanhoSelecionado != null ? compraSugeridaTamanhoSelecionado.toLocaleString("pt-BR") : "—"}
                    tone={compraSugeridaTamanhoSelecionado != null && compraSugeridaTamanhoSelecionado > 0 ? "warning" : "default"}
                  />
                </div>
              </div>
            )}

            <ResponsiveContainer width="100%" height={Math.max(120, dadoGrade.length * 28)}>
              <BarChart data={dadoGrade} layout="vertical" margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--gridline)" horizontal={false} />
                <XAxis type="number" tick={{ fill: "var(--text-muted)", fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="tamanho" tick={{ fill: "var(--text-muted)", fontSize: 10 }} axisLine={false} tickLine={false} width={32} />
                <Tooltip contentStyle={{ background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }} />
                <Bar dataKey="Estoque atual" fill="var(--series-1)" radius={[0, 2, 2, 0]} maxBarSize={14}>
                  {dadoGrade.map((d) => (
                    <Cell key={d.tamanho} fillOpacity={!tamanhoSelecionado || d.tamanho === tamanhoSelecionado ? 1 : 0.25} />
                  ))}
                </Bar>
                <Bar dataKey="Vendido no período" fill="var(--text-muted)" radius={[0, 2, 2, 0]} maxBarSize={14}>
                  {dadoGrade.map((d) => (
                    <Cell key={d.tamanho} fillOpacity={!tamanhoSelecionado || d.tamanho === tamanhoSelecionado ? 1 : 0.25} />
                  ))}
                </Bar>
                {compraSugeridaPorTamanho && (
                  <Bar dataKey="Compra sugerida (estimada)" fill="var(--status-warning)" radius={[0, 2, 2, 0]} maxBarSize={14}>
                    {dadoGrade.map((d) => (
                      <Cell key={d.tamanho} fillOpacity={!tamanhoSelecionado || d.tamanho === tamanhoSelecionado ? 1 : 0.25} />
                    ))}
                  </Bar>
                )}
              </BarChart>
            </ResponsiveContainer>
          </>
        )}
        {r && r.quantidadeSugerida > 0 && !compraSugeridaPorTamanho && (
          <p className="mt-1 text-[10px] text-[var(--text-muted)]">
            Sem venda no período pra estimar a distribuição da compra sugerida por tamanho.
          </p>
        )}
        {compraSugeridaPorTamanho && (
          <p className="mt-1 text-[10px] text-[var(--text-muted)]">
            "Compra sugerida (estimada)" distribui a quantidade sugerida do produto (agregada) proporcionalmente à venda real de cada tamanho no período — não é um cálculo de recomendação independente por tamanho.
          </p>
        )}
      </div>

      <div>
        <h4 className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">Evolução da demanda (vendas líquidas por mês)</h4>
        <ResponsiveContainer width="100%" height={160}>
          <LineChart data={dadoDemanda} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--gridline)" vertical={false} />
            <XAxis dataKey="mes" tick={{ fill: "var(--text-muted)", fontSize: 10 }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fill: "var(--text-muted)", fontSize: 10 }} axisLine={false} tickLine={false} width={32} />
            <Tooltip contentStyle={{ background: "var(--surface-1)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }} />
            <Line type="monotone" dataKey="Vendas (líquido)" stroke="var(--text-primary)" strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
            <Line type="monotone" dataKey="Projeção" stroke="var(--series-1)" strokeDasharray="4 3" strokeWidth={2} dot={{ r: 2 }} connectNulls={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>

      {r && (r.avisos.length > 0 || r.premissas.length > 0) && (
        <div className="rounded-md border border-[color-mix(in_srgb,var(--status-warning)_30%,var(--border))] bg-[color-mix(in_srgb,var(--status-warning)_8%,transparent)] p-3">
          <h4 className="mb-1 text-xs font-semibold text-[var(--status-warning)]">Pontos de Atenção</h4>
          {r.avisos.length > 0 ? (
            <ul className="space-y-1 text-xs text-[var(--text-secondary)]">
              {r.avisos.map((a, i) => (
                <li key={i} className="flex gap-1.5">
                  <span className="text-[var(--status-warning)]">•</span>
                  {a}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">Nenhum aviso — recomendação sem ressalvas conhecidas.</p>
          )}
          {r.premissas.length > 0 && (
            <details className="mt-1.5">
              <summary className="cursor-pointer text-[10px] text-[var(--text-muted)] underline">premissas usadas no cálculo</summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[10px] text-[var(--text-muted)]">
                {r.premissas.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      <a
        href={verDetalhesHref}
        className="rounded-md border border-[var(--border)] bg-[var(--page-plane)] px-3 py-1.5 text-center text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-1)]"
      >
        Ver Detalhes Completos do Grupo
      </a>
    </div>
  );
}

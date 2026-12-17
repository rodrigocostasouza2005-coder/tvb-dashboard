import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getEstoqueMinimoManual } from "@/lib/metrics";
import { getGrupoRestriction, getStoreRestriction } from "@/lib/permissions";
import { requireTabAccess } from "@/lib/tabs";
import { StatTile } from "../stat-tile";
import { formatNumero } from "../estoque-minimo-manual/format";
import { FiltrosAlertas } from "./filtros-alertas";

// Aba nova (pedido do Rodrigo, 2026-11-24): "aba pra alerta de quanto estiver chegando perto" do
// Estoque Mínimo Manual (mínimo da EMPRESA TODA, não confundir com a aba "Estoque Mínimo" por
// loja — ver tabs.ts). Zero cálculo novo: mesma getEstoqueMinimoManual já usada em
// estoque-minimo-manual/page.tsx, só filtrada pra CRÍTICO/ATENÇÃO. Propósito diferente da tela de
// edição: esta é pra checagem rápida ("o que precisa de atenção hoje"), nunca pra ajustar número
// — por isso é SÓ LEITURA, com link pra ir editar quando precisar.
//
// Restrita a Best Seller (pedido do Rodrigo, 2026-12-17) — mesmo padrão já usado em
// estoque-minimo-manual/page.tsx (colecaoIn: ["BESTSELLER"], forçado aqui no servidor, nunca lido
// de searchParams): EstoqueMinimoManual é UMA tabela só, escrita por 2 Server Actions diferentes
// (atualizarEstoqueMinimoManualAction, usada em Planejamento/Reposição, e
// atualizarEstoqueMinimoManualBestSellerAction, usada na aba Estoque Mínimo Manual — ver
// classificacao-actions.ts) — não existe campo "fonte" na tabela pra distinguir uma da outra, e
// não precisa existir: o filtro é feito aqui na LEITURA, por cima de qualquer linha, cobrindo as
// duas fontes igual. getEstoqueMinimoManual(ComparacaoFiltro) continua genérica de propósito
// (Planejamento de Estoque e a própria aba Estoque Mínimo Manual continuam chamando o mesmo motor
// com seus próprios filtros) — não é tocada.
export default async function EstoqueMinimoAlertasPage() {
  const user = await getSessionUser();
  if (!user) return null;
  requireTabAccess(user, user.role, "estoque-minimo-alertas");
  if (user.role === "VENDEDOR") redirect("/dashboard");

  const grupoRestricao = await getGrupoRestriction(user.role);
  const allowedStores = getStoreRestriction(user);

  const itens = await getEstoqueMinimoManual({
    grupoIn: grupoRestricao,
    colecaoIn: ["BESTSELLER"],
    storeIdsPermitidas: allowedStores,
  });

  const criticos = itens.filter((i) => i.nivelAlerta === "CRITICO");
  const atencoes = itens.filter((i) => i.nivelAlerta === "ATENCAO");
  const emAlerta = [...criticos, ...atencoes];

  // Resumo executivo (redesign 2026-12-16, pedido do Rodrigo) — 4 números objetivos, todos
  // derivados direto do que getEstoqueMinimoManual já calculou, sem query nova e sem estimativa:
  // - skusAbaixoMinimo: nível de SKU (cod), literalmente "já cruzou o mínimo" = CRITICO.
  // - unidadesFaltantesTotal: soma de Math.max(0, -diferenca) — ATENCAO sempre contribui 0 aqui
  //   (ainda não cruzou), então somar sobre emAlerta ou só sobre criticos dá o mesmo total.
  // - produtosCriticos / produtosPrioritarios: nível de PRODUTO (nome), não de SKU — números
  //   diferentes de propósito dos dois acima (senão viraria o mesmo dado 2x na tela).
  // Critério de "prioritário" documentado aqui porque não existe em nenhum lugar do sistema ainda:
  // produto crítico com AO MENOS 1 SKU com estoque consolidado ZERADO (não só abaixo do mínimo) —
  // escolhido por ser objetivo e medido (zero é zero, não um corte arbitrário tipo "top 5" ou "<X
  // unidades" inventado sem lastro).
  const skusAbaixoMinimo = criticos.length;
  const unidadesFaltantesTotal = emAlerta.reduce((soma, i) => soma + Math.max(0, -(i.diferenca ?? 0)), 0);
  const produtosCriticos = new Set(criticos.map((i) => i.produto)).size;
  const produtosPrioritarios = new Set(criticos.filter((i) => i.estoqueConsolidado === 0).map((i) => i.produto)).size;

  return (
    <div>
      <h1 className="mb-1 text-lg font-semibold">Estoque Mínimo</h1>
      <p className="mb-4 max-w-4xl text-sm text-[var(--text-secondary)]">
        Alertas de estoque mínimo — só leitura. Mostra todo SKU <strong>Best Seller</strong> da{" "}
        <strong>empresa toda</strong> (mínimo consolidado, somando todas as lojas + CD/Site) que já cruzou o mínimo
        (Crítico) ou está perto dele (Atenção). Pra editar o mínimo, use a aba{" "}
        <strong>Estoque Mínimo Manual</strong> — o link de cada card abaixo já leva pra lá com a busca preenchida.
      </p>

      <section className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile
          label="SKUs abaixo do mínimo"
          value={skusAbaixoMinimo.toLocaleString("pt-BR")}
          status={skusAbaixoMinimo > 0 ? "critical" : "good"}
        />
        <StatTile label="Unidades faltantes" value={formatNumero(unidadesFaltantesTotal)} status={unidadesFaltantesTotal > 0 ? "warning" : "good"} />
        <StatTile
          label="Produtos em situação crítica"
          value={produtosCriticos.toLocaleString("pt-BR")}
          status={produtosCriticos > 0 ? "critical" : "good"}
        />
        <StatTile
          label="Reposição prioritária"
          subValue="produtos com SKU zerado"
          value={produtosPrioritarios.toLocaleString("pt-BR")}
          status={produtosPrioritarios > 0 ? "critical" : "good"}
        />
      </section>

      {emAlerta.length === 0 ? (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-6 text-center text-sm text-[var(--text-muted)]">
          Nenhum SKU em Crítico ou Atenção no momento.
        </div>
      ) : (
        <FiltrosAlertas itens={emAlerta} />
      )}
    </div>
  );
}

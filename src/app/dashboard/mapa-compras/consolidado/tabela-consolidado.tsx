import type { ConsolidadoMapaCompras, LinhaConsolidado } from "@/lib/metrics";
import { formatMoeda, formatNumero } from "../inteligencia/format";

// Visual estilo "planilha Excel" (pedido explícito do Rodrigo, 2026-12-14) — sem cards, sem
// gráficos, sem KPI em bloco colorido: só grade de células, 1ª coluna e cabeçalho de mês fixos
// durante o scroll, números alinhados à direita em formato pt-BR, rótulo alinhado à esquerda.

const MESES_NOMES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
function formatMesHeader(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  return `${MESES_NOMES[m - 1]}/${String(y).slice(2)}`;
}

function formatRazao(v: number | null): string {
  if (v == null) return "-";
  return v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

type Linha = {
  label: string;
  destaque?: boolean;
  valor: (l: LinhaConsolidado, cobertura: number) => string;
};

// Ordem e nomenclatura EXATAS da seção CONSOLIDADO (bloco por grupo) da planilha real do Rodrigo
// ("Mapa de Compras_2026 - Novo(1).xlsx", aba Base) — confirmado célula a célula na auditoria de
// 2026-12-14. Linhas sempre "-" (Pedidos Emitidos, Trans. Saldo -, Faturamento/Ticket/Qtd B2B
// Planejado, Ticket Médio Custo, Custo do pedido, CMV, Mark-up) nunca tiveram valor em NENHUM dos
// 25 grupos da planilha real — decisão do Rodrigo (2026-12-14): continuam "-" aqui também, não
// inventar cálculo novo pra conceito que ele nunca usou de fato.
const LINHAS: Linha[] = [
  { label: "Cobertura (meses)", valor: (_l, cobertura) => formatNumero(cobertura, 1) },
  { label: "Estoque Inicial", valor: (l) => formatNumero(l.estoqueInicial) },
  { label: "Recebimento Mês", valor: (l) => formatNumero(l.recebimento) },
  { label: "Compras Previstas", valor: (l) => formatNumero(l.comprasPrevistas) },
  { label: "Pedidos Emitidos", valor: () => "-" },
  { label: "Falta comprar", destaque: true, valor: (l) => formatNumero(l.faltaComprar) },
  { label: "Trans. Saldo +", valor: (l) => formatNumero(l.transSaldoPositivo) },
  { label: "Trans. Saldo -", valor: () => "-" },
  { label: "Vendas Planejadas", valor: (l) => formatNumero(l.vendasPlanejadas) },
  { label: "Vendas Realizadas", valor: (l) => formatNumero(l.vendasRealizadas) },
  { label: "Bonificações", valor: (l) => formatNumero(l.bonificacoes) },
  { label: "Estoque Final", destaque: true, valor: (l) => formatNumero(l.estoqueFinal) },
  { label: "Estoque Ideal", destaque: true, valor: (l) => formatNumero(l.estoqueIdeal) },
  { label: "Est/Venda", valor: (l) => formatRazao(l.estVenda) },
  { label: "Faturamento B2C - Planejado", valor: (l) => formatMoeda(l.faturamentoB2CPlanejado) },
  { label: "Ticket Médio B2C - Planejado", valor: (l) => formatMoeda(l.ticketMedioB2CPlanejado) },
  { label: "Qtd Peças B2C - Planejado", valor: (l) => formatNumero(l.qtdPecasB2CPlanejado) },
  { label: "Faturamento B2C - Realizado", valor: (l) => formatMoeda(l.faturamentoB2CRealizado) },
  { label: "Ticket Médio B2C - Realizado", valor: (l) => formatMoeda(l.ticketMedioB2CRealizado) },
  { label: "Qtd Peças B2C - Realizado", valor: (l) => formatNumero(l.qtdPecasB2CRealizado) },
  { label: "Faturamento B2B - Planejado", valor: () => "-" },
  { label: "Ticket Médio B2B - Planejado", valor: () => "-" },
  { label: "Qtd Peças B2B - Planejado", valor: () => "-" },
  { label: "Faturamento B2B - Realizado", valor: (l) => formatMoeda(l.faturamentoB2BRealizado) },
  { label: "Ticket Médio B2B - Realizado", valor: (l) => formatMoeda(l.ticketMedioB2BRealizado) },
  { label: "Qtd Peças B2B - Realizado", valor: (l) => formatNumero(l.qtdPecasB2BRealizado) },
  { label: "Ticket Médio - Custo (R$)", valor: () => "-" },
  { label: "Custo do pedido - (R$)", valor: () => "-" },
  { label: "CMV", valor: () => "-" },
  { label: "Mark-up", valor: () => "-" },
];

export function TabelaConsolidado({ dados }: { dados: ConsolidadoMapaCompras }) {
  const { linhas, cobertura } = dados;

  if (linhas.length === 0) {
    return <p className="p-4 text-sm text-[var(--text-muted)]">Sem dado para este grupo.</p>;
  }

  return (
    // scrollSnapType "x mandatory" (não "both"): causa raiz real do artefato de duplicação visual
    // (investigação de 2026-12-14) — o scroll horizontal, quando solto pelo usuário numa posição
    // que NÃO é um limite exato de coluna, deixa a coluna fixa renderizada com um resíduo de 1px
    // da coluna adjacente (sub-pixel, reproduzido em Chromium E Firefox, confirmado independente
    // de dado/DOM/CSS de layout — ver geometria/texto sempre corretos nos testes). Confirmado
    // experimentalmente: scrollLeft em qualquer múltiplo exato da grade de colunas (ex: 184, 276,
    // 920) sempre renderiza limpo; qualquer posição fora da grade (ex: 900, 1000) sempre mostra o
    // artefato. scroll-snap IMPEDE o scroll de parar fora da grade — nunca deixa a condição
    // acontecer, em vez de tentar corrigir o sintoma (will-change/transform/contain testados e
    // NENHUM resolveu sozinho). scroll-snap-align "start" no cabeçalho E nas células de dado
    // (abaixo) define os pontos válidos = exatamente os limites de cada coluna.
    <div className="overflow-auto rounded-lg border border-[var(--border)]" style={{ maxHeight: "70vh", scrollSnapType: "x mandatory" }}>
      {/* border-separate (não border-collapse) — border-collapse + position:sticky é uma fonte
          conhecida de problema de renderização nessa combinação; border-spacing:0 mantém a grade
          visualmente idêntica a collapse. */}
      <table className="border-separate text-[11px]" style={{ tableLayout: "fixed", borderSpacing: 0 }}>
        <thead>
          <tr>
            <th
              className="sticky left-0 top-0 z-20 border-b border-r border-[var(--border)] bg-[var(--surface-1)] px-3 py-2 text-left font-semibold text-[var(--text-primary)]"
              style={{ width: 220, minWidth: 220, scrollSnapAlign: "start" }}
            >
              Indicador
            </th>
            {linhas.map((l) => (
              <th
                key={l.mes}
                className="sticky top-0 z-10 border-b border-r border-[var(--border)] px-2 py-1 text-right font-medium"
                style={{
                  width: 92,
                  minWidth: 92,
                  scrollSnapAlign: "start",
                  background: l.tipo === "projetado" ? "var(--page-plane)" : "var(--surface-1)",
                  color: l.tipo === "projetado" ? "var(--series-1)" : "var(--text-muted)",
                }}
                title={l.tipo === "projetado" ? "Projeção" : "Realizado"}
              >
                {formatMesHeader(l.mes)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {LINHAS.map((linhaDef, i) => {
            // Fundo SEMPRE opaco e explícito (nunca "transparent"/"inherit") — achado real na
            // validação com Playwright (2026-12-14): sem isso, a coluna fixa (sticky) deixava o
            // texto das colunas de mês rolando por baixo vazar visualmente, sobrepondo o rótulo do
            // indicador durante o scroll horizontal.
            const corFundo = linhaDef.destaque ? "var(--surface-1)" : i % 2 === 1 ? "var(--page-plane)" : "var(--surface-1)";
            return (
              <tr key={linhaDef.label} style={{ background: corFundo }}>
                <td
                  className="sticky left-0 z-10 border-b border-r border-[var(--border)] px-3 py-1 text-left"
                  style={{ width: 220, minWidth: 220, scrollSnapAlign: "start", background: corFundo, fontWeight: linhaDef.destaque ? 600 : 400, color: "var(--text-secondary)" }}
                >
                  {linhaDef.label}
                </td>
                {linhas.map((l) => (
                  <td
                    key={l.mes}
                    className="border-b border-r border-[var(--border)] px-2 py-1 text-right tabular-nums"
                    style={{ scrollSnapAlign: "start", fontWeight: linhaDef.destaque ? 600 : 400, color: "var(--text-primary)" }}
                  >
                    {linhaDef.valor(l, cobertura)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

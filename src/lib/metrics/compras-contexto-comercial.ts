import { getDesempenhoComercialMes } from "./desempenho-comercial";

// Parte 5 do módulo Metas Comerciais (pedido do Rodrigo, 2026-12-11) — ponte pro Mapa de Compras.
// Zero cálculo novo: só reformata o que getDesempenhoComercialMes já calcula (meta x realizado x
// ritmo x projeção), pro mês ATUAL — nunca duplica a lógica de faturamento/meta/ritmo. Resultado é
// renderizado como bloco separado "apoio à decisão", nunca entra na matriz de recomendação de
// compra (MatrizCompras/ConfirmarDecisaoForm nem leem este módulo).
export type ContextoComercialMes = {
  ano: number;
  mes: number;
  mesVigente: boolean;
  metaTotal: number | null; // null = nenhum canal com meta cadastrada neste mês
  realizadoTotal: number;
  percentualAtingimentoGeral: number | null;
  faltaTotal: number | null;
  diasRestantes: number | null; // null fora do mês vigente (ritmo não faz sentido)
  ritmoNecessario: number | null;
  projecaoFechamento: number | null;
};

export async function getContextoComercialMes(ano: number, mes: number): Promise<ContextoComercialMes> {
  const d = await getDesempenhoComercialMes(ano, mes);
  return {
    ano,
    mes,
    mesVigente: d.ritmo.mesVigente,
    metaTotal: d.metaTotal,
    realizadoTotal: d.realizadoTotal,
    percentualAtingimentoGeral: d.percentualAtingimentoTotal,
    faltaTotal: d.faltaTotal,
    diasRestantes: d.ritmo.mesVigente ? d.ritmo.diasRestantesParaRitmo : null,
    ritmoNecessario: d.ritmo.ritmoNecessario,
    projecaoFechamento: d.ritmo.projecaoFechamento,
  };
}

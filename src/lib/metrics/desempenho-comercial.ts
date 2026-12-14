import { brasiliaDayStart, brasiliaDayEnd, todayBrasiliaStr } from "@/lib/filters";
import { getMetasComerciais } from "./metas-comerciais";
import { getVendasPorCanal, getCanaisComerciais, ORDEM_CANAL } from "./canais";
import { getSalesByDay } from "./vendas";
import type { DashboardFilters } from "./core";

// Dashboard de Desempenho Comercial (pedido do Rodrigo, 2026-12-11, Parte 4 do módulo Metas
// Comerciais) — meta x realizado x ritmo x projeção, sempre reaproveitando `getVendasPorCanal`
// (já desconta devolução, não inclui Gift) e `getMetasComerciais`/`getCanaisComerciais` — NUNCA
// um 3º cálculo divergente de faturamento ou de meta.

export type DesempenhoComercialCanal = {
  storeId: string;
  code: string;
  nome: string;
  metaMes: number | null; // null = canal sem meta cadastrada neste mês, NUNCA 0 fake
  realizado: number;
  percentualAtingimento: number | null; // null quando metaMes é null (nunca divide por 0/assume meta)
  falta: number | null; // max(0, metaMes - realizado); null quando metaMes é null
};

export type RitmoEProjecao = {
  diaAtual: number;
  totalDiasNoMes: number;
  // Dias restantes PARA AGIR, incluindo hoje (pedido original: "quanto preciso vender por dia,
  // a partir de agora, pra bater a meta") — usado só pra ritmoNecessario.
  diasRestantesParaRitmo: number;
  // Dias futuros SEM contar hoje de novo (hoje já está dentro de `diasTranscorridos`/`realizado`)
  // — usado só pra projeção, pra não contar o dia de hoje duas vezes.
  diasRestantesParaProjecao: number;
  diasTranscorridos: number;
  ritmoNecessario: number | null; // falta / diasRestantesParaRitmo; null se metaMes null ou já passou do mês
  projecaoFechamento: number | null; // realizado + (realizado/diasTranscorridos) * diasRestantesParaProjecao
  mesVigente: boolean; // ritmo/projeção só fazem sentido no mês ATUAL — fora disso, ambos ficam null
};

export type DesempenhoComercialMes = {
  ano: number;
  mes: number;
  canais: DesempenhoComercialCanal[];
  metaTotal: number | null; // null só quando NENHUM canal tem meta cadastrada
  realizadoTotal: number;
  percentualAtingimentoTotal: number | null;
  faltaTotal: number | null;
  ritmo: RitmoEProjecao;
};

function ultimoDiaDoMes(ano: number, mes: number): number {
  // new Date(ano, mes, 0) com `mes` 1-indexed cai no último dia do mês `mes` — truque padrão de
  // JS Date (mês 0-indexed + dia 0 = "véspera do dia 1" do mês seguinte).
  return new Date(ano, mes, 0).getDate();
}

// Função PURA (sem Prisma/fetch) — calcula ritmo e projeção a partir de meta/realizado já
// resolvidos + a data de "agora". Separada pra ser testável sem banco (off-by-one de dia é o
// risco real aqui, não lógica de negócio).
export function calcularRitmoEProjecao(input: { ano: number; mes: number; metaTotal: number | null; realizadoTotal: number; hojeBrasiliaStr: string }): RitmoEProjecao {
  const [anoHoje, mesHoje, diaHojeStr] = input.hojeBrasiliaStr.split("-");
  const mesVigente = Number(anoHoje) === input.ano && Number(mesHoje) === input.mes;
  const totalDiasNoMes = ultimoDiaDoMes(input.ano, input.mes);
  const diaAtual = mesVigente ? Number(diaHojeStr) : totalDiasNoMes; // fora do mês vigente, não importa (ritmo/projeção ficam null)

  const diasRestantesParaRitmo = mesVigente ? totalDiasNoMes - diaAtual + 1 : 0;
  const diasRestantesParaProjecao = mesVigente ? totalDiasNoMes - diaAtual : 0;
  const diasTranscorridos = mesVigente ? diaAtual : totalDiasNoMes;

  const falta = input.metaTotal != null ? Math.max(0, input.metaTotal - input.realizadoTotal) : null;
  const ritmoNecessario = mesVigente && falta != null && diasRestantesParaRitmo > 0 ? falta / diasRestantesParaRitmo : null;
  const realizadoMedioDiario = diasTranscorridos > 0 ? input.realizadoTotal / diasTranscorridos : 0;
  const projecaoFechamento = mesVigente ? input.realizadoTotal + realizadoMedioDiario * diasRestantesParaProjecao : null;

  return {
    diaAtual,
    totalDiasNoMes,
    diasRestantesParaRitmo,
    diasRestantesParaProjecao,
    diasTranscorridos,
    ritmoNecessario,
    projecaoFechamento,
    mesVigente,
  };
}

export async function getDesempenhoComercialMes(ano: number, mes: number): Promise<DesempenhoComercialMes> {
  const inicio = brasiliaDayStart(`${ano}-${String(mes).padStart(2, "0")}-01`);
  const fim = brasiliaDayEnd(`${ano}-${String(mes).padStart(2, "0")}-${String(ultimoDiaDoMes(ano, mes)).padStart(2, "0")}`);
  const filtroMes: DashboardFilters = { from: inicio, to: fim };

  const [canaisReais, metas, vendasPorCanal] = await Promise.all([getCanaisComerciais(), getMetasComerciais(ano, mes), getVendasPorCanal(filtroMes)]);
  const metaPorStoreId = new Map(metas.map((m) => [m.storeId, m.valorMeta]));
  const realizadoPorStoreId = new Map(vendasPorCanal.map((v) => [v.storeId, v.revenue]));

  const canais: DesempenhoComercialCanal[] = canaisReais.map((c) => {
    const metaMes = metaPorStoreId.get(c.id) ?? null;
    const realizado = realizadoPorStoreId.get(c.id) ?? 0;
    const percentualAtingimento = metaMes != null && metaMes > 0 ? (realizado / metaMes) * 100 : null;
    const falta = metaMes != null ? Math.max(0, metaMes - realizado) : null;
    return { storeId: c.id, code: c.code, nome: c.name, metaMes, realizado, percentualAtingimento, falta };
  });

  const canaisComMeta = canais.filter((c) => c.metaMes != null);
  const metaTotal = canaisComMeta.length > 0 ? canaisComMeta.reduce((s, c) => s + (c.metaMes ?? 0), 0) : null;
  const realizadoTotal = canais.reduce((s, c) => s + c.realizado, 0);
  const percentualAtingimentoTotal = metaTotal != null && metaTotal > 0 ? (realizadoTotal / metaTotal) * 100 : null;
  const faltaTotal = metaTotal != null ? Math.max(0, metaTotal - realizadoTotal) : null;

  const ritmo = calcularRitmoEProjecao({ ano, mes, metaTotal, realizadoTotal, hojeBrasiliaStr: todayBrasiliaStr(new Date()) });

  return { ano, mes, canais, metaTotal, realizadoTotal, percentualAtingimentoTotal, faltaTotal, ritmo };
}

export type PontoEvolucaoDiaria = {
  dia: string; // "YYYY-MM-DD"
  realizado: number;
  realizadoAcumulado: number;
  // Meta linear = metaTotal / totalDiasNoMes * diaDoMes — é uma LINHA DE REFERÊNCIA (meta
  // dividida igualmente pelos dias do mês), nunca um dado observado — rotular assim na UI,
  // nunca confundir com fato real. null quando não há meta cadastrada pro mês.
  metaLinearAcumulada: number | null;
};

// Evolução diária do mês (pedido do Rodrigo: gráfico de evolução + meta acumulada vs realizado
// acumulado) — reaproveita getSalesByDay (já líquido de devolução, mesma fonte usada em todo o
// resto do app), preenchendo com 0 os dias sem venda nenhuma (nunca "pula" um dia do mês).
export async function getEvolucaoDiariaMes(ano: number, mes: number): Promise<PontoEvolucaoDiaria[]> {
  const totalDias = ultimoDiaDoMes(ano, mes);
  const inicio = brasiliaDayStart(`${ano}-${String(mes).padStart(2, "0")}-01`);
  const fim = brasiliaDayEnd(`${ano}-${String(mes).padStart(2, "0")}-${String(totalDias).padStart(2, "0")}`);

  const [porDia, metas] = await Promise.all([getSalesByDay({ from: inicio, to: fim }), getMetasComerciais(ano, mes)]);
  // Meta total = soma dos canais que JÁ TÊM meta cadastrada (null = nenhum canal cadastrado,
  // nunca 0 fake) — mesma regra de getDesempenhoComercialMes, nunca um 2º critério divergente.
  const metaTotal = metas.length > 0 ? metas.reduce((s, m) => s + m.valorMeta, 0) : null;
  const realizadoPorDia = new Map(porDia.map((p) => [p.day, p.revenue]));

  let acumulado = 0;
  const pontos: PontoEvolucaoDiaria[] = [];
  for (let dia = 1; dia <= totalDias; dia++) {
    const diaStr = `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
    const realizado = realizadoPorDia.get(diaStr) ?? 0;
    acumulado += realizado;
    pontos.push({
      dia: diaStr,
      realizado,
      realizadoAcumulado: acumulado,
      metaLinearAcumulada: metaTotal != null ? (metaTotal / totalDias) * dia : null,
    });
  }
  return pontos;
}

export { ORDEM_CANAL };

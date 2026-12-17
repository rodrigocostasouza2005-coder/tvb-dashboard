import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { todayBrasiliaStr, brasiliaDayStart } from "@/lib/filters";
import { getB2BClienteNomes } from "./core";
import { getPremissasCrescimento, getMomentumPorGrupo, calcularCrescimentoEfetivo } from "./mapa-compras-crescimento";

// Aba "Consolidado" do Mapa de Compras (pedido do Rodrigo, 2026-12-14) — reproduz a seção
// CONSOLIDADO da planilha real dele ("Mapa de Compras_2026 - Novo(1).xlsx", aba Base), com 2
// filtros: 1 grupo + 1 ou mais tamanhos (ou "todos"). Módulo PRÓPRIO, separado de
// getMapaDeComprasDetalhado (estoque.ts) — NÃO reaproveita a view de produto/mês existente porque
// o grão aqui é diferente (grupo×tamanho(s), nunca produto) e porque esta tela não pode arriscar
// nenhum efeito colateral nas abas Visão Analítica/Planejamento Mensal já validadas com o Rodrigo.
//
// Fórmulas confirmadas célula a célula contra a planilha real (auditoria de 2026-12-14):
//   EstoqueFinal(mes)  = EstoqueInicial(mes) + Recebimento(mes) - Vendas(mes) - Bonificações(mes)
//   EstoqueIdeal(mes)  = Cobertura(mes+1) × Vendas(mes+1)  -- SIM, mês SEGUINTE, não o mesmo mês
//                        (convenção de planejamento: "quanto preciso ter ao FINAL deste mês pra
//                        cobrir a demanda do mês seguinte"). Confirmado em várias colunas/grupos
//                        da planilha (ex: Base!D43=-E31*E39, Base!AD43=-AE31*AE39 — sempre a
//                        coluna seguinte). Divergente da fórmula hoje usada em
//                        getMapaDeComprasDetalhado (estoque.ts), que usa o MESMO mês — confirmado
//                        com o Rodrigo em 2026-12-14 que esta aba nova deve seguir a fórmula real
//                        da planilha, mesmo que isso produza um número diferente do que aparece em
//                        Planejamento Mensal/Visão Analítica pro mesmo grupo.
//   ComprasPrevistas(mes) = SE (EstoqueInicial(mes)+Recebimento(mes)) > meta(mes), ENTÃO 0,
//                           SENÃO meta(mes) - EstoqueInicial(mes) - Recebimento(mes)
//                        onde meta(mes) = Cobertura(mes) × Vendas(mes) (mesmo mês — é
//                        matematicamente o EstoqueIdeal já calculado para o mês ANTERIOR, só
//                        reaparece aqui recalculado direto, ver Base!AA34).
//   FaltaComprar(mes)  = ComprasPrevistas(mes) - PedidosEmitidos(mes). "Pedidos Emitidos" nunca
//                        tem valor em NENHUM dos 25 grupos da planilha real (conceito existe mas
//                        nunca foi usado) — fica sempre null/"-" aqui também, então na prática
//                        FaltaComprar = ComprasPrevistas.
//   Recebimento(mes), meses PROJETADOS = FaltaComprar(mes) (mesma convenção já usada em
//                        getMapaDeComprasDetalhado: assume que a compra recomendada é recebida na
//                        hora, estoque nunca fica "devendo" o que a própria tela recomendou).
//   Est/Venda(mes)     = EstoqueInicial(mes) ÷ VendasRealizadas(mes) [se "realizado"]
//                        EstoqueInicial(mes) ÷ VendasPlanejadas(mes) [se "projetado"]
//   TransSaldoPositivo  = devoluções do mês (Return.quantidade), sinal positivo. "Trans. Saldo -"
//                        nunca tem valor real na planilha (toda fórmula encontrada aponta pra
//                        célula vazia) — fica "-" aqui também.
//   Faturamento/TicketMédio/QtdPeças B2C/B2B Realizado — split por canal confirmado: devolução é
//                        SEMPRE tratada como B2C (mesma regra já estabelecida em vendas.ts:1218-
//                        1220, "confirmado pelo Rodrigo"), nunca descontada do B2B.
//   Faturamento/TicketMédio/QtdPeças B2B Planejado — nunca têm valor em NENHUM dos 25 grupos da
//                        planilha real (conceito nunca foi usado pro lado atacado) — ficam "-".
//   CMV, Mark-up, Ticket Médio Custo, Custo do Pedido — decisão do Rodrigo (2026-12-14): ficam "-"
//                        (Ticket Médio Custo/Custo do Pedido têm valor real na planilha, vindo de
//                        uma tabela de custo médio por grupo digitada à mão que não existe em
//                        lugar nenhum do Radar/DAPIC hoje — criar esse cadastro é funcionalidade
//                        nova, fora do escopo desta fase).

const CONSOLIDADO_INICIO = "2025-09"; // mesmo início de histórico granular por grupo que getMapaDeComprasDetalhado (estoque.ts) usa — dado do DAPIC começa aqui.
const CONSOLIDADO_MESES_FUTUROS = 12;
const COBERTURA_PADRAO_MESES = 2; // mesmo default de getMapaDeComprasDetalhado quando o grupo não tem CoberturaMeta configurada.

export type LinhaConsolidado = {
  mes: string; // "2025-09"
  tipo: "realizado" | "projetado";
  estoqueInicial: number;
  recebimento: number;
  comprasPrevistas: number | null; // null nos meses realizados (comprar pro passado não existe)
  pedidosEmitidos: null; // nunca tem valor real na planilha
  faltaComprar: number | null;
  transSaldoPositivo: number; // devoluções do mês, sinal positivo
  transSaldoNegativo: null; // nunca tem valor real na planilha
  vendasPlanejadas: number | null; // só nos meses projetados
  vendasRealizadas: number | null; // só nos meses realizados
  bonificacoes: number;
  estoqueFinal: number;
  estoqueIdeal: number | null; // precisa do mês seguinte calculado — null no último mês da série
  estVenda: number | null;
  faturamentoB2CPlanejado: number | null;
  ticketMedioB2CPlanejado: number | null;
  qtdPecasB2CPlanejado: number | null;
  faturamentoB2CRealizado: number | null;
  ticketMedioB2CRealizado: number | null;
  qtdPecasB2CRealizado: number | null;
  faturamentoB2BRealizado: number | null;
  ticketMedioB2BRealizado: number | null;
  qtdPecasB2BRealizado: number | null;
};

export type ConsolidadoMapaCompras = {
  grupo: string;
  tamanhos: string[]; // tamanhos efetivamente aplicados no filtro (vazio = todos)
  cobertura: number;
  linhas: LinhaConsolidado[];
};

function gerarListaMeses(inicio: string, fim: string): string[] {
  const meses: string[] = [];
  let [y, m] = inicio.split("-").map(Number);
  const [yFim, mFim] = fim.split("-").map(Number);
  while (y < yFim || (y === yFim && m <= mFim)) {
    meses.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return meses;
}

function proximoMes(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}

// Estoque final = inicial + recebimento - vendas - bonificações (livro-caixa de peças, mesma
// identidade contábil de getMapaDeComprasDetalhado) — PURA, testável sem banco.
export function calcularEstoqueFinal(estoqueInicial: number, recebimento: number, vendas: number, bonificacoes: number): number {
  return estoqueInicial + recebimento - vendas - bonificacoes;
}

// Compras Previstas — fórmula real da planilha (ver comentário no topo do arquivo). PURA.
export function calcularComprasPrevistas(input: { estoqueInicial: number; recebimento: number; meta: number }): number {
  const disponivel = input.estoqueInicial + input.recebimento;
  if (disponivel > input.meta) return 0;
  return Math.round(input.meta - disponivel);
}

// Est/Venda — razão, nunca soma. PURA.
export function calcularEstVenda(estoqueInicial: number, vendas: number | null): number | null {
  if (vendas == null || vendas <= 0) return null;
  return Math.round((estoqueInicial / vendas) * 100) / 100;
}

type CanalAgregado = { qtd: number; receita: number };
type MesAgregado = {
  vendasTotal: number; // b2c + b2b, já líquido de devolução (pro walk de estoque)
  b2c: CanalAgregado; // receita/qtd BRUTAS de Sale (devolução descontada à parte na montagem da linha, abaixo)
  b2b: CanalAgregado;
  devolucaoQtd: number;
  devolucaoReceita: number;
  recebimento: number;
  bonificacoes: number;
};

function mesVazio(): MesAgregado {
  return { vendasTotal: 0, b2c: { qtd: 0, receita: 0 }, b2b: { qtd: 0, receita: 0 }, devolucaoQtd: 0, devolucaoReceita: 0, recebimento: 0, bonificacoes: 0 };
}

export async function getConsolidadoMapaCompras(
  opts: { grupo: string; tamanhos?: string[] },
  // Injetável só pra teste (mesmo padrão de calcularRitmoEProjecao/desempenho-comercial.ts) — em
  // produção é sempre "agora" de verdade.
  agora: Date = new Date()
): Promise<ConsolidadoMapaCompras> {
  const { grupo } = opts;
  const tamanhos = opts.tamanhos && opts.tamanhos.length > 0 ? opts.tamanhos : [];

  const hojeBrasiliaStr = todayBrasiliaStr(agora);
  const mesAtual = hojeBrasiliaStr.slice(0, 7);
  const inicioMesAtual = brasiliaDayStart(`${mesAtual}-01`);
  const inicioHistorico = brasiliaDayStart(`${CONSOLIDADO_INICIO}-01`);

  const [yAtual, mAtualNum] = mesAtual.split("-").map(Number);
  let yFim = yAtual;
  let mFim = mAtualNum + CONSOLIDADO_MESES_FUTUROS;
  while (mFim > 12) {
    mFim -= 12;
    yFim++;
  }
  const mesFimExibicao = `${yFim}-${String(mFim).padStart(2, "0")}`;
  // Calcula 1 mês A MAIS do que exibe — Estoque Ideal do último mês exibido precisa da Vendas do
  // mês seguinte (ver fórmula no topo do arquivo), senão o último mês da tabela sempre ficaria
  // sem Estoque Ideal.
  const mesFimCalculo = proximoMes(mesFimExibicao);
  const todosMesesCalculo = gerarListaMeses(CONSOLIDADO_INICIO, mesFimCalculo);
  const mesesExibicao = gerarListaMeses(CONSOLIDADO_INICIO, mesFimExibicao);
  const mesesPassados = todosMesesCalculo.filter((m) => m < mesAtual);
  const mesesFuturos = todosMesesCalculo.filter((m) => m >= mesAtual);

  const tamanhoFiltro = tamanhos.length > 0 ? Prisma.sql`AND "tamanho" = ANY(${tamanhos})` : Prisma.empty;
  const b2bClientes = [...(await getB2BClienteNomes())];
  // Mesmo fragmento validado em vendas.ts:1022-1023 (98.3% de aderência contra o Excel real do
  // Rodrigo, 2026-09-25) — não reimplementar a regra, só reaproveitar o SQL já validado.
  const b2bCondicaoSql = Prisma.sql`("tabelaPreco" = 'Tabela atacado' OR ("tabelaPreco" IS NULL AND "clienteNome" = ANY(${b2bClientes})))`;

  const [vendasRows, devolucaoRows, recebimentoRows, bonifRows, vendasParcialRows, devolucaoParcialRows, recebimentoParcialRows, bonifParcialRows, estoqueAtualAgg, coberturaMeta] =
    await Promise.all([
      prisma.$queryRaw<{ mes: Date; qtdB2B: bigint; receitaB2B: number; qtdB2C: bigint; receitaB2C: number }[]>`
        SELECT DATE_TRUNC('month', ("saleDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS mes,
               SUM(CASE WHEN ${b2bCondicaoSql} THEN "quantidade" ELSE 0 END) AS "qtdB2B",
               SUM(CASE WHEN ${b2bCondicaoSql} THEN "valorTotalLiquido" ELSE 0 END) AS "receitaB2B",
               SUM(CASE WHEN ${b2bCondicaoSql} THEN 0 ELSE "quantidade" END) AS "qtdB2C",
               SUM(CASE WHEN ${b2bCondicaoSql} THEN 0 ELSE "valorTotalLiquido" END) AS "receitaB2C"
        FROM "Sale"
        WHERE "status" != 'Cancelada' AND "grupo" = ${grupo} AND "saleDate" >= ${inicioHistorico} AND "saleDate" < ${inicioMesAtual} ${tamanhoFiltro}
        GROUP BY mes
      `,
      // Devolução é SEMPRE tratada como B2C (regra já estabelecida, vendas.ts:1218-1220) — nunca
      // descontada do B2B, por isso não precisa de split de canal aqui.
      prisma.$queryRaw<{ mes: Date; qtd: bigint; receita: number }[]>`
        SELECT DATE_TRUNC('month', ("returnDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS mes, SUM("quantidade") AS qtd, SUM("valorTotal") AS receita
        FROM "Return"
        WHERE "status" != 'Cancelada' AND "grupo" = ${grupo} AND "returnDate" >= ${inicioHistorico} AND "returnDate" < ${inicioMesAtual} ${tamanhoFiltro}
        GROUP BY mes
      `,
      prisma.$queryRaw<{ mes: Date; qtd: bigint }[]>`
        SELECT DATE_TRUNC('month', ("dataFinalizacaoProducao" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS mes, SUM("quantidade") AS qtd
        FROM "ProductionOrder"
        WHERE "grupo" = ${grupo} AND "dataFinalizacaoProducao" >= ${inicioHistorico} AND "dataFinalizacaoProducao" < ${inicioMesAtual} ${tamanhoFiltro}
        GROUP BY mes
      `,
      prisma.$queryRaw<{ mes: Date; qtd: bigint }[]>`
        SELECT DATE_TRUNC('month', ("giftDate" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo') AS mes, SUM("quantidade") AS qtd
        FROM "Gift"
        WHERE "grupo" = ${grupo} AND "giftDate" >= ${inicioHistorico} AND "giftDate" < ${inicioMesAtual} ${tamanhoFiltro}
        GROUP BY mes
      `,
      // Fatia do mês corrente (ponte entre o estoque ATUAL e o início do mês corrente) — mesmo
      // padrão de getMapaDeComprasDetalhado.
      prisma.$queryRaw<{ qtd: bigint }[]>`
        SELECT SUM("quantidade") AS qtd FROM "Sale"
        WHERE "status" != 'Cancelada' AND "grupo" = ${grupo} AND "saleDate" >= ${inicioMesAtual} AND "saleDate" <= ${agora} ${tamanhoFiltro}
      `,
      prisma.$queryRaw<{ qtd: bigint }[]>`
        SELECT SUM("quantidade") AS qtd FROM "Return"
        WHERE "status" != 'Cancelada' AND "grupo" = ${grupo} AND "returnDate" >= ${inicioMesAtual} AND "returnDate" <= ${agora} ${tamanhoFiltro}
      `,
      prisma.$queryRaw<{ qtd: bigint }[]>`
        SELECT SUM("quantidade") AS qtd FROM "ProductionOrder"
        WHERE "grupo" = ${grupo} AND "dataFinalizacaoProducao" >= ${inicioMesAtual} AND "dataFinalizacaoProducao" <= ${agora} ${tamanhoFiltro}
      `,
      prisma.$queryRaw<{ qtd: bigint }[]>`
        SELECT SUM("quantidade") AS qtd FROM "Gift"
        WHERE "grupo" = ${grupo} AND "giftDate" >= ${inicioMesAtual} AND "giftDate" <= ${agora} ${tamanhoFiltro}
      `,
      prisma.stockSnapshot.aggregate({
        where: { grupo, ...(tamanhos.length > 0 ? { tamanho: { in: tamanhos } } : {}) },
        _sum: { quantidadeDisponivel: true },
      }),
      prisma.coberturaMeta.findUnique({ where: { grupo } }),
    ]);

  const cobertura = coberturaMeta?.mesesCobertura ?? COBERTURA_PADRAO_MESES;

  const porMes = new Map<string, MesAgregado>();
  function mesKeyFromDate(d: Date): string {
    return new Date(d).toISOString().slice(0, 7);
  }
  for (const r of vendasRows) {
    const key = mesKeyFromDate(r.mes);
    const m = porMes.get(key) ?? mesVazio();
    m.b2c.qtd += Number(r.qtdB2C);
    m.b2c.receita += Number(r.receitaB2C);
    m.b2b.qtd += Number(r.qtdB2B);
    m.b2b.receita += Number(r.receitaB2B);
    porMes.set(key, m);
  }
  for (const r of devolucaoRows) {
    const key = mesKeyFromDate(r.mes);
    const m = porMes.get(key) ?? mesVazio();
    m.devolucaoQtd += Number(r.qtd);
    m.devolucaoReceita += Number(r.receita);
    porMes.set(key, m);
  }
  for (const r of recebimentoRows) {
    const key = mesKeyFromDate(r.mes);
    const m = porMes.get(key) ?? mesVazio();
    m.recebimento += Number(r.qtd);
    porMes.set(key, m);
  }
  for (const r of bonifRows) {
    const key = mesKeyFromDate(r.mes);
    const m = porMes.get(key) ?? mesVazio();
    m.bonificacoes += Number(r.qtd);
    porMes.set(key, m);
  }
  for (const m of porMes.values()) {
    m.vendasTotal = Math.max(0, m.b2c.qtd + m.b2b.qtd - m.devolucaoQtd);
  }

  const vendasParcial = Number(vendasParcialRows[0]?.qtd ?? 0);
  const devolucaoParcial = Number(devolucaoParcialRows[0]?.qtd ?? 0);
  const recebimentoParcial = Number(recebimentoParcialRows[0]?.qtd ?? 0);
  const bonifParcial = Number(bonifParcialRows[0]?.qtd ?? 0);
  const estoqueAtual = estoqueAtualAgg._sum.quantidadeDisponivel ?? 0;

  // Receita líquida do grupo+tamanho(s), por mês — base pra projeção (ano anterior × crescimento).
  function receitaLiquidaMes(mes: string): number {
    const m = porMes.get(mes);
    if (!m) return 0;
    return m.b2c.receita + m.b2b.receita - m.devolucaoReceita;
  }

  // Walk-back (meses realizados) — idêntico em espírito ao calcularSerie de getMapaDeComprasDetalhado,
  // só que já consolidado no grão grupo+tamanho(s) (sem decompor por produto, que esta tela nunca
  // exibe).
  const fluxoParcialAtual = recebimentoParcial - vendasParcial - bonifParcial + devolucaoParcial; // devolução parcial ainda não foi "vendida de fato", soma de volta
  const estoqueInicioMesAtual = Math.max(0, estoqueAtual - fluxoParcialAtual);

  const porMesResultado = new Map<
    string,
    { estoqueInicial: number; estoqueFinal: number; vendas: number; recebimento: number; bonificacoes: number; devolucao: number; comprasPrevistas: number | null; tipo: "realizado" | "projetado" }
  >();
  let estoqueFinalCursor = estoqueInicioMesAtual;
  for (let i = mesesPassados.length - 1; i >= 0; i--) {
    const mes = mesesPassados[i];
    const agregado = porMes.get(mes) ?? mesVazio();
    const vendas = agregado.vendasTotal;
    const estoqueFinal = estoqueFinalCursor;
    const tetoRecebimento = estoqueFinal + vendas + agregado.bonificacoes;
    const recebimento = Math.min(agregado.recebimento, tetoRecebimento);
    const estoqueInicial = estoqueFinal - recebimento + vendas + agregado.bonificacoes; // sempre >= 0 por construção
    porMesResultado.set(mes, {
      estoqueInicial: Math.round(estoqueInicial),
      estoqueFinal: Math.round(estoqueFinal),
      vendas,
      recebimento: Math.round(recebimento),
      bonificacoes: agregado.bonificacoes,
      devolucao: agregado.devolucaoQtd,
      comprasPrevistas: null, // comprar pro passado não existe, só informativo
      tipo: "realizado",
    });
    estoqueFinalCursor = estoqueInicial;
  }

  // Projeção pra frente — receita líquida do grupo+tamanho(s) no mesmo mês do ano anterior ×
  // crescimento efetivo × momentum (mesmo motor de Premissas de Crescimento já validado em
  // getMapaDeComprasDetalhado — reaproveitado tal qual, só aplicado direto na base já filtrada por
  // tamanho em vez de precisar decompor por produto depois, porque esta tela não tem grão de
  // produto).
  const [premissasCrescimento, momentumPorGrupo] = await Promise.all([getPremissasCrescimento(), getMomentumPorGrupo([grupo], agora)]);
  const momentum = momentumPorGrupo.get(grupo) ?? 1;

  const receitaUltimos3 = mesesPassados.slice(-3).reduce((s, m) => s + receitaLiquidaMes(m), 0);
  const unidadesUltimos3 = mesesPassados.slice(-3).reduce((s, m) => s + (porMes.get(m)?.vendasTotal ?? 0), 0);
  const receitaTodoHistorico = mesesPassados.reduce((s, m) => s + receitaLiquidaMes(m), 0);
  const unidadesTodoHistorico = mesesPassados.reduce((s, m) => s + (porMes.get(m)?.vendasTotal ?? 0), 0);
  const precoMedio = unidadesUltimos3 > 0 ? receitaUltimos3 / unidadesUltimos3 : unidadesTodoHistorico > 0 ? receitaTodoHistorico / unidadesTodoHistorico : 0;

  const receitaProjetadaPorMes = new Map<string, number>();
  for (const mes of mesesFuturos) {
    const [y, m] = mes.split("-").map(Number);
    const mesAnoAnterior = `${y - 1}-${String(m).padStart(2, "0")}`;
    const receitaAnoAnterior = receitaLiquidaMes(mesAnoAnterior) || receitaProjetadaPorMes.get(mesAnoAnterior) || 0;
    const crescimentoEfetivo = calcularCrescimentoEfetivo(premissasCrescimento, { grupo, mesCalendario: m });
    receitaProjetadaPorMes.set(mes, Math.max(0, receitaAnoAnterior * (1 + crescimentoEfetivo) * momentum));
  }

  let estoqueInicialCursor = estoqueInicioMesAtual;
  for (const mes of mesesFuturos) {
    const receitaProjetada = receitaProjetadaPorMes.get(mes) ?? 0;
    const vendasProjetadas = precoMedio > 0 ? Math.max(0, Math.round(receitaProjetada / precoMedio)) : 0;
    const estoqueInicial = estoqueInicialCursor;
    const meta = Math.round(cobertura * vendasProjetadas);
    const comprasPrevistas = calcularComprasPrevistas({ estoqueInicial, recebimento: 0, meta });
    const recebimento = comprasPrevistas;
    const estoqueFinal = Math.max(0, estoqueInicial + recebimento - vendasProjetadas);
    porMesResultado.set(mes, {
      estoqueInicial: Math.round(estoqueInicial),
      estoqueFinal: Math.round(estoqueFinal),
      vendas: vendasProjetadas,
      recebimento,
      bonificacoes: 0,
      devolucao: 0,
      comprasPrevistas,
      tipo: "projetado",
    });
    estoqueInicialCursor = estoqueFinal;
  }

  // Monta as linhas finais, só pros meses EXIBIDOS (o mês extra de cálculo só serve pra alimentar
  // o Estoque Ideal do último mês exibido).
  const linhas: LinhaConsolidado[] = mesesExibicao.map((mes) => {
    const atual = porMesResultado.get(mes)!;
    const seguinte = porMesResultado.get(proximoMes(mes));
    const agregadoCanal = porMes.get(mes) ?? mesVazio();
    const realizado = atual.tipo === "realizado";

    const vendasRealizadas = realizado ? atual.vendas : null;
    const vendasPlanejadas = realizado ? null : atual.vendas;
    const estVenda = calcularEstVenda(atual.estoqueInicial, atual.vendas);

    const estoqueIdeal = seguinte ? Math.round(cobertura * seguinte.vendas) : null;
    const comprasPrevistas = atual.comprasPrevistas;
    const faltaComprar = comprasPrevistas; // pedidosEmitidos sempre null -> faltaComprar = comprasPrevistas

    const faturamentoB2CRealizado = realizado ? agregadoCanal.b2c.receita - agregadoCanal.devolucaoReceita : null;
    const qtdPecasB2CRealizado = realizado ? Math.max(0, agregadoCanal.b2c.qtd - agregadoCanal.devolucaoQtd) : null;
    const faturamentoB2BRealizado = realizado ? agregadoCanal.b2b.receita : null;
    const qtdPecasB2BRealizado = realizado ? agregadoCanal.b2b.qtd : null;

    const faturamentoB2CPlanejado = !realizado ? receitaProjetadaPorMes.get(mes) ?? 0 : null;
    const qtdPecasB2CPlanejado = !realizado ? atual.vendas : null; // planilha nunca segrega B2C/B2B no planejado -> todo o planejado entra como B2C, B2B planejado fica "-"

    return {
      mes,
      tipo: atual.tipo,
      estoqueInicial: atual.estoqueInicial,
      recebimento: atual.recebimento,
      comprasPrevistas,
      pedidosEmitidos: null,
      faltaComprar,
      transSaldoPositivo: atual.devolucao,
      transSaldoNegativo: null,
      vendasPlanejadas,
      vendasRealizadas,
      bonificacoes: atual.bonificacoes,
      estoqueFinal: atual.estoqueFinal,
      estoqueIdeal,
      estVenda,
      faturamentoB2CPlanejado,
      ticketMedioB2CPlanejado: faturamentoB2CPlanejado != null && qtdPecasB2CPlanejado != null && qtdPecasB2CPlanejado > 0 ? Math.round((faturamentoB2CPlanejado / qtdPecasB2CPlanejado) * 100) / 100 : null,
      qtdPecasB2CPlanejado,
      faturamentoB2CRealizado,
      ticketMedioB2CRealizado: faturamentoB2CRealizado != null && qtdPecasB2CRealizado != null && qtdPecasB2CRealizado > 0 ? Math.round((faturamentoB2CRealizado / qtdPecasB2CRealizado) * 100) / 100 : null,
      qtdPecasB2CRealizado,
      faturamentoB2BRealizado,
      ticketMedioB2BRealizado: faturamentoB2BRealizado != null && qtdPecasB2BRealizado != null && qtdPecasB2BRealizado > 0 ? Math.round((faturamentoB2BRealizado / qtdPecasB2BRealizado) * 100) / 100 : null,
      qtdPecasB2BRealizado,
    };
  });

  return { grupo, tamanhos, cobertura, linhas };
}

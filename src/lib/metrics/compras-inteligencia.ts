import { prisma } from "@/lib/prisma";
import { Prisma, TipoCompraProduto, StatusComercialProduto, PossibilidadeReposicao, type ClassificacaoProduto } from "@prisma/client";
import { dropEmCicloAtivo } from "./planejamento-distribuicao";
import { COLECAO_BEST_SELLER } from "./reposicao-bestseller-consolidada";

// ---------------------------------------------------------------------------
// MOTOR DE CÁLCULO — BEST SELLER vs DROP
// ---------------------------------------------------------------------------
// Pedido do Rodrigo em 2026-10-27 ("EVOLUÇÃO DO RADAR — INTELIGÊNCIA DE COMPRAS BEST SELLER E
// DROPS"): separar reposição recorrente (Best Seller) de coleção limitada (Drop), com
// recomendação de quanto comprar, explicável (sem score misterioso) e sem executar nada sozinho
// — só sugere, quem decide é humano (ver registrarDecisaoCompra).
//
// Este arquivo tem DUAS camadas:
// 1) Funções PURAS (calcularSugestaoBestSeller, calcularSugestaoDrop, priorizarOrcamentoCompras)
//    — sem Prisma, só matemática sobre os inputs recebidos. São o que os testes em
//    __tests__/comprasInteligencia.test.ts cobrem cenário a cenário.
// 2) Funções de DADO (getFilaRevisaoClassificacao, upsertClassificacaoProduto, etc.) — montam o
//    input real a partir de Sale/StockSnapshot/ProductionOrder/ClassificacaoProduto e chamam as
//    funções puras. Não têm teste unitário nesta entrega (precisariam de banco ou um mock extenso
//    de agregações Prisma) — ver relatório final, item 6.

const MIN_DIAS_HISTORICO_CONFIAVEL = 14;
// Estoque acima disso em relação à previsão de venda até o fim da janela do Drop = risco de
// sobra (seção 5: "risco de sobra de estoque"). 20% de margem antes de soar o alerta — evita
// marcar como "risco" uma folga pequena e normal de operação.
const MARGEM_RISCO_SOBRA_DROP = 1.2;

export type RecebimentoPrevisto = {
  quantidade: number;
  dataPrevista: Date | null;
  // false = não existe data confiável de recebimento (ex: ProductionOrder sem
  // dataFinalizacaoProducao) — a quantidade existe mas não entra na conta como "utilizável"
  // dentro do horizonte, só é citada nas premissas. Pedido do Rodrigo, seção 11: "Pedido em
  // aberto sem data confiável de recebimento" é cenário de teste explícito.
  confiavel: boolean;
  origem?: string;
};

export type InputBestSeller = {
  cod?: string;
  grupo: string;
  horizonteCoberturaDias: number;
  vendaMediaDiaria: number;
  diasHistoricoDisponivel: number;
  estoqueDisponivel: number;
  estoqueComprometido?: number;
  estoqueSegurancaUnidades?: number | null;
  leadTimeDias?: number | null;
  recebimentosPrevistos?: RecebimentoPrevisto[];
  sazonalidadeFator?: number | null;
  custoUnitario?: number | null;
};

export type SugestaoBestSeller = {
  cod?: string;
  grupo: string;
  estoqueDisponivelUtilizavel: number;
  demandaProjetadaHorizonte: number;
  coberturaAtualDias: number | null;
  recebimentosUtilizaveis: number;
  quantidadeSugerida: number;
  valorEstimado: number | null;
  // Capital imobilizado DESTE SKU hoje (estoqueDisponivelUtilizavel × custoUnitario) — diferente
  // de valorEstimado, que é o valor da COMPRA sugerida. Null quando custoUnitario não foi
  // resolvido (StockSnapshot.valorCusto ausente pro cod), nunca assumido como 0 (pedido de
  // governança de dados: "capital imobilizado" na Visão Consolidada de Compras, 2026-12).
  valorEstoqueAtual: number | null;
  confiavel: boolean;
  premissas: string[];
  avisos: string[];
};

// Fórmula-base do pedido (seção 4): compra sugerida = max(0, demanda projetada no horizonte +
// estoque de segurança − estoque disponível utilizável − recebimentos previstos utilizáveis).
// Adaptada aqui pra: (a) incluir a demanda do próprio lead time dentro do horizonte quando o
// prazo de entrega é conhecido (senão a cobertura fica sem o período "cego" entre pedir e
// receber); (b) nunca contar recebimento sem data confiável como "utilizável" (dupla-conta
// evitada: ou é recebimento previsto confiável, ou é só um aviso de que existe produção em
// aberto sem previsão).
export function calcularSugestaoBestSeller(input: InputBestSeller): SugestaoBestSeller {
  const premissas: string[] = [];
  const avisos: string[] = [];

  const estoqueComprometido = input.estoqueComprometido ?? 0;
  const estoqueDisponivelUtilizavel = Math.max(input.estoqueDisponivel - estoqueComprometido, 0);
  if (estoqueComprometido > 0) {
    premissas.push(
      `Estoque comprometido (${estoqueComprometido} un) descontado do disponível antes de calcular a sugestão.`
    );
  }

  const leadTimeDias = input.leadTimeDias ?? 0;
  if (!input.leadTimeDias) {
    avisos.push("Prazo de entrega do fornecedor não cadastrado para este grupo — horizonte considera só a cobertura desejada, sem o período de reposição.");
  }
  const horizonteTotalDias = input.horizonteCoberturaDias + leadTimeDias;

  const sazonalidadeFator = input.sazonalidadeFator ?? 1;
  if (input.sazonalidadeFator == null) {
    premissas.push("Sem fator de sazonalidade informado — assumido 1 (sem ajuste).");
  }

  const demandaProjetadaHorizonte = input.vendaMediaDiaria * sazonalidadeFator * horizonteTotalDias;

  const estoqueSeguranca = input.estoqueSegurancaUnidades ?? 0;
  if (input.estoqueSegurancaUnidades == null) {
    avisos.push("Estoque de segurança não cadastrado para este grupo — assumido 0 (sugestão pode ficar justa demais).");
  }

  let recebimentosUtilizaveis = 0;
  const recebimentos = input.recebimentosPrevistos ?? [];
  const fimHorizonte = new Date(Date.now() + horizonteTotalDias * 86_400_000);
  for (const r of recebimentos) {
    if (!r.confiavel || !r.dataPrevista) {
      avisos.push(
        `Pedido em aberto de ${r.quantidade} un${r.origem ? ` (${r.origem})` : ""} sem data de recebimento confiável — NÃO contado como disponível, só sinalizado.`
      );
      continue;
    }
    if (r.dataPrevista.getTime() <= fimHorizonte.getTime()) {
      recebimentosUtilizaveis += r.quantidade;
    } else {
      avisos.push(`Recebimento de ${r.quantidade} un previsto para depois do horizonte considerado — não contado nesta sugestão.`);
    }
  }

  const diasHistoricoDisponivel = input.diasHistoricoDisponivel;
  const semHistoricoSuficiente = diasHistoricoDisponivel < MIN_DIAS_HISTORICO_CONFIAVEL;
  const semGiroESemEstoque = input.vendaMediaDiaria === 0 && estoqueDisponivelUtilizavel === 0;
  if (semHistoricoSuficiente) {
    avisos.push(
      `Só ${diasHistoricoDisponivel} dia(s) de histórico de venda disponível (mínimo recomendado: ${MIN_DIAS_HISTORICO_CONFIAVEL}) — recomendação de baixa confiança.`
    );
  }
  if (semGiroESemEstoque) {
    avisos.push("Sem venda e sem estoque registrados — não há dado suficiente para sustentar uma recomendação.");
  }
  const confiavel = !semHistoricoSuficiente && !semGiroESemEstoque;

  const sugestaoBruta = demandaProjetadaHorizonte + estoqueSeguranca - estoqueDisponivelUtilizavel - recebimentosUtilizaveis;
  const quantidadeSugerida = confiavel ? Math.max(0, Math.round(sugestaoBruta)) : 0;
  if (!confiavel) {
    avisos.push("Quantidade sugerida zerada por falta de dado confiável — não interpretar como \"não precisa comprar\", é \"não dá para calcular com segurança\".");
  }

  const coberturaAtualDias = input.vendaMediaDiaria > 0 ? estoqueDisponivelUtilizavel / input.vendaMediaDiaria : null;
  const valorEstimado = input.custoUnitario != null ? quantidadeSugerida * input.custoUnitario : null;
  const valorEstoqueAtual = input.custoUnitario != null ? estoqueDisponivelUtilizavel * input.custoUnitario : null;

  return {
    cod: input.cod,
    grupo: input.grupo,
    estoqueDisponivelUtilizavel,
    demandaProjetadaHorizonte,
    coberturaAtualDias,
    recebimentosUtilizaveis,
    quantidadeSugerida,
    valorEstimado,
    valorEstoqueAtual,
    confiavel,
    premissas,
    avisos,
  };
}

export type InputDrop = {
  cod?: string;
  colecao: string;
  grupo: string;
  possibilidadeReposicao: PossibilidadeReposicao;
  quantidadeCompradaOriginal: number;
  estoqueDisponivel: number;
  vendasAcumuladas: number;
  velocidadeVendaDiaria: number;
  diasDesdeLancamento: number | null;
  diasRestantesJanela: number;
  custoUnitario?: number | null;
  precoUnitario?: number | null;
  orcamentoDisponivelDrop?: number | null;
  pedidosEmAberto?: RecebimentoPrevisto[];
};

export type SugestaoDrop = {
  cod?: string;
  colecao: string;
  grupo: string;
  // Repetido do input de propósito (não é um cálculo novo) — facilita agregação por grupo em
  // getVisaoConsolidadaCompras sem precisar guardar o input inteiro ao lado do resultado.
  estoqueDisponivel: number;
  sellThroughAtual: number | null;
  previsaoVendaAteFimJanela: number;
  riscoSobra: boolean;
  excedenteEstimado: number;
  riscoRuptura: boolean;
  faltanteEstimado: number;
  quantidadeSugerida: number | null;
  valorEstimado: number | null;
  // Capital imobilizado DESTE SKU hoje (estoqueDisponivel × custoUnitario) — mesmo conceito de
  // SugestaoBestSeller.valorEstoqueAtual, ver comentário lá.
  valorEstoqueAtual: number | null;
  bloqueadoRecompra: boolean;
  precisaConfirmacaoHumana: boolean;
  premissas: string[];
  avisos: string[];
};

// Lógica separada da de Best Seller (seção 5 do pedido): NUNCA recompra automática. Se
// possibilidadeReposicao = NAO, bloqueia qualquer sugestão de quantidade adicional (só reporta
// risco de sobra/ruptura do estoque já existente). Se = A_CONFIRMAR, calcula o risco mas marca
// que precisa de confirmação humana antes de sugerir número. Só com SIM a função devolve uma
// quantidade sugerida de fato — e mesmo assim, limitada à janela comercial restante, nunca um
// reabastecimento "pra sempre" como Best Seller.
export function calcularSugestaoDrop(input: InputDrop): SugestaoDrop {
  const premissas: string[] = [];
  const avisos: string[] = [];

  const semHistoricoDeVenda = input.diasDesdeLancamento == null || input.diasDesdeLancamento <= 0;
  if (semHistoricoDeVenda) {
    avisos.push("Drop sem histórico de venda (ainda não lançado ou lançado há 0 dias) — sell-through e previsão não são calculáveis a partir de venda; use apenas para decisão de compra/produção inicial.");
  }

  const sellThroughAtual =
    input.quantidadeCompradaOriginal > 0 ? (input.vendasAcumuladas / input.quantidadeCompradaOriginal) * 100 : null;
  if (input.quantidadeCompradaOriginal === 0) {
    premissas.push("Sem quantidade comprada/produzida original cadastrada — sell-through não calculado.");
  }

  const previsaoVendaAteFimJanela = Math.max(input.velocidadeVendaDiaria * input.diasRestantesJanela, 0);
  premissas.push(
    `Previsão linear: velocidade de venda atual (${input.velocidadeVendaDiaria.toFixed(2)} un/dia) × dias restantes de janela (${input.diasRestantesJanela}) — não considera desaceleração natural de fim de coleção.`
  );

  const riscoSobra = input.estoqueDisponivel > previsaoVendaAteFimJanela * MARGEM_RISCO_SOBRA_DROP;
  const excedenteEstimado = riscoSobra ? Math.round(input.estoqueDisponivel - previsaoVendaAteFimJanela) : 0;

  const riscoRuptura = previsaoVendaAteFimJanela > input.estoqueDisponivel;
  const faltanteEstimado = riscoRuptura ? Math.round(previsaoVendaAteFimJanela - input.estoqueDisponivel) : 0;

  let pedidosAbertoUtilizaveis = 0;
  for (const r of input.pedidosEmAberto ?? []) {
    if (r.confiavel) pedidosAbertoUtilizaveis += r.quantidade;
    else avisos.push(`Pedido em aberto de ${r.quantidade} un sem data confiável de recebimento — não contado na cobertura da janela.`);
  }

  let quantidadeSugerida: number | null = null;
  let bloqueadoRecompra = false;
  let precisaConfirmacaoHumana = false;

  if (input.possibilidadeReposicao === PossibilidadeReposicao.NAO) {
    bloqueadoRecompra = true;
    quantidadeSugerida = 0;
    avisos.push("Reposição marcada como NÃO permitida para este Drop — recomendação automática de recompra bloqueada. Risco de ruptura/sobra abaixo é só informativo.");
  } else if (input.possibilidadeReposicao === PossibilidadeReposicao.A_CONFIRMAR) {
    precisaConfirmacaoHumana = true;
    quantidadeSugerida = null;
    avisos.push("Possibilidade de reposição ainda não confirmada — nenhuma quantidade é sugerida até confirmação humana.");
  } else {
    if (semHistoricoDeVenda) {
      // Compra/produção inicial (seção 5, pergunta 1: "Quanto comprar inicialmente?") — sem
      // venda pra basear, só dá pra sugerir algo se houver orçamento e custo cadastrados; senão
      // fica em aberto e marcado como decisão humana.
      if (input.orcamentoDisponivelDrop != null && input.custoUnitario != null && input.custoUnitario > 0) {
        quantidadeSugerida = Math.max(0, Math.floor(input.orcamentoDisponivelDrop / input.custoUnitario));
        avisos.push("Quantidade inicial baseada apenas no orçamento disponível ÷ custo unitário (sem dado de demanda) — recomenda-se confirmação humana antes de produzir.");
      } else {
        quantidadeSugerida = null;
        precisaConfirmacaoHumana = true;
        avisos.push("Sem orçamento/custo unitário cadastrados para estimar quantidade inicial — decisão totalmente humana.");
      }
    } else {
      quantidadeSugerida = Math.max(0, faltanteEstimado - pedidosAbertoUtilizaveis);
      if (input.orcamentoDisponivelDrop != null && input.custoUnitario != null && input.custoUnitario > 0) {
        const tetoPorOrcamento = Math.floor(input.orcamentoDisponivelDrop / input.custoUnitario);
        if (quantidadeSugerida > tetoPorOrcamento) {
          avisos.push(`Quantidade sugerida (${quantidadeSugerida}) excede o teto de orçamento do Drop (${tetoPorOrcamento} un) — reduzida ao teto.`);
          quantidadeSugerida = tetoPorOrcamento;
        }
      }
    }
  }

  const valorEstimado =
    quantidadeSugerida != null && input.custoUnitario != null ? quantidadeSugerida * input.custoUnitario : null;
  const valorEstoqueAtual = input.custoUnitario != null ? input.estoqueDisponivel * input.custoUnitario : null;

  return {
    cod: input.cod,
    colecao: input.colecao,
    grupo: input.grupo,
    estoqueDisponivel: input.estoqueDisponivel,
    sellThroughAtual,
    previsaoVendaAteFimJanela,
    riscoSobra,
    excedenteEstimado,
    riscoRuptura,
    faltanteEstimado,
    quantidadeSugerida,
    valorEstimado,
    valorEstoqueAtual,
    bloqueadoRecompra,
    precisaConfirmacaoHumana,
    premissas,
    avisos,
  };
}

// ---------------------------------------------------------------------------
// VISÃO CONSOLIDADA E PRIORIZAÇÃO DE ORÇAMENTO (seção 7 do pedido)
// ---------------------------------------------------------------------------

export type ItemPriorizavel = {
  id: string;
  tipoCompra: TipoCompraProduto;
  grupo: string;
  quantidadeSugerida: number;
  valorEstimado: number;
  riscoRuptura: boolean;
  demandaComprovada: boolean;
  impactoComercial: number;
  diasRestantesJanela?: number | null;
};

export type ItemPriorizado = ItemPriorizavel & {
  prioridade: number;
  fatoresPrioridade: string[];
  atendido: boolean;
  motivoNaoAtendido: string | null;
};

// Quando orçamento disponível < necessidade total, PRIORIZA em vez de cortar tudo
// proporcionalmente (pedido explícito, seção 7) — Best Seller prioriza risco de ruptura primeiro,
// depois demanda comprovada por impacto comercial; Drop prioriza risco de ruptura dentro da
// janela primeiro, depois urgência (menos dias restantes = mais prioridade). Cada item carrega
// os FATORES usados (texto), não uma pontuação opaca.
export function priorizarOrcamentoCompras(
  itens: ItemPriorizavel[],
  orcamentoDisponivel: number | null
): ItemPriorizado[] {
  function tier(item: ItemPriorizavel): number {
    if (item.tipoCompra === TipoCompraProduto.BEST_SELLER) {
      if (item.riscoRuptura) return 0;
      if (item.demandaComprovada) return 1;
      return 2;
    }
    // DROP
    if (item.riscoRuptura) return 0;
    return 1;
  }

  function fatores(item: ItemPriorizavel): string[] {
    const f: string[] = [];
    if (item.tipoCompra === TipoCompraProduto.BEST_SELLER) {
      f.push(item.riscoRuptura ? "Risco de ruptura (prioridade máxima)" : "Sem risco de ruptura iminente");
      f.push(item.demandaComprovada ? "Demanda comprovada por histórico" : "Demanda ainda não comprovada por histórico suficiente");
      f.push(`Impacto comercial estimado: R$ ${item.impactoComercial.toFixed(2)}`);
    } else {
      f.push(item.riscoRuptura ? "Risco de ruptura dentro da janela comercial (prioridade máxima)" : "Sem risco de ruptura dentro da janela");
      if (item.diasRestantesJanela != null) f.push(`${item.diasRestantesJanela} dia(s) restantes de janela comercial`);
      f.push(`Impacto comercial estimado: R$ ${item.impactoComercial.toFixed(2)}`);
    }
    return f;
  }

  const ordenados = [...itens].sort((a, b) => {
    const ta = tier(a);
    const tb = tier(b);
    if (ta !== tb) return ta - tb;
    if (a.tipoCompra === TipoCompraProduto.DROP && b.tipoCompra === TipoCompraProduto.DROP) {
      const da = a.diasRestantesJanela ?? Infinity;
      const db = b.diasRestantesJanela ?? Infinity;
      if (da !== db) return da - db;
    }
    return b.impactoComercial - a.impactoComercial;
  });

  let saldo = orcamentoDisponivel ?? Infinity;
  return ordenados.map((item, idx) => {
    const cabe = item.valorEstimado <= saldo;
    if (cabe) saldo -= item.valorEstimado;
    return {
      ...item,
      prioridade: idx + 1,
      fatoresPrioridade: fatores(item),
      atendido: cabe,
      motivoNaoAtendido: cabe
        ? null
        : orcamentoDisponivel == null
          ? null
          : `Orçamento disponível insuficiente neste ponto da priorização (faltariam R$ ${(item.valorEstimado - saldo).toFixed(2)}).`,
    };
  });
}

// ---------------------------------------------------------------------------
// NÚCLEO — resolução produto+cor <-> cod (grão de ClassificacaoProduto desde 2026-11-19)
// ---------------------------------------------------------------------------
// ClassificacaoProduto é por produto+cor (ver comentário no schema.prisma) — `cod` não é mais
// coluna da tabela, porque uma linha agora representa VÁRIOS cods (todos os tamanhos daquela
// cor). Toda leitura/escrita que pensa em termos de "cod" (a maioria do app, porque Sale/
// StockSnapshot/ProductionOrder continuam por cod) passa por aqui: `cor` NUNCA é digitada à mão
// ou vinda de fora — é sempre resolvida contra Sale/StockSnapshot, a mesma fonte de verdade já
// usada em classificarProdutoEmLoteAction/getFilaRevisaoClassificacao antes desta mudança.

export function chaveProdutoCor(produto: string, cor: string | null | undefined): string {
  return `${produto}::${cor ?? ""}`;
}

// Resolve {grupo, produto, cor} REAIS de uma lista de cods — união de Sale + StockSnapshot (mesmo
// universo de "a quem esse cod pertence" já usado no resto do app). cod sem nenhuma ocorrência em
// nenhuma das duas não aparece no Map (não há base real pra classificá-lo).
async function resolverProdutoCorPorCod(
  cods: string[]
): Promise<Map<string, { grupo: string; produto: string; cor: string }>> {
  const mapa = new Map<string, { grupo: string; produto: string; cor: string }>();
  if (cods.length === 0) return mapa;
  const [vendas, estoque] = await Promise.all([
    prisma.sale.findMany({ where: { cod: { in: cods } }, distinct: ["cod"], select: { cod: true, produto: true, grupo: true, cor: true } }),
    prisma.stockSnapshot.findMany({ where: { cod: { in: cods } }, distinct: ["cod"], select: { cod: true, produto: true, grupo: true, cor: true } }),
  ]);
  for (const r of [...vendas, ...estoque]) {
    if (!mapa.has(r.cod)) mapa.set(r.cod, { grupo: r.grupo, produto: r.produto, cor: r.cor ?? "" });
  }
  return mapa;
}

// Inverso: pra uma lista de nomes de produto, todos os cods reais agrupados por chave
// produto+cor (chaveProdutoCor). Usado pra EXPANDIR uma linha de ClassificacaoProduto (1
// produto+cor) nos cods reais que ela cobre — necessário porque o motor de recomendação
// (getRecomendacoesBestSeller/Drop) calcula estoque/venda por SKU individual, não por cor.
async function resolverCodsPorProdutoCor(produtos: string[]): Promise<Map<string, Set<string>>> {
  const mapa = new Map<string, Set<string>>();
  if (produtos.length === 0) return mapa;
  const [vendas, estoque] = await Promise.all([
    prisma.sale.findMany({ where: { produto: { in: produtos } }, distinct: ["cod"], select: { cod: true, produto: true, cor: true } }),
    prisma.stockSnapshot.findMany({ where: { produto: { in: produtos } }, distinct: ["cod"], select: { cod: true, produto: true, cor: true } }),
  ]);
  for (const r of [...vendas, ...estoque]) {
    const key = chaveProdutoCor(r.produto, r.cor);
    const set = mapa.get(key) ?? new Set<string>();
    set.add(r.cod);
    mapa.set(key, set);
  }
  return mapa;
}

// Pra uma lista de cods, devolve a linha de ClassificacaoProduto aplicável a cada um (resolvendo
// produto+cor por fora, nunca confiando em cor vinda de quem chama) — Map indexado pelo `cod`
// ORIGINAL, pra manter os call sites que pensam em "qual a classificação deste cod"
// (distribuicao-estoque.ts, estoque-minimo-manual.ts, planejamento-distribuicao.ts) sem precisar
// saber de produtoCor. cod sem classificação (ou sem base real) simplesmente não aparece no Map.
export async function getClassificacaoPorCods(cods: string[]): Promise<Map<string, ClassificacaoProduto>> {
  const resultado = new Map<string, ClassificacaoProduto>();
  const chaveReal = await resolverProdutoCorPorCod(cods);
  if (chaveReal.size === 0) return resultado;

  const produtoCors = [...new Set([...chaveReal.values()].map((v) => chaveProdutoCor(v.produto, v.cor)))];
  const linhas = await prisma.classificacaoProduto.findMany({ where: { produtoCor: { in: produtoCors } } });
  const porProdutoCor = new Map(linhas.map((l) => [l.produtoCor, l]));

  for (const [cod, info] of chaveReal) {
    const linha = porProdutoCor.get(chaveProdutoCor(info.produto, info.cor));
    if (linha) resultado.set(cod, linha);
  }
  return resultado;
}

// Expande cada linha de ClassificacaoProduto (1 por produto+cor) nos cods REAIS que ela cobre —
// ver comentário de resolverCodsPorProdutoCor. Usado por getRecomendacoesBestSeller/Drop, que
// precisam de 1 item por cod (cada tamanho tem estoque/venda próprios).
async function expandirClassificacoesParaCods<T extends { produto: string; cor: string }>(
  classificacoes: T[]
): Promise<{ classificacao: T; cod: string }[]> {
  if (classificacoes.length === 0) return [];
  const produtos = [...new Set(classificacoes.map((c) => c.produto))];
  const codsPorProdutoCor = await resolverCodsPorProdutoCor(produtos);
  const resultado: { classificacao: T; cod: string }[] = [];
  for (const c of classificacoes) {
    const cods = codsPorProdutoCor.get(chaveProdutoCor(c.produto, c.cor)) ?? new Set<string>();
    for (const cod of cods) resultado.push({ classificacao: c, cod });
  }
  return resultado;
}

// ---------------------------------------------------------------------------
// PONTE — classificação (por produto+cor) → produto (grupo::produto, grão do Mapa de Compras)
// ---------------------------------------------------------------------------
// ClassificacaoProduto é por produto+cor desde 2026-11-19 (antes era por `cod`, SKU/grade
// completo), mas a matriz do Mapa de Compras é agregada por nome de produto (grupo::produto,
// mesmo grão de getMapaDeComprasDetalhado). A esmagadora maioria dos produtos tem um único
// tipoCompra entre suas cores, mas cores DIFERENTES do mesmo produto PODEM ter sido classificadas
// diferente DE PROPÓSITO (pedido explícito do Rodrigo) — esta ponte decide qual tipo representa o
// produto como um todo nessa visão mais agregada.

// ---------------------------------------------------------------------------
// IDENTIDADE "BEST SELLER" — fonte única (correção 2026-11-25, auditoria pós-incidente)
// ---------------------------------------------------------------------------
// A correção de 2026-11-23 (ver comentário de getRecomendacoesBestSeller mais abaixo) trocou a
// fonte de identidade Best Seller de ClassificacaoProduto.tipoCompra pra StockSnapshot.colecao
// === COLECAO_BEST_SELLER, mas só dentro desta função — distribuicao-estoque.ts,
// planejamento-estoque.ts, planejamento-distribuicao.ts e a matriz do Mapa de Compras
// (matriz-helpers.ts) continuaram lendo só ClassificacaoProduto.tipoCompra, cada um com sua
// própria leitura implícita de "o que é Best Seller". Resultado real (incidente de 2026-11-25): um
// produto Best Seller de verdade (por coleção, sem linha em ClassificacaoProduto) aparecia certo
// num painel e invisível/"sem classificação" em outro, na mesma tela do mesmo Rodrigo.
//
// Regra de precedência ÚNICA, usada por TODOS os lugares que precisam saber se um cod é Best
// Seller (reaproveitar esta função, nunca duplicar a regra): classificação manual explícita em
// ClassificacaoProduto.tipoCompra, quando existe, SOBRESCREVE a inferência automática — é a
// decisão humana mais recente (pode até ser DROP numa coleção chamada BESTSELLER, caso raro mas
// intencional se alguém reclassificou). Na ausência de linha em ClassificacaoProduto pra aquele
// cod, colecao === COLECAO_BEST_SELLER já basta pra tratar como Best Seller — nunca depende de
// cadastro manual pra existir. DROP nunca é inferido por colecao (não existe "coleção = Drop"
// genérica, só a ausência de BESTSELLER).
export function resolverTipoCompraEfetivo(
  tipoCompraManual: TipoCompraProduto | null | undefined,
  colecao: string | null | undefined
): TipoCompraProduto | null {
  if (tipoCompraManual != null) return tipoCompraManual;
  return colecao === COLECAO_BEST_SELLER ? TipoCompraProduto.BEST_SELLER : null;
}

export type ClassificacaoComReceita = { tipoCompra: TipoCompraProduto; receita: number };

// Pura, testável sem banco. Empate exato de receita (incluindo 0-0, produto sem venda ainda) cai
// pra BEST_SELLER de propósito: tratar um produto como recorrente é reversível (só reclassificar),
// enquanto tratar como Drop bloqueia recompra automática (calcularSugestaoDrop) mesmo sem
// evidência de que essa é a intenção comercial — o lado mais conservador em caso de dúvida.
export function resolverTipoCompraProduto(
  classificacoes: ClassificacaoComReceita[]
): { tipoCompra: TipoCompraProduto; divergente: boolean } {
  if (classificacoes.length === 0) {
    throw new Error("resolverTipoCompraProduto chamado sem nenhuma classificação");
  }
  const tipos = new Set(classificacoes.map((c) => c.tipoCompra));
  if (tipos.size === 1) {
    return { tipoCompra: classificacoes[0].tipoCompra, divergente: false };
  }
  const receitaPorTipo = new Map<TipoCompraProduto, number>();
  for (const c of classificacoes) {
    receitaPorTipo.set(c.tipoCompra, (receitaPorTipo.get(c.tipoCompra) ?? 0) + c.receita);
  }
  const receitaBS = receitaPorTipo.get(TipoCompraProduto.BEST_SELLER) ?? 0;
  const receitaDrop = receitaPorTipo.get(TipoCompraProduto.DROP) ?? 0;
  return {
    tipoCompra: receitaDrop > receitaBS ? TipoCompraProduto.DROP : TipoCompraProduto.BEST_SELLER,
    divergente: true,
  };
}

export type ClassificacaoPorProdutoEntry = {
  tipoCompra: TipoCompraProduto;
  // true = as CORES sob esse nome de produto têm tipoCompra diferente entre si (ex: azul Best
  // Seller, verde Drop) — desde 2026-11-19 isso é um cenário LEGÍTIMO (pedido do Rodrigo), não
  // mais um sinal de inconsistência de dado. A UI continua avisando (é informação real útil pra
  // quem está vendo o produto agregado), só a interpretação mudou — ver label em
  // mapa-compras-grid.tsx.
  divergente: boolean;
  cods: string[];
};

// Monta o Map grupo::produto -> classificação resolvida. Produto cujas cores não têm NENHUMA
// linha em ClassificacaoProduto não entra no Map (continua caindo na fila de revisão — ver
// getFilaRevisaoClassificacao — comportamento já existente, sem mudança).
export async function getClassificacaoPorProduto(): Promise<Map<string, ClassificacaoPorProdutoEntry>> {
  const classificados = await prisma.classificacaoProduto.findMany({
    select: { produto: true, cor: true, grupo: true, tipoCompra: true },
  });
  if (classificados.length === 0) return new Map();

  // Cods reais de cada produto+cor classificado — ClassificacaoProduto não guarda mais `cod`
  // (ver comentário do schema), então os cods vêm sempre de Sale/StockSnapshot.
  const produtosDistintos = [...new Set(classificados.map((c) => c.produto))];
  const codsPorProdutoCor = await resolverCodsPorProdutoCor(produtosDistintos);

  const todosCods = [...new Set([...codsPorProdutoCor.values()].flatMap((s) => [...s]))];
  const receitaRows = await prisma.sale.groupBy({
    by: ["cod"],
    where: { status: { not: "Cancelada" }, cod: { in: todosCods } },
    _sum: { valorTotalLiquido: true },
  });
  const receitaPorCod = new Map(receitaRows.map((r) => [r.cod, r._sum.valorTotalLiquido ?? 0]));

  const porProduto = new Map<string, ClassificacaoComReceita[]>();
  const codsPorProduto = new Map<string, Set<string>>();
  for (const c of classificados) {
    const key = `${c.grupo}::${c.produto}`;
    const codsDaCor = [...(codsPorProdutoCor.get(chaveProdutoCor(c.produto, c.cor)) ?? [])];
    const receita = codsDaCor.reduce((s, cod) => s + (receitaPorCod.get(cod) ?? 0), 0);

    const arr = porProduto.get(key) ?? [];
    arr.push({ tipoCompra: c.tipoCompra, receita });
    porProduto.set(key, arr);

    const setCods = codsPorProduto.get(key) ?? new Set<string>();
    for (const cod of codsDaCor) setCods.add(cod);
    codsPorProduto.set(key, setCods);
  }

  const resultado = new Map<string, ClassificacaoPorProdutoEntry>();
  for (const [key, entradas] of porProduto) {
    const { tipoCompra, divergente } = resolverTipoCompraProduto(entradas);
    resultado.set(key, { tipoCompra, divergente, cods: [...(codsPorProduto.get(key) ?? [])] });
  }
  return resultado;
}

// ---------------------------------------------------------------------------
// CAMADA DE DADOS — classificação (cadastro, fila de revisão, histórico)
// ---------------------------------------------------------------------------

export type ClassificacaoInput = {
  // `cor` é SEMPRE resolvida pelo chamador a partir de Sale/StockSnapshot (nunca digitada à mão
  // nem vinda direto do formulário) — ver classificarProdutoAction/classificarProdutoEmLoteAction.
  produto: string;
  cor: string;
  grupo: string;
  colecao?: string | null;
  tipoCompra: TipoCompraProduto;
  statusComercial: StatusComercialProduto;
  possibilidadeReposicao: PossibilidadeReposicao;
  dataLancamento?: Date | null;
  dataEncerramentoPrevista?: Date | null;
  orcamentoDrop?: number | null;
  observacoes?: string | null;
};

const CAMPOS_HISTORICO: (keyof ClassificacaoInput)[] = [
  "produto",
  "grupo",
  "colecao",
  "tipoCompra",
  "statusComercial",
  "possibilidadeReposicao",
  "dataLancamento",
  "dataEncerramentoPrevista",
  "orcamentoDrop",
  "observacoes",
];

function valorParaHistorico(v: unknown): string | null {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

// Cria ou atualiza a classificação de um produto+cor, registrando em ClassificacaoProdutoHistorico
// só os campos que de fato mudaram (seção 2: "histórico de alterações quando viável") — inclui a
// reclassificação Drop↔Best Seller, cenário de teste explícito (seção 11). A chave de upsert é
// `produtoCor` (derivada de produto+cor, grão desde 2026-11-19) — nunca `cod`.
//
// Decisão do Rodrigo (2026-11-19): dataLancamento passa a ser obrigatória daqui pra frente, mas
// só para CLASSIFICAÇÃO NOVA — hoje só ~0,04% dos ~2681 cods já classificados têm essa data, e a
// decisão foi instituir o preenchimento sistemático sem retroagir. Por isso a trava abaixo olha
// só pra `existente` (se já havia linha em ClassificacaoProduto pra este produto+cor): editar/
// reclassificar uma cor que já existia NUNCA é bloqueada por este campo, mesmo que a edição nunca
// tenha tido dataLancamento preenchida. Esta é a validação de servidor (não confia só no
// formulário) — quem chama (classificacao-actions.ts) ainda valida no form/action antes de chegar
// aqui.
export async function upsertClassificacaoProduto(input: ClassificacaoInput, alteradoPor?: string) {
  const produtoCor = chaveProdutoCor(input.produto, input.cor);
  const existente = await prisma.classificacaoProduto.findUnique({ where: { produtoCor } });

  if (!existente && !input.dataLancamento) {
    throw new Error("Data de lançamento é obrigatória para novas classificações.");
  }

  const salvo = await prisma.classificacaoProduto.upsert({
    where: { produtoCor },
    create: {
      produto: input.produto,
      cor: input.cor,
      produtoCor,
      grupo: input.grupo,
      colecao: input.colecao ?? null,
      tipoCompra: input.tipoCompra,
      statusComercial: input.statusComercial,
      possibilidadeReposicao: input.possibilidadeReposicao,
      dataLancamento: input.dataLancamento ?? null,
      dataEncerramentoPrevista: input.dataEncerramentoPrevista ?? null,
      orcamentoDrop: input.orcamentoDrop ?? null,
      observacoes: input.observacoes ?? null,
    },
    update: {
      produto: input.produto,
      grupo: input.grupo,
      colecao: input.colecao ?? null,
      tipoCompra: input.tipoCompra,
      statusComercial: input.statusComercial,
      possibilidadeReposicao: input.possibilidadeReposicao,
      // Achado 2 da auditoria pós-incidente de 2026-11-25: dataLancamento NUNCA é apagada por um
      // form vazio. classificarProdutoEmLoteAction só exige a data pra cod NOVO (ver comentário
      // acima) — numa reclassificação em lote de um produto que já existia, o campo chega vazio
      // (null) de propósito, e sem este fallback o upsert sobrescrevia silenciosamente o
      // dataLancamento REAL já cadastrado com null pra TODOS os cods do lote. Só grava um valor
      // novo quando o form de fato informou um (input.dataLancamento != null) — senão preserva o
      // que já estava salvo.
      dataLancamento: input.dataLancamento ?? existente?.dataLancamento ?? null,
      dataEncerramentoPrevista: input.dataEncerramentoPrevista ?? null,
      orcamentoDrop: input.orcamentoDrop ?? null,
      observacoes: input.observacoes ?? null,
    },
  });

  if (existente) {
    const diffs: { campo: string; valorAnterior: string | null; valorNovo: string | null }[] = [];
    for (const campo of CAMPOS_HISTORICO) {
      const antes = valorParaHistorico((existente as unknown as Record<string, unknown>)[campo]);
      const depois = valorParaHistorico((input as unknown as Record<string, unknown>)[campo] ?? null);
      if (antes !== depois) diffs.push({ campo, valorAnterior: antes, valorNovo: depois });
    }
    if (diffs.length > 0) {
      await prisma.classificacaoProdutoHistorico.createMany({
        data: diffs.map((d) => ({
          classificacaoId: salvo.id,
          campo: d.campo,
          valorAnterior: d.valorAnterior,
          valorNovo: d.valorNovo,
          alteradoPor: alteradoPor ?? null,
        })),
      });
    }
  }

  return salvo;
}

// Resolve a classificação aplicável a UM cod (resolve cor por fora, nunca confia em cor vinda de
// quem chama). Sem base real (cod não existe em Sale/StockSnapshot) -> null, igual a "não há como
// saber", nunca um palpite.
export async function getClassificacaoProduto(cod: string) {
  const mapa = await getClassificacaoPorCods([cod]);
  return mapa.get(cod) ?? null;
}

export async function getHistoricoClassificacao(cod: string) {
  const c = await getClassificacaoProduto(cod);
  if (!c) return [];
  return prisma.classificacaoProdutoHistorico.findMany({
    where: { classificacaoId: c.id },
    orderBy: { alteradoEm: "desc" },
  });
}

// Fila de revisão (seção 3: "Produtos com classificação desconhecida devem aparecer em uma fila
// de revisão, sem serem automaticamente tratados como Best Seller ou Drop") — produtos cujo
// produto+cor NÃO tem NENHUMA linha em ClassificacaoProduto ainda. Continua retornando 1 item por
// COD (não por produto+cor): é a fila que alimenta o formulário individual
// (ClassificarProdutoForm) — classificar UM cod aqui classifica automaticamente todos os outros
// tamanhos da mesma cor (efeito do novo grão), que somem da fila na visita seguinte.
export async function getFilaRevisaoClassificacao(limite = 200) {
  const [produtosComVenda, produtosComEstoque, classificados] = await Promise.all([
    prisma.sale.findMany({
      where: { status: { not: "Cancelada" } },
      distinct: ["cod"],
      select: { cod: true, produto: true, grupo: true, colecao: true, cor: true },
      take: 5000,
      orderBy: { saleDate: "desc" },
    }),
    prisma.stockSnapshot.findMany({
      where: { quantidadeDisponivel: { gt: 0 } },
      distinct: ["cod"],
      select: { cod: true, produto: true, grupo: true, colecao: true, cor: true },
      take: 5000,
    }),
    prisma.classificacaoProduto.findMany({ select: { produtoCor: true } }),
  ]);

  const classificadosSet = new Set(classificados.map((c) => c.produtoCor));
  const porCod = new Map<string, { cod: string; produto: string; grupo: string; colecao: string | null }>();
  for (const p of [...produtosComVenda, ...produtosComEstoque]) {
    if (classificadosSet.has(chaveProdutoCor(p.produto, p.cor)) || porCod.has(p.cod)) continue;
    porCod.set(p.cod, { cod: p.cod, produto: p.produto, grupo: p.grupo, colecao: p.colecao });
  }

  return [...porCod.values()].slice(0, limite);
}

// ---------------------------------------------------------------------------
// CAMADA DE DADOS — montagem do input real a partir de Sale/StockSnapshot/ProductionOrder
// ---------------------------------------------------------------------------

const HORIZONTE_PADRAO_DIAS = 30;
const JANELA_VELOCIDADE_VENDA_DIAS = 56; // mesma janela de 8 semanas já usada em getReplenishmentPorVendas

// Filtro comum às três visões de dado (Best Seller, Drop, consolidada) — grupo/coleção/status
// espelham os filtros pedidos na seção 8 ("Inclua filtros por grupo, coleção, status comercial e
// horizonte de planejamento"). horizonteDiasOverride existe só pra SIMULAÇÃO (seção 9): quando
// informado, substitui o horizonte derivado de CoberturaMeta sem gravar nada no banco — a tela
// manda esse valor via query string, não via action.
export type ComprasFiltro = {
  grupoIn?: string[];
  colecaoIn?: string[];
  statusComercialIn?: StatusComercialProduto[];
  horizonteDiasOverride?: number;
};

// Opções reais pros filtros da tela — vêm de ClassificacaoProduto (não de Sale/StockSnapshot,
// que não têm o conceito de "status comercial"), então só existem grupo/coleção/status de
// produtos JÁ classificados. Produto na fila de revisão não aparece aqui de propósito.
export async function getClassificacaoFilterOptions() {
  const rows = await prisma.classificacaoProduto.findMany({
    select: { grupo: true, colecao: true, statusComercial: true },
  });
  const grupos = new Set<string>();
  const colecoes = new Set<string>();
  const statusComercialEmUso = new Set<StatusComercialProduto>();
  for (const r of rows) {
    grupos.add(r.grupo);
    if (r.colecao) colecoes.add(r.colecao);
    statusComercialEmUso.add(r.statusComercial);
  }
  return {
    grupos: [...grupos].sort((a, b) => a.localeCompare(b, "pt-BR")),
    colecoes: [...colecoes].sort((a, b) => a.localeCompare(b, "pt-BR")),
    statusComercialEmUso: [...statusComercialEmUso],
  };
}

// Exportada (só visibilidade — zero mudança de lógica) pra ser reaproveitada por
// src/lib/metrics/estoque-minimo-empresarial.ts: é a query segura de velocidade de venda por
// cod (soma Sale de TODAS as lojas, sem risco de dupla contagem via vendasEfetivasCdSite).
export async function getVendaMediaDiariaPorCod(cods: string[]): Promise<Map<string, { mediaDiaria: number; diasComDado: number }>> {
  if (cods.length === 0) return new Map();
  const to = new Date();
  const from = new Date(to.getTime() - JANELA_VELOCIDADE_VENDA_DIAS * 86_400_000);

  const [vendasRecentes, devolucaoRecente, primeiraVenda] = await Promise.all([
    prisma.sale.groupBy({
      by: ["cod"],
      where: { status: { not: "Cancelada" }, cod: { in: cods }, saleDate: { gte: from, lte: to } },
      _sum: { quantidade: true },
    }),
    // Líquida de devolução na MESMA janela/filtro da venda (achado 1, auditoria 2026-11-26: esta
    // função alimenta Best Seller, Drop E estoque-minimo-manual.ts via getVendaMediaDiariaPorCod —
    // sem isso, a velocidade de venda usada pros 3 era sempre bruta, inflando quantidade sugerida
    // de compra e nível de alerta de estoque mínimo). Math.max(0, ...) abaixo porque devolução de
    // uma venda fora da janela pode, em teoria, superar a venda DENTRO da janela.
    prisma.return.groupBy({
      by: ["cod"],
      where: { status: { not: "Cancelada" }, cod: { in: cods }, returnDate: { gte: from, lte: to } },
      _sum: { quantidade: true },
    }),
    prisma.sale.groupBy({
      by: ["cod"],
      where: { status: { not: "Cancelada" }, cod: { in: cods } },
      _min: { saleDate: true },
    }),
  ]);

  const vendasByCod = new Map(vendasRecentes.map((v) => [v.cod, v._sum.quantidade ?? 0]));
  const devolucaoByCod = new Map(devolucaoRecente.map((d) => [d.cod, d._sum.quantidade ?? 0]));
  const primeiraVendaByCod = new Map(primeiraVenda.map((v) => [v.cod, v._min.saleDate]));

  const resultado = new Map<string, { mediaDiaria: number; diasComDado: number }>();
  for (const cod of cods) {
    const primeira = primeiraVendaByCod.get(cod);
    const diasDesdePrimeira = primeira ? Math.floor((to.getTime() - primeira.getTime()) / 86_400_000) : 0;
    const diasComDado = Math.min(diasDesdePrimeira, JANELA_VELOCIDADE_VENDA_DIAS);
    const totalVendido = Math.max(0, (vendasByCod.get(cod) ?? 0) - (devolucaoByCod.get(cod) ?? 0));
    resultado.set(cod, {
      mediaDiaria: diasComDado > 0 ? totalVendido / diasComDado : 0,
      diasComDado,
    });
  }
  return resultado;
}

// Pedidos em aberto / recebimentos previstos a partir de ProductionOrder — TVB produz
// internamente, não compra pronto de terceiro na maioria dos grupos (ver comentário em
// getStockVsSales), então "pedido em aberto" = ordem de produção sem dataFinalizacaoProducao
// ainda. IMPORTANTE (pendência real, ver relatório final item 4/5): o schema não tem campo de
// "data PREVISTA de finalização", só dataEntradaCelula (quando entrou na célula) e
// dataFinalizacaoProducao (quando terminou, null enquanto aberta) — por isso todo recebimento
// vindo daqui entra como confiavel=false até a TVB cadastrar uma previsão real. Sem isso, o motor
// de Best Seller nunca teria uma data pra comparar com o horizonte.
export async function getPedidosEmAbertoPorCod(cods: string[]): Promise<Map<string, RecebimentoPrevisto[]>> {
  if (cods.length === 0) return new Map();
  const rows = await prisma.productionOrder.groupBy({
    by: ["cod"],
    where: { cod: { in: cods }, dataFinalizacaoProducao: null },
    _sum: { quantidade: true },
  });
  const map = new Map<string, RecebimentoPrevisto[]>();
  for (const r of rows) {
    const qtd = r._sum.quantidade ?? 0;
    if (qtd > 0) {
      map.set(r.cod, [{ quantidade: qtd, dataPrevista: null, confiavel: false, origem: "Ordem de produção em aberto" }]);
    }
  }
  return map;
}

// "Quantidade comprada/produzida original" do Drop (seção 5 do pedido: sell-through =
// vendido/comprado) — ProductionOrder.quantidadeOriginal já é dado real (populado pela sync desde
// 2026-08), só não estava ligado aqui (achado da auditoria de 2026-10-30: o campo era hardcoded
// como 0 em getRecomendacoesDrop, com comentário dizendo que o dado "não existe" — existe).
// Soma TODO o histórico de produção do cod (sem filtro de dataFinalizacaoProducao), diferente de
// getPedidosEmAbertoPorCod (que só quer o que ainda está em aberto).
async function getQuantidadeOriginalProduzidaPorCod(cods: string[]): Promise<Map<string, number>> {
  if (cods.length === 0) return new Map();
  const rows = await prisma.productionOrder.groupBy({
    by: ["cod"],
    where: { cod: { in: cods } },
    _sum: { quantidadeOriginal: true },
  });
  return new Map(rows.map((r) => [r.cod, r._sum.quantidadeOriginal ?? 0]));
}

// Custo unitário médio por cod a partir de StockSnapshot.valorCusto (mesmo campo que
// getEstoqueAtual já usa pro valor de estoque) — é o único custo por SKU que o Radar já tem;
// sem isso, "valor estimado da compra"/"verba sugerida" (seções 4, 5, 6 e 7) ficaria sempre nulo.
// Average, não o mais recente: valorCusto varia por loja/sync, e aqui queremos uma estimativa
// única por produto, não por linha de estoque. null quando nenhuma loja tem custo cadastrado pra
// aquele cod — propagado como pendência (ver avisos/premissas de quem consome).
async function getCustoUnitarioPorCod(cods: string[]): Promise<Map<string, number | null>> {
  const map = new Map<string, number | null>();
  if (cods.length === 0) return map;
  for (const cod of cods) map.set(cod, null);
  const rows = await prisma.stockSnapshot.groupBy({
    by: ["cod"],
    where: { cod: { in: cods }, valorCusto: { not: null } },
    _avg: { valorCusto: true },
  });
  for (const r of rows) map.set(r.cod, r._avg.valorCusto ?? null);
  return map;
}

export type RecomendacaoBestSellerPorProduto = SugestaoBestSeller & {
  produto: string;
  cod: string;
};

// Monta o input real e calcula a sugestão de compra Best Seller por produto (seção 4 e 6: visão
// por produto, agregável por grupo). Só considera produtos já classificados como BEST_SELLER em
// ClassificacaoProduto — produto na fila de revisão não entra aqui (pedido explícito: nunca tratar
// desconhecido como Best Seller).
// ---------------------------------------------------------------------------
// CORREÇÃO DE FONTE (2026-11-23, Reformulação do Planejamento de Estoque — achado de revisão do
// PR #119, antes do merge): esta função filtrava por ClassificacaoProduto.tipoCompra=BEST_SELLER.
// Achado real: esse campo tem cobertura quase nula (0 cods classificados BEST_SELLER no dev hoje;
// 2 de 2.681 em produção em 2026-11-18, por amostragem da auditoria §2) — o processo de
// classificação manual NUNCA foi operacionalizado de verdade. O Rodrigo já havia corrigido esse
// EXATO problema pro painel novo da Zona 1 (reposicao-bestseller-consolidada.ts, 2026-11-23):
// usar `colecao === "BESTSELLER"` em StockSnapshot (dado sincronizado do DAPIC, 329 cods/46
// produtos reais hoje), não ClassificacaoProduto. Esta função ficou de fora daquela correção na
// primeira versão deste PR — sem isso, um produto Best Seller de verdade (por coleção) aparecia
// certo no painel da Zona 1 mas SEM nenhuma recomendação Best Seller na Aba 4/Mapa de Compras do
// MESMO produto, porque ClassificacaoProduto não tem linha pra ele. Corrigido aqui pra usar a
// MESMA fonte (COLECAO_BEST_SELLER), reaproveitada de reposicao-bestseller-consolidada.ts — nunca
// uma segunda constante com o mesmo valor.
//
// O CÁLCULO (calcularSugestaoBestSeller) não muda nada: nenhum dos seus parâmetros vem de
// ClassificacaoProduto — estoqueSegurancaUnidades/leadTimeDias vêm de CoberturaMeta POR GRUPO
// (não por SKU classificado), venda/estoque/custo vêm de Sale/StockSnapshot/ProductionOrder. Só a
// fonte de "quais cods entram no universo Best Seller" mudou.
//
// `colecaoIn`/`statusComercialIn` (ComprasFiltro) são campos de ClassificacaoProduto — não existem
// nesta fonte nova (StockSnapshot não tem "coleção sazonal"/"status comercial" nesse sentido; a
// própria "BESTSELLER" já é uma coleção fixa e evergreen, não uma entre várias). Em vez de
// silenciosamente ignorá-los, preservo o efeito prático que já existia antes desta correção:
// como as 2 linhas Best Seller que chegaram a existir em ClassificacaoProduto tinham
// `colecao: null`, qualquer filtro de `colecaoIn` com valor(es) específico(s) já excluía Best
// Seller do resultado (nenhum valor bate com null) — por isso, quando `colecaoIn` vem preenchido,
// esta função retorna [] (Best Seller nunca pertence a uma coleção sazonal específica). Sem
// `statusComercial` nesta fonte pra comparar, `statusComercialIn` preenchido também retorna []
// (nunca assume "ativo" por adivinhação quando o usuário pediu um filtro de status específico).
// ClassificacaoProduto continua existindo e sendo usada normalmente em tudo o mais (Drop, fila de
// revisão, histórico de decisão) — esta mudança é só a fonte de identidade do universo Best Seller.
export async function getRecomendacoesBestSeller(filters: ComprasFiltro = {}): Promise<RecomendacaoBestSellerPorProduto[]> {
  if ((filters.colecaoIn && filters.colecaoIn.length > 0) || (filters.statusComercialIn && filters.statusComercialIn.length > 0)) {
    return [];
  }

  const stockRows = await prisma.stockSnapshot.findMany({
    where: {
      colecao: COLECAO_BEST_SELLER,
      ...(filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {}),
    },
    distinct: ["cod"],
    select: { cod: true, produto: true, grupo: true },
  });
  if (stockRows.length === 0) return [];

  const cods = stockRows.map((c) => c.cod);
  const [velocidade, pedidosAberto, estoqueRows, coberturaMetas, custoPorCod] = await Promise.all([
    getVendaMediaDiariaPorCod(cods),
    getPedidosEmAbertoPorCod(cods),
    prisma.stockSnapshot.groupBy({ by: ["cod"], where: { cod: { in: cods } }, _sum: { quantidadeDisponivel: true } }),
    prisma.coberturaMeta.findMany(),
    getCustoUnitarioPorCod(cods),
  ]);

  const estoqueByCod = new Map(estoqueRows.map((e) => [e.cod, e._sum.quantidadeDisponivel ?? 0]));
  const metaByGrupo = new Map(coberturaMetas.map((m) => [m.grupo, m]));

  return stockRows.map(({ cod, ...c }) => {
    const meta = metaByGrupo.get(c.grupo);
    const horizonteCoberturaDias =
      filters.horizonteDiasOverride ?? (meta ? Math.round(meta.mesesCobertura * 30) : HORIZONTE_PADRAO_DIAS);
    const v = velocidade.get(cod) ?? { mediaDiaria: 0, diasComDado: 0 };
    const sugestao = calcularSugestaoBestSeller({
      cod,
      grupo: c.grupo,
      horizonteCoberturaDias,
      vendaMediaDiaria: v.mediaDiaria,
      diasHistoricoDisponivel: v.diasComDado,
      estoqueDisponivel: estoqueByCod.get(cod) ?? 0,
      estoqueSegurancaUnidades: meta?.estoqueSegurancaUnidades ?? null,
      leadTimeDias: meta?.leadTimeDias ?? null,
      recebimentosPrevistos: pedidosAberto.get(cod) ?? [],
      custoUnitario: custoPorCod.get(cod) ?? null,
    });
    return { ...sugestao, produto: c.produto, cod };
  });
}

export type RecomendacaoDropPorProduto = SugestaoDrop & {
  produto: string;
  cod: string;
  diasRestantesJanela: number;
};

// Monta o input real e calcula a sugestão/risco de Drop por produto classificado como DROP.
// diasRestantesJanela vem de dataEncerramentoPrevista quando cadastrada; sem data, não há como
// saber quanto falta de janela — fica null e a função pura recebe 0 (sem previsão futura), com
// aviso explícito (não assume janela infinita nem fecha arbitrariamente).
//
// DELIBERADAMENTE NÃO movido pra `colecao` como getRecomendacoesBestSeller acima (2026-11-23,
// revisão do PR #119): diferente de Best Seller (1 coleção fixa "BESTSELLER"), um Drop precisa de
// `dataLancamento`, `dataEncerramentoPrevista`, `possibilidadeReposicao` e `orcamentoDrop` —
// campos genuinamente manuais que só existem em ClassificacaoProduto, sem equivalente em
// StockSnapshot/Sale (não existe "data de encerramento previsto" sincronizada do DAPIC). Trocar a
// fonte aqui faria a função perder a única informação que permite calcular janela comercial
// restante e risco de ruptura/sobra do Drop — não é um caso de "dado mais confiável disponível em
// outro lugar", é dado que SÓ existe aqui. A mesma baixa cobertura de classificação (achado da
// auditoria §2) continua sendo uma limitação real do Drop (poucos Drops classificados = poucas
// recomendações de Drop calculáveis) — mas a correção correta pra isso é operacionalizar o
// cadastro de ClassificacaoProduto pra Drop (fora do escopo desta reformulação), não trocar a
// fonte por uma que não tem o dado necessário.
export async function getRecomendacoesDrop(filters: ComprasFiltro = {}): Promise<RecomendacaoDropPorProduto[]> {
  const classificados = await prisma.classificacaoProduto.findMany({
    where: {
      tipoCompra: TipoCompraProduto.DROP,
      ...(filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {}),
      ...(filters.colecaoIn ? { colecao: { in: filters.colecaoIn } } : {}),
      ...(filters.statusComercialIn ? { statusComercial: { in: filters.statusComercialIn } } : {}),
    },
  });
  if (classificados.length === 0) return [];

  // Mesma expansão produto+cor -> cods reais de getRecomendacoesBestSeller (ver comentário lá) —
  // classificados vem de ClassificacaoProduto (grão produto+cor desde 2026-11-19), e o motor de
  // sugestão de Drop calcula por SKU individual.
  const expandido = await expandirClassificacoesParaCods(classificados);
  if (expandido.length === 0) return [];

  const cods = expandido.map((e) => e.cod);
  const [velocidade, pedidosAberto, estoqueRows, vendasAcumuladasRows, devolucaoAcumuladaRows, custoPorCod, quantidadeOriginalPorCod] = await Promise.all([
    getVendaMediaDiariaPorCod(cods),
    getPedidosEmAbertoPorCod(cods),
    prisma.stockSnapshot.groupBy({ by: ["cod"], where: { cod: { in: cods } }, _sum: { quantidadeDisponivel: true } }),
    prisma.sale.groupBy({ by: ["cod"], where: { status: { not: "Cancelada" }, cod: { in: cods } }, _sum: { quantidade: true } }),
    // Líquida de devolução pro mesmo acumulado (achado 1, auditoria 2026-11-26) — vendasAcumuladas
    // alimenta sell-through (vendido/comprado) do Drop; sem isso, devolução inflava o sell-through
    // reportado e, por tabela, o risco de sobra calculado em cima dele.
    prisma.return.groupBy({ by: ["cod"], where: { status: { not: "Cancelada" }, cod: { in: cods } }, _sum: { quantidade: true } }),
    getCustoUnitarioPorCod(cods),
    getQuantidadeOriginalProduzidaPorCod(cods),
  ]);

  const estoqueByCod = new Map(estoqueRows.map((e) => [e.cod, e._sum.quantidadeDisponivel ?? 0]));
  const devolucaoAcumuladaByCod = new Map(devolucaoAcumuladaRows.map((d) => [d.cod, d._sum.quantidade ?? 0]));
  const vendasAcumuladasByCod = new Map(
    vendasAcumuladasRows.map((v) => [v.cod, Math.max(0, (v._sum.quantidade ?? 0) - (devolucaoAcumuladaByCod.get(v.cod) ?? 0))])
  );
  const hoje = new Date();

  return expandido.map(({ classificacao: c, cod }) => {
    const v = velocidade.get(cod) ?? { mediaDiaria: 0, diasComDado: 0 };
    const diasDesdeLancamento = c.dataLancamento
      ? Math.floor((hoje.getTime() - c.dataLancamento.getTime()) / 86_400_000)
      : null;
    const diasRestantesJanela = c.dataEncerramentoPrevista
      ? Math.max(Math.floor((c.dataEncerramentoPrevista.getTime() - hoje.getTime()) / 86_400_000), 0)
      : 0;

    const sugestao = calcularSugestaoDrop({
      cod,
      colecao: c.colecao ?? c.produto,
      grupo: c.grupo,
      possibilidadeReposicao: c.possibilidadeReposicao,
      quantidadeCompradaOriginal: quantidadeOriginalPorCod.get(cod) ?? 0,
      estoqueDisponivel: estoqueByCod.get(cod) ?? 0,
      vendasAcumuladas: vendasAcumuladasByCod.get(cod) ?? 0,
      velocidadeVendaDiaria: v.mediaDiaria,
      custoUnitario: custoPorCod.get(cod) ?? null,
      diasDesdeLancamento,
      diasRestantesJanela,
      orcamentoDisponivelDrop: c.orcamentoDrop,
      pedidosEmAberto: pedidosAberto.get(cod) ?? [],
    });
    if (!c.dataEncerramentoPrevista) {
      sugestao.avisos.unshift("Sem data prevista de encerramento cadastrada para este Drop — janela comercial restante assumida como 0 (tratar faltante/excedente abaixo como indicativo, não final).");
    }
    // Mesma régua de "ciclo ativo" já usada em planejamento-distribuicao.ts (dropEmCicloAtivo):
    // um Drop DESCONTINUADO/EM_ENCERRAMENTO (ou com janela já fechada) nunca deve receber
    // sugestão de compra positiva, mesmo que a conta de faltante/orçamento calculada por
    // calcularSugestaoDrop (que não conhece statusComercial) tenha chegado a um número > 0.
    if (!dropEmCicloAtivo({ statusComercial: c.statusComercial, dataEncerramentoPrevista: c.dataEncerramentoPrevista })) {
      sugestao.quantidadeSugerida = null;
      sugestao.valorEstimado = null;
      sugestao.avisos.unshift("Drop fora de ciclo ativo (descontinuado/em encerramento) — sem sugestão de compra.");
    }
    return { ...sugestao, produto: c.produto, cod, diasRestantesJanela };
  });
}

// ---------------------------------------------------------------------------
// VISÃO POR GRUPO E CONSOLIDADA COM ORÇAMENTO (seções 6 e 7 do pedido)
// ---------------------------------------------------------------------------

export type IndicadorCobertura = "excesso" | "insuficiencia" | "equilibrio";

// Margem antes de marcar "excesso"/"insuficiência" em vez de "equilíbrio" — mesmo raciocínio da
// margem de risco de sobra do Drop (MARGEM_RISCO_SOBRA_DROP): evita alarme por uma folga/aperto
// pequeno e normal de operação. estoque/demanda > 1.3 = excesso; < 0.9 = insuficiência.
const MARGEM_EXCESSO = 1.3;
const MARGEM_INSUFICIENCIA = 0.9;

export type LinhaConsolidadaGrupo = {
  grupo: string;
  bestSeller: {
    estoqueAtual: number;
    demandaPrevista: number;
    coberturaDias: number | null;
    quantidadeSugerida: number;
    valorEstimado: number;
    // Capital imobilizado (soma de valorEstoqueAtual dos cods deste grupo com custo conhecido —
    // nunca trata custo ausente como 0, ver semCustoCount).
    capitalImobilizado: number;
    semCustoCount: number;
  };
  drop: {
    estoqueAtual: number;
    demandaPrevista: number;
    quantidadeSugerida: number;
    valorEstimado: number;
    riscoRupturaCount: number;
    riscoSobraCount: number;
    capitalImobilizado: number;
    semCustoCount: number;
  };
  quantidadeSugeridaTotal: number;
  valorEstimadoTotal: number;
  capitalImobilizadoTotal: number;
  // % desse grupo dentro da VERBA SUGERIDA TOTAL (soma de todos os grupos) — não do orçamento
  // configurado, que pode nem existir. "Participação no orçamento total" do pedido (seção 6) é
  // lido aqui como "participação no total de verba que a recomendação está sugerindo gastar".
  participacaoVerbaSugeridaPct: number | null;
  diferencaDemandaEstoque: number;
  indicador: IndicadorCobertura;
};

export type VisaoConsolidadaCompras = {
  horizonteDias: number;
  orcamentoTotalPlanejado: number | null;
  verbaSugeridaBestSeller: number;
  verbaSugeridaDrop: number;
  verbaSugeridaTotal: number;
  quantidadeTotalSugerida: number;
  // Capital imobilizado = valor (custo) do estoque ATUAL de Best Seller + Drop já classificados —
  // diferente de verbaSugeridaTotal (valor da COMPRA sugerida). skusSemCustoCount: quantos cods
  // entraram no cálculo de estoque mas não tinham custoUnitario resolvido (StockSnapshot.valorCusto
  // ausente) — nunca contado como R$0, sempre reportado separado (governança de dado, 2026-12).
  capitalImobilizadoTotal: number;
  skusSemCustoCount: number;
  // Painel de confiabilidade (missão "evolução completa", Pilar III/V, item #8 da matriz,
  // 2026-12): quantas recomendações (Best Seller + Drop) estão rodando com pelo menos 1 premissa
  // assumida (sem lead time/estoque de segurança cadastrado, histórico insuficiente, etc. — ver
  // avisos[] em cada SugestaoBestSeller/SugestaoDrop) — nunca escondido, pra não apresentar uma
  // sugestão como mais confiável do que ela de fato é.
  totalRecomendacoes: number;
  recomendacoesComAviso: number;
  porGrupo: LinhaConsolidadaGrupo[];
  itensPriorizados: ItemPriorizado[];
  produtosFilaRevisaoCount: number;
};

function indicadorPara(estoqueAtual: number, demandaPrevista: number): IndicadorCobertura {
  if (demandaPrevista <= 0) return estoqueAtual > 0 ? "excesso" : "equilibrio";
  const ratio = estoqueAtual / demandaPrevista;
  if (ratio > MARGEM_EXCESSO) return "excesso";
  if (ratio < MARGEM_INSUFICIENCIA) return "insuficiencia";
  return "equilibrio";
}

// Junta getRecomendacoesBestSeller + getRecomendacoesDrop, agrega por grupo (seção 6: "enxergar a
// necessidade de compra por grupo de produto, separando Best Seller e Drop") e prioriza o
// orçamento configurado (MapaComprasConfig.orcamentoTotalPlanejado) entre TODOS os itens com
// quantidade sugerida > 0 (seção 7). Não persiste nada — é a mesma leitura que alimenta a
// simulação (seção 9): a tela passa horizonteDiasOverride via query string, sem gravar nada até o
// usuário confirmar uma decisão individual (ver registrarDecisaoCompra).
export async function getVisaoConsolidadaCompras(filters: ComprasFiltro = {}): Promise<VisaoConsolidadaCompras> {
  const horizonteDias = filters.horizonteDiasOverride ?? HORIZONTE_PADRAO_DIAS;

  const [bsRows, dropRows, orcamentoTotalPlanejado, filaRevisao] = await Promise.all([
    getRecomendacoesBestSeller(filters),
    getRecomendacoesDrop(filters),
    getOrcamentoTotalPlanejado(),
    getFilaRevisaoClassificacao(2000),
  ]);

  const porGrupoMap = new Map<string, LinhaConsolidadaGrupo>();
  function grupoEntry(grupo: string): LinhaConsolidadaGrupo {
    let g = porGrupoMap.get(grupo);
    if (!g) {
      g = {
        grupo,
        bestSeller: { estoqueAtual: 0, demandaPrevista: 0, coberturaDias: null, quantidadeSugerida: 0, valorEstimado: 0, capitalImobilizado: 0, semCustoCount: 0 },
        drop: { estoqueAtual: 0, demandaPrevista: 0, quantidadeSugerida: 0, valorEstimado: 0, riscoRupturaCount: 0, riscoSobraCount: 0, capitalImobilizado: 0, semCustoCount: 0 },
        quantidadeSugeridaTotal: 0,
        valorEstimadoTotal: 0,
        capitalImobilizadoTotal: 0,
        participacaoVerbaSugeridaPct: null,
        diferencaDemandaEstoque: 0,
        indicador: "equilibrio",
      };
      porGrupoMap.set(grupo, g);
    }
    return g;
  }

  for (const r of bsRows) {
    const g = grupoEntry(r.grupo);
    g.bestSeller.estoqueAtual += r.estoqueDisponivelUtilizavel;
    g.bestSeller.demandaPrevista += r.demandaProjetadaHorizonte;
    g.bestSeller.quantidadeSugerida += r.quantidadeSugerida;
    g.bestSeller.valorEstimado += r.valorEstimado ?? 0;
    if (r.valorEstoqueAtual != null) g.bestSeller.capitalImobilizado += r.valorEstoqueAtual;
    else g.bestSeller.semCustoCount += 1;
  }
  for (const r of dropRows) {
    const g = grupoEntry(r.grupo);
    g.drop.estoqueAtual += r.estoqueDisponivel;
    g.drop.demandaPrevista += r.previsaoVendaAteFimJanela;
    g.drop.quantidadeSugerida += r.quantidadeSugerida ?? 0;
    g.drop.valorEstimado += r.valorEstimado ?? 0;
    if (r.valorEstoqueAtual != null) g.drop.capitalImobilizado += r.valorEstoqueAtual;
    else g.drop.semCustoCount += 1;
    if (r.riscoRuptura) g.drop.riscoRupturaCount += 1;
    if (r.riscoSobra) g.drop.riscoSobraCount += 1;
  }

  const verbaSugeridaBestSeller = bsRows.reduce((s, r) => s + (r.valorEstimado ?? 0), 0);
  const verbaSugeridaDrop = dropRows.reduce((s, r) => s + (r.valorEstimado ?? 0), 0);
  const verbaSugeridaTotal = verbaSugeridaBestSeller + verbaSugeridaDrop;
  const quantidadeTotalSugerida =
    bsRows.reduce((s, r) => s + r.quantidadeSugerida, 0) + dropRows.reduce((s, r) => s + (r.quantidadeSugerida ?? 0), 0);

  for (const g of porGrupoMap.values()) {
    g.quantidadeSugeridaTotal = g.bestSeller.quantidadeSugerida + g.drop.quantidadeSugerida;
    g.valorEstimadoTotal = g.bestSeller.valorEstimado + g.drop.valorEstimado;
    g.capitalImobilizadoTotal = g.bestSeller.capitalImobilizado + g.drop.capitalImobilizado;
    g.bestSeller.coberturaDias =
      g.bestSeller.demandaPrevista > 0 ? (g.bestSeller.estoqueAtual / g.bestSeller.demandaPrevista) * horizonteDias : null;
    const estoqueAtualTotal = g.bestSeller.estoqueAtual + g.drop.estoqueAtual;
    const demandaPrevistaTotal = g.bestSeller.demandaPrevista + g.drop.demandaPrevista;
    g.diferencaDemandaEstoque = demandaPrevistaTotal - estoqueAtualTotal;
    g.indicador = indicadorPara(estoqueAtualTotal, demandaPrevistaTotal);
    g.participacaoVerbaSugeridaPct = verbaSugeridaTotal > 0 ? (g.valorEstimadoTotal / verbaSugeridaTotal) * 100 : null;
  }

  const itensPriorizaveis: ItemPriorizavel[] = [];
  for (const r of bsRows) {
    if (r.quantidadeSugerida <= 0 || r.valorEstimado == null) continue;
    itensPriorizaveis.push({
      id: `bs:${r.cod}`,
      tipoCompra: TipoCompraProduto.BEST_SELLER,
      grupo: r.grupo,
      quantidadeSugerida: r.quantidadeSugerida,
      valorEstimado: r.valorEstimado,
      // Ruptura iminente = cobertura atual menor que 1 semana — regra simples e explícita (não é
      // um score), documentada aqui pra quem for ler o resultado, não só no código.
      riscoRuptura: r.coberturaAtualDias != null && r.coberturaAtualDias < 7,
      demandaComprovada: r.confiavel && r.demandaProjetadaHorizonte > 0,
      impactoComercial: r.valorEstimado,
    });
  }
  for (const r of dropRows) {
    if (!r.quantidadeSugerida || r.quantidadeSugerida <= 0 || r.valorEstimado == null) continue;
    itensPriorizaveis.push({
      id: `drop:${r.cod}`,
      tipoCompra: TipoCompraProduto.DROP,
      grupo: r.grupo,
      quantidadeSugerida: r.quantidadeSugerida,
      valorEstimado: r.valorEstimado,
      riscoRuptura: r.riscoRuptura,
      demandaComprovada: r.previsaoVendaAteFimJanela > 0,
      impactoComercial: r.valorEstimado,
      diasRestantesJanela: r.diasRestantesJanela,
    });
  }

  const itensPriorizados = priorizarOrcamentoCompras(itensPriorizaveis, orcamentoTotalPlanejado);

  const capitalImobilizadoTotal = [...porGrupoMap.values()].reduce((s, g) => s + g.capitalImobilizadoTotal, 0);
  const skusSemCustoCount = [...porGrupoMap.values()].reduce((s, g) => s + g.bestSeller.semCustoCount + g.drop.semCustoCount, 0);
  const totalRecomendacoes = bsRows.length + dropRows.length;
  const recomendacoesComAviso = bsRows.filter((r) => r.avisos.length > 0).length + dropRows.filter((r) => r.avisos.length > 0).length;

  return {
    horizonteDias,
    orcamentoTotalPlanejado,
    verbaSugeridaBestSeller,
    verbaSugeridaDrop,
    verbaSugeridaTotal,
    quantidadeTotalSugerida,
    capitalImobilizadoTotal,
    skusSemCustoCount,
    totalRecomendacoes,
    recomendacoesComAviso,
    porGrupo: [...porGrupoMap.values()].sort((a, b) => b.valorEstimadoTotal - a.valorEstimadoTotal),
    itensPriorizados,
    produtosFilaRevisaoCount: filaRevisao.length,
  };
}

// ---------------------------------------------------------------------------
// TRILHA DE DECISÃO HUMANA (seção 9)
// ---------------------------------------------------------------------------

export type RegistrarDecisaoInput = {
  cod?: string;
  grupo: string;
  tipoCompra: TipoCompraProduto;
  quantidadeSugerida: number;
  quantidadeAprovada: number;
  justificativaAjuste?: string;
  premissas: unknown;
  decididoPor?: string;
};

// A simulação (ajustar orçamento/cobertura/previsão nas funções puras acima) nunca grava nada —
// só este passo explícito grava, com a quantidade sugerida ORIGINAL, a aprovada, e as premissas
// usadas no momento (seção 9: "registre... premissas utilizadas no cálculo").
export async function registrarDecisaoCompra(input: RegistrarDecisaoInput) {
  return prisma.decisaoCompra.create({
    data: {
      cod: input.cod ?? null,
      grupo: input.grupo,
      tipoCompra: input.tipoCompra,
      quantidadeSugerida: input.quantidadeSugerida,
      quantidadeAprovada: input.quantidadeAprovada,
      justificativaAjuste: input.justificativaAjuste ?? null,
      premissas: input.premissas as Prisma.InputJsonValue,
      decididoPor: input.decididoPor ?? null,
    },
  });
}

// `codIn` (2026-11-23, Reformulação do Planejamento de Estoque — Aba "Decisões e Ações"): extensão
// aditiva pra listar decisões de TODOS os cods de um produto de uma vez (vários SKUs/cor/tamanho),
// sem precisar de N chamadas. Nunca muda o comportamento de `grupo`/`cod` (continuam exatamente
// como estavam) — `codIn` é só mais um filtro opcional, combinável com os demais via AND.
export async function getHistoricoDecisoesCompra(filters: { grupo?: string; cod?: string; codIn?: string[] } = {}) {
  return prisma.decisaoCompra.findMany({
    where: {
      ...(filters.grupo ? { grupo: filters.grupo } : {}),
      ...(filters.cod ? { cod: filters.cod } : {}),
      ...(filters.codIn ? { cod: { in: filters.codIn } } : {}),
    },
    orderBy: { decididoEm: "desc" },
  });
}

// ---------------------------------------------------------------------------
// CONFIGURAÇÃO POR GRUPO (estoque de segurança, lead time) e ORÇAMENTO GLOBAL
// ---------------------------------------------------------------------------

export async function setParametrosBestSellerGrupo(
  grupo: string,
  params: { estoqueSegurancaUnidades?: number | null; leadTimeDias?: number | null; leadTimeUrgenteDias?: number | null }
) {
  return prisma.coberturaMeta.upsert({
    where: { grupo },
    create: {
      grupo,
      mesesCobertura: 2,
      estoqueSegurancaUnidades: params.estoqueSegurancaUnidades ?? null,
      leadTimeDias: params.leadTimeDias ?? null,
      leadTimeUrgenteDias: params.leadTimeUrgenteDias ?? null,
    },
    update: {
      estoqueSegurancaUnidades: params.estoqueSegurancaUnidades ?? null,
      leadTimeDias: params.leadTimeDias ?? null,
      leadTimeUrgenteDias: params.leadTimeUrgenteDias ?? null,
    },
  });
}

// Pra tela montar o Map<grupo, parâmetros> usado no formulário inline por grupo (ParametrosGrupoForm)
// sem a página precisar chamar prisma diretamente (convenção do resto do app: página só chama
// lib/metrics). leadTimeUrgenteDias (2026-11-19): só cadastro/exposição por ora — ainda não
// consumido por calcularSugestaoBestSeller nem por nenhum outro ponto da engine (não existe
// ainda conceito de "modo urgente"/compra expressa no motor de cálculo; essa é decisão de
// produto pendente, fora do escopo desta mudança).
export async function getParametrosBestSellerPorGrupo(): Promise<
  { grupo: string; estoqueSegurancaUnidades: number | null; leadTimeDias: number | null; leadTimeUrgenteDias: number | null }[]
> {
  const rows = await prisma.coberturaMeta.findMany({
    select: { grupo: true, estoqueSegurancaUnidades: true, leadTimeDias: true, leadTimeUrgenteDias: true },
  });
  return rows;
}

export async function setOrcamentoTotalPlanejado(valor: number | null) {
  return prisma.mapaComprasConfig.upsert({
    where: { id: "global" },
    create: { id: "global", crescimentoPct: 0, orcamentoTotalPlanejado: valor },
    update: { orcamentoTotalPlanejado: valor },
  });
}

export async function getOrcamentoTotalPlanejado(): Promise<number | null> {
  const row = await prisma.mapaComprasConfig.findUnique({ where: { id: "global" } });
  return row?.orcamentoTotalPlanejado ?? null;
}

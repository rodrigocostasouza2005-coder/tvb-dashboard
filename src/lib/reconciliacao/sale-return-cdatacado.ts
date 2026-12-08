// Reconciliação Sale(fatura)<->Return(vendaspdv) do canal cd-atacado (Etapa 8, 2026-12-02).
//
// Contexto do bug (ver docs/etapa8-reconciliacao-cdatacado-detalhamento.md pro relatório
// completo): pro canal cd-atacado, Sale vem do endpoint /faturas (dapicVendaId = Fatura.Id) e
// Return vem do endpoint /vendaspdv (dapicVendaId = VendaPdv.Id) — dois espaços de Id DIFERENTES
// na API do DAPIC, sem chave compartilhada direta. dapicVendaId coincide entre os dois lados só
// por acaso numérico (confirmado: 358 valores coincidentes em 12.625 Sale x 805 Return distintos
// — NUNCA usar dapicVendaId como critério de match aqui).
//
// Único identificador real compartilhado: Cliente.Id (só disponível no DETALHE de cada registro,
// /faturas/{id} e /vendaspdv/{id} — não nas listagens em lote, exceto /faturas que já expõe
// IdCliente na própria listagem).
//
// Este módulo é PURO: recebe listas de candidatos já resolvidos (Cliente.Id, data, produto,
// tamanho, valor, frete) dos dois lados e devolve a classificação. Não faz nenhum fetch, não toca
// Prisma, não decide nada por conta própria para os casos fora de escopo (C3/X) — só classifica.
// Quem monta os candidatos (fetch real na API DAPIC + leitura do banco) é
// scripts/backfill-reconciliacao-cdatacado-c1c2.ts.

export interface MatchSide {
  /** Id da fatura (lado Sale) ou da venda de PDV (lado Return) no DAPIC — espaços de Id diferentes
   * entre os dois lados, nunca comparados diretamente entre si por este módulo. Serve só pra
   * identificar a linha de volta no backfill (storeId, dapicVendaId, itemIndex). */
  dapicVendaId: number;
  storeId: string;
  itemIndex: number;
  /** Cliente.Id do DAPIC — único identificador real compartilhado entre os dois lados. */
  clienteId: number;
  /** Data da fatura (lado Sale) ou da devolução/fechamento (lado Return). */
  data: Date;
  /** IdGradeProduto (ou equivalente) — referência+tamanho já embutidos no SKU no DAPIC. */
  cod: string;
  tamanho: string | null;
  quantidade: number;
  /** Valor total da linha (ValorTotal/ValorLiquido, já líquido de desconto). */
  valor: number;
  /** ValorFrete da linha — só existe de verdade no lado Sale (fatura). Lado Return nunca tem frete
   * próprio (frete nunca é devolvido ao cliente — ver regra de negócio no relatório). */
  frete?: number;
}

export type MatchTier = "C1" | "C2";

export interface MatchedPair {
  tier: MatchTier;
  sale: MatchSide;
  return: MatchSide;
  /** Valor do frete absorvido pela diferença (0 em C1, > 0 em C2). */
  freteAbsorvido: number;
}

/** C3 — mais de uma fatura (invoice) candidata do mesmo cliente no período: fora de escopo, não
 * resolvido automaticamente. */
export interface UnresolvedC3 {
  tier: "C3";
  return: MatchSide;
  candidatosSale: MatchSide[];
}

/** X — a mesma linha de fatura foi reclamada como match por 2+ devoluções distintas cuja soma de
 * quantidade excede a quantidade vendida naquela linha: conflito genuíno, fora de escopo. */
export interface UnresolvedX {
  tier: "X";
  sale: MatchSide;
  returnsConflitantes: MatchSide[];
}

export interface ReconciliacaoResultado {
  pares: MatchedPair[];
  c3: UnresolvedC3[];
  x: UnresolvedX[];
  /** Returns que não acharam nenhuma fatura candidata válida (cliente/produto/tamanho/cronologia/
   * valor não bateram com nenhuma Sale) — fora de escopo, nem C1/C2/C3/X. */
  semCandidato: MatchSide[];
}

const EPSILON_CENTAVOS = 1; // tolerância de 1 centavo pra erro de arredondamento de float

function centavos(valor: number): number {
  return Math.round(valor * 100);
}

function valoresIguais(a: number, b: number): boolean {
  return Math.abs(centavos(a) - centavos(b)) <= EPSILON_CENTAVOS;
}

function tamanhoIgual(a: string | null, b: string | null): boolean {
  return (a ?? null) === (b ?? null);
}

/** Classifica a diferença entre o valor da fatura e o valor da devolução: "exato" quando bate sem
 * subtrair frete, "frete" quando só bate subtraindo o ValorFrete da fatura, ou null quando nenhuma
 * das duas bate (não é candidato). */
function classificarDiferenca(sale: MatchSide, ret: MatchSide): { tier: MatchTier; freteAbsorvido: number } | null {
  if (valoresIguais(sale.valor, ret.valor)) {
    return { tier: "C1", freteAbsorvido: 0 };
  }
  const frete = sale.frete ?? 0;
  if (frete > 0 && valoresIguais(sale.valor - frete, ret.valor)) {
    return { tier: "C2", freteAbsorvido: frete };
  }
  return null;
}

/** Candidatos válidos de Sale para uma Return, aplicando os 4 critérios (cliente, cronologia,
 * produto/tamanho, valor-ou-valor-menos-frete). Tamanho incompatível nunca é candidato, mesmo com
 * valor exato — é um SKU/grade diferente, não a mesma peça. */
function candidatosParaReturn(ret: MatchSide, sales: MatchSide[]): Array<{ sale: MatchSide; tier: MatchTier; freteAbsorvido: number }> {
  const out: Array<{ sale: MatchSide; tier: MatchTier; freteAbsorvido: number }> = [];
  for (const sale of sales) {
    if (sale.clienteId !== ret.clienteId) continue; // critério 1
    if (!(sale.data.getTime() < ret.data.getTime())) continue; // critério 2 — fatura ANTES da devolução
    if (sale.cod !== ret.cod || !tamanhoIgual(sale.tamanho, ret.tamanho)) continue; // critério 3
    const diferenca = classificarDiferenca(sale, ret); // critério 4
    if (!diferenca) continue;
    out.push({ sale, ...diferenca });
  }
  return out;
}

/**
 * Classifica os pares Sale(fatura)<->Return(vendaspdv) do canal cd-atacado.
 *
 * Passo 1 — pra cada Return, acha candidatos de Sale válidos (critérios 1-4).
 * Passo 2 — agrupa candidatos por FATURA (dapicVendaId): se mais de 1 fatura distinta é candidata
 * pro mesmo Return, é C3 (ambíguo, não resolve). Com 1 fatura só (mesmo que com múltiplas linhas
 * batendo dentro dela), resolve pra C1/C2 preferindo sempre o match exato sobre o match com frete.
 * Passo 3 — com os pares provisórios resolvidos, agrupa por LINHA de fatura (storeId+dapicVendaId+
 * itemIndex): se a soma das quantidades das devoluções que reclamam aquela linha excede a
 * quantidade vendida nela, é conflito genuíno (X) — nenhum dos pares daquele grupo é confirmado.
 */
export function reconciliarSaleReturnCdAtacado(sales: MatchSide[], returns: MatchSide[]): ReconciliacaoResultado {
  const c3: UnresolvedC3[] = [];
  const semCandidato: MatchSide[] = [];
  const provisorios: MatchedPair[] = [];

  for (const ret of returns) {
    const candidatos = candidatosParaReturn(ret, sales);
    if (candidatos.length === 0) {
      semCandidato.push(ret);
      continue;
    }

    const faturasDistintas = new Set(candidatos.map((c) => c.sale.dapicVendaId));
    if (faturasDistintas.size > 1) {
      c3.push({ tier: "C3", return: ret, candidatosSale: candidatos.map((c) => c.sale) });
      continue;
    }

    // Uma única fatura candidata — se tiver mais de uma linha batendo dentro dela (raro: SKU+
    // tamanho+valor repetidos na mesma fatura), prefere match exato (C1) sobre match-com-frete
    // (C2), e dentro do mesmo tier escolhe deterministicamente a de menor itemIndex.
    const melhor = [...candidatos].sort((a, b) => {
      if (a.tier !== b.tier) return a.tier === "C1" ? -1 : 1;
      return a.sale.itemIndex - b.sale.itemIndex;
    })[0];

    provisorios.push({ tier: melhor.tier, sale: melhor.sale, return: ret, freteAbsorvido: melhor.freteAbsorvido });
  }

  // Passo 3 — detecta X: mesma linha de fatura reclamada por devoluções cuja soma de quantidade
  // excede a quantidade vendida na linha.
  const porLinha = new Map<string, MatchedPair[]>();
  for (const par of provisorios) {
    const chave = `${par.sale.storeId}::${par.sale.dapicVendaId}::${par.sale.itemIndex}`;
    const grupo = porLinha.get(chave) ?? [];
    grupo.push(par);
    porLinha.set(chave, grupo);
  }

  const pares: MatchedPair[] = [];
  const x: UnresolvedX[] = [];
  for (const grupo of porLinha.values()) {
    const somaQuantidade = grupo.reduce((acc, p) => acc + p.return.quantidade, 0);
    if (somaQuantidade > grupo[0].sale.quantidade) {
      x.push({ tier: "X", sale: grupo[0].sale, returnsConflitantes: grupo.map((p) => p.return) });
      continue;
    }
    pares.push(...grupo);
  }

  return { pares, c3, x, semCandidato };
}

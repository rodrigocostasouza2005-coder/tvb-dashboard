import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { getVarejoPriceMap, resolveSellThrough } from "./estoque";
import { stockWhere, saleWhere, type DashboardFilters } from "./core";
import { getDescontoRecomendado, promotionRules } from "@/lib/promotion-rules";

// "(sem grupo)" é sempre matéria-prima/insumo (etiqueta, zíper, tecido em rolo), nunca produto de
// verdade à venda — Rodrigo já tinha pedido pra tirar do dashboard inteiro (ver stockWhere em
// core.ts). Bug real achado em 2026-09-26: essa função usava where solto em vez de stockWhere,
// então matéria-prima vazava pra dentro da análise de promoção junto com produto de venda.
const SEM_MATERIA_PRIMA = { grupo: { not: "(sem grupo)" } } as const;

export { promotionRules, getDescontoRecomendado, type DescontoRecomendado } from "@/lib/promotion-rules";

export type PromotionRow = {
  grupo: string;
  produto: string;
  colecao: string;
  precoCheio: number | null;
  estoque: number;
  sellThroughRate: number | null;
  desconto: number;
  motivoDesconto: string;
  precoPromocional: number | null;
  valorEstoqueCheio: number;
  valorEstoquePromo: number;
};

// Chave composta via JSON — grupo/produto/coleção reais têm espaço no nome, então juntar com
// separador simples e quebrar de volta seria ambíguo. A tripla original é guardada à parte
// (triplasPorChave) em vez de reconstruída a partir da string.
function key3(grupo: string, produto: string, colecao: string) {
  return JSON.stringify([grupo, produto, colecao]);
}

// Linha por Grupo+Produto+Coleção (mesma granularidade da aba "analise" da planilha) — dado
// sempre ao vivo do Radar, não um snapshot estático. Sell-through e produção são SEMPRE da
// empresa inteira (mesma convenção já usada em getStockVsSales — não é uma métrica por loja),
// só o "Estoque" exibido respeita o filtro de loja passado em filters.storeIds.
export async function getPromotionRows(filters: Pick<DashboardFilters, "storeIds" | "grupoIn">): Promise<PromotionRow[]> {
  const grupoWhere = filters.grupoIn ? { grupo: { in: filters.grupoIn } } : {};

  const [stockRows, varejoPrices, regrasConfig] = await Promise.all([
    prisma.stockSnapshot.findMany({
      where: stockWhere(filters),
      select: { grupo: true, produto: true, colecao: true, cod: true, quantidadeDisponivel: true },
    }),
    getVarejoPriceMap(),
    // Usa a matriz SALVA (editada por um ADMIN/GESTAO na tela), não o default hardcoded — assim
    // o alerta semanal de estoque parado (sync-runner.ts) e qualquer outro consumidor server-side
    // ficam consistentes com o que a tela mostra.
    getPromotionRulesConfig(),
  ]);

  // Estoque empresa toda (ignora filtro de loja) — denominador do sell-through, mesma regra de
  // getStockVsSales.
  const stockEmpresaRows = filters.storeIds === undefined
    ? stockRows
    : await prisma.stockSnapshot.findMany({ where: stockWhere({ grupoIn: filters.grupoIn }), select: { grupo: true, produto: true, colecao: true, quantidadeDisponivel: true } });

  // vendasEmpresa/devolucaoEmpresa/producaoEmpresa deliberadamente NÃO usam saleWhere()/
  // returnWhere() (core.ts): essas 3 queries são SEMPRE empresa inteira, SEM filtro de data —
  // sell-through aqui é o mesmo conceito "desde sempre" já usado em getStockVsSales/getStockAging
  // (nunca muda com o período filtrado na tela), e saleWhere() exige from/to obrigatórios. Migrar
  // pra saleWhere() introduziria um filtro de data que nunca existiu aqui — não é o mesmo caso do
  // `where` manual de getPromotionResultadoReal abaixo, que já é por período.
  const [vendasEmpresa, devolucaoEmpresa, producaoEmpresa] = await Promise.all([
    prisma.sale.groupBy({ by: ["grupo", "produto", "colecao"], where: { status: { not: "Cancelada" }, ...grupoWhere, ...SEM_MATERIA_PRIMA, colecao: { not: null } }, _sum: { quantidade: true } }),
    // Bug real achado em 2026-12 (auditoria "evolução completa", item #11 da matriz): este era o
    // ÚLTIMO lugar do Radar com sell-through "empresa inteira" ainda contando vendido BRUTO, sem
    // descontar devolução — mesma classe de bug já corrigida em getStockVsSales/getStockAging/
    // searchStockVsSalesComTamanhos (2026-11-26/28). Produto com devolução alta tinha sell-through
    // inflado, puxando a recomendação de desconto pra baixo (parecia vender melhor do que vendia
    // de verdade).
    prisma.return.groupBy({ by: ["grupo", "produto", "colecao"], where: { status: { not: "Cancelada" }, ...grupoWhere, ...SEM_MATERIA_PRIMA, colecao: { not: null } }, _sum: { quantidade: true } }),
    prisma.productionOrder.groupBy({ by: ["grupo", "produto", "colecao"], where: { ...grupoWhere, ...SEM_MATERIA_PRIMA, colecao: { not: null } }, _sum: { quantidade: true } }),
  ]);

  const triplasPorChave = new Map<string, { grupo: string; produto: string; colecao: string }>();
  const estoqueMap = new Map<string, number>();
  const codPorGrupo = new Map<string, Map<string, number>>(); // key3 -> (cod -> contagem), pra achar o cod mais comum
  for (const r of stockRows) {
    const colecao = r.colecao ?? "(sem coleção)";
    const k = key3(r.grupo, r.produto, colecao);
    triplasPorChave.set(k, { grupo: r.grupo, produto: r.produto, colecao });
    estoqueMap.set(k, (estoqueMap.get(k) ?? 0) + r.quantidadeDisponivel);
    const codCounts = codPorGrupo.get(k) ?? new Map<string, number>();
    codCounts.set(r.cod, (codCounts.get(r.cod) ?? 0) + 1);
    codPorGrupo.set(k, codCounts);
  }

  const estoqueEmpresaMap = new Map<string, number>();
  for (const r of stockEmpresaRows) {
    const colecao = r.colecao ?? "(sem coleção)";
    const k = key3(r.grupo, r.produto, colecao);
    estoqueEmpresaMap.set(k, (estoqueEmpresaMap.get(k) ?? 0) + r.quantidadeDisponivel);
  }

  const devolucaoMap = new Map<string, number>();
  for (const d of devolucaoEmpresa) {
    const k = key3(d.grupo, d.produto, d.colecao as string);
    devolucaoMap.set(k, (devolucaoMap.get(k) ?? 0) + (d._sum.quantidade ?? 0));
  }

  // Líquido de devolução, nunca negativo — mesmo padrão de getStockVsSales/getStockAging.
  const vendasMap = new Map<string, number>();
  for (const v of vendasEmpresa) {
    const k = key3(v.grupo, v.produto, v.colecao as string);
    const bruto = (vendasMap.get(k) ?? 0) + (v._sum.quantidade ?? 0);
    vendasMap.set(k, Math.max(0, bruto - (devolucaoMap.get(k) ?? 0)));
  }

  const producaoMap = new Map<string, number>();
  for (const p of producaoEmpresa) {
    const k = key3(p.grupo, p.produto, p.colecao as string);
    producaoMap.set(k, (producaoMap.get(k) ?? 0) + (p._sum.quantidade ?? 0));
  }

  const rows: PromotionRow[] = [];
  for (const [k, estoque] of estoqueMap) {
    const tripla = triplasPorChave.get(k)!;
    const { grupo, produto, colecao } = tripla;

    const codCounts = codPorGrupo.get(k);
    let precoCheio: number | null = null;
    if (codCounts) {
      let melhorCod: string | null = null;
      let melhorContagem = 0;
      for (const [cod, contagem] of codCounts) {
        if (contagem > melhorContagem) { melhorContagem = contagem; melhorCod = cod; }
      }
      if (melhorCod) precoCheio = varejoPrices.get(melhorCod) ?? null;
    }

    const sellThroughRate = resolveSellThrough(
      vendasMap.get(k) ?? 0,
      estoqueEmpresaMap.get(k) ?? 0,
      producaoMap.get(k) ?? 0
    );

    const { desconto, motivo } = getDescontoRecomendado(colecao, sellThroughRate, regrasConfig.matriz, regrasConfig.descontoBestseller, regrasConfig.descontoPadrao);
    const precoPromocional = precoCheio !== null ? precoCheio * (1 - desconto) : null;
    const valorEstoqueCheio = precoCheio !== null ? estoque * precoCheio : 0;
    const valorEstoquePromo = precoPromocional !== null ? estoque * precoPromocional : 0;

    rows.push({
      grupo, produto, colecao,
      precoCheio, estoque, sellThroughRate,
      desconto, motivoDesconto: motivo,
      precoPromocional, valorEstoqueCheio, valorEstoquePromo,
    });
  }

  return rows.sort((a, b) => b.valorEstoquePromo - a.valorEstoquePromo);
}

export type PromotionResultadoReal = { receita: number; unidades: number; pedidos: number };

// Fecha o loop da simulação — pedido do Rodrigo em 2026-09-28: depois que uma campanha (ex: Black
// Friday) realmente acontece, comparar a receita REAL do período com a "receita potencial"
// projetada antes. Filtros de coleção/grupo/produto espelham exatamente o que a tela já filtra
// (single-select, não precisa de chave composta — grupo/coleção/produto batendo junto já
// identifica a mesma fatia que a projeção usa).
export async function getPromotionResultadoReal(params: {
  from: Date;
  to: Date;
  storeIds?: string[];
  grupoIn?: string[];
  colecao?: string;
  grupo?: string;
  produto?: string;
}): Promise<PromotionResultadoReal> {
  // Migrado pra saleWhere() (achado de arquitetura, missão "evolução completa", item #11): status
  // != 'Cancelada'/saleDate/storeIds/grupoIn agora vêm da regra central (core.ts) — se a definição
  // de "venda válida" mudar um dia, esta função acompanha automaticamente, sem precisar lembrar de
  // atualizar aqui também. grupo/colecao/produto continuam como condições AND separadas (não
  // substituem grupoIn — grupo singular pode coexistir com grupoIn, igual ao comportamento
  // original, já que o comentário acima documenta que na prática só 1 dos 2 vem preenchido por vez).
  const conditions: Prisma.SaleWhereInput[] = [
    saleWhere({
      from: params.from,
      to: params.to,
      storeIds: params.storeIds,
      grupoIn: params.grupoIn,
      colecaoIn: params.colecao ? [params.colecao] : undefined,
    }),
    SEM_MATERIA_PRIMA,
  ];
  if (params.grupo) conditions.push({ grupo: params.grupo });
  if (params.produto) conditions.push({ produto: params.produto });

  const where: Prisma.SaleWhereInput = { AND: conditions };
  const [agg, pedidosDistintos] = await Promise.all([
    prisma.sale.aggregate({ where, _sum: { valorTotalLiquido: true, quantidade: true } }),
    // distinct por storeId+dapicVendaId: esse campo só é único JUNTO com storeId
    // (@@unique([storeId, dapicVendaId, itemIndex]) em Sale) — sem storeIds no filtro (ou com mais
    // de 1 loja), 2 pedidos de lojas diferentes com o mesmo número colapsavam em 1 (mesmo bug
    // achado e corrigido em getAtacadoVendas, atacado.ts).
    prisma.sale.findMany({ where, select: { storeId: true, dapicVendaId: true }, distinct: ["storeId", "dapicVendaId"] }),
  ]);

  return {
    receita: agg._sum.valorTotalLiquido ?? 0,
    unidades: agg._sum.quantidade ?? 0,
    pedidos: pedidosDistintos.length,
  };
}

export type PromotionRulesData = { matriz: Record<string, number[]>; descontoBestseller: number; descontoPadrao: number };

// Persiste a matriz editada na tela — antes vivia só em estado local do React (se perdia num F5
// ou sessão nova). Uma linha só (id "global", mesmo padrão de MapaComprasConfig). Sem linha ainda
// (nunca editado) cai nos defaults hardcoded de promotionRules.
export async function getPromotionRulesConfig(): Promise<PromotionRulesData> {
  const row = await prisma.promotionRulesConfig.findUnique({ where: { id: "global" } });
  if (!row) {
    return {
      matriz: promotionRules.matrizPorColecao,
      descontoBestseller: promotionRules.descontoBestseller,
      descontoPadrao: promotionRules.descontoPadrao,
    };
  }
  return {
    matriz: row.matriz as Record<string, number[]>,
    descontoBestseller: row.descontoBestseller,
    descontoPadrao: row.descontoPadrao,
  };
}

export async function savePromotionRulesConfig(data: PromotionRulesData): Promise<void> {
  await prisma.promotionRulesConfig.upsert({
    where: { id: "global" },
    create: { id: "global", ...data },
    update: data,
  });
}

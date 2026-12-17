import { prisma } from "@/lib/prisma";

// Histórico de estoque por canal (pedido do Rodrigo, 2026-11-30) — fonte ÚNICA pra Área Estoque
// e Mapa de Compras, pra nunca duplicar consulta nem divergir entre as 2 telas.
//
// Fonte real: `StockSnapshotDiario` (1 linha por loja+cod+dia, nunca duplica no mesmo dia — ver
// comentário do model em schema.prisma). SEM BACKFILL: a feature existe desde 2026-11-23, não há
// nenhum dado histórico anterior a essa data pra reconstruir. `getTotalStock`/`StockSnapshot` (sem
// "Diario") são a posição ATUAL, sem série temporal — nunca usados aqui.
//
// Canais: produção tem só 3 lojas de varejo reais (TVB Barra/Leblon/Rio Sul, mesmo critério de
// `getPosicoesEstoque` em core.ts) + 2 Store do displayGroup "TVB Site e Atacado" (code "CD" e
// code "ATACADO"), que em TODO O RESTO DO SISTEMA contam como 1 posição só (decisão de produto
// deliberada, ver core.ts) — aqui, e SÓ AQUI, decompomos CD e Atacado em 2 séries próprias pra
// visualização (pedido explícito do Rodrigo, confirmado em 2026-11-30: "Total / Lojas / CD /
// Atacado", sem usar os rótulos "e-commerce"/"armazenagem" que não correspondem a uma separação
// física real de estoque). Isso é só apresentação: não mexe em `getPosicoesEstoque` nem em nenhuma
// regra de negócio existente.
const CODE_LOJA = new Set(["Barra", "Leblon", "Rio Sul"]);

export type CanalEstoque = "lojas" | "cd" | "atacado" | "outros";

export type HistoricoEstoquePonto = {
  data: string; // yyyy-mm-dd
  total: number;
  lojas: number;
  cd: number;
  atacado: number;
};

export type HistoricoEstoqueResultado = {
  pontos: HistoricoEstoquePonto[];
  primeiroDiaReal: string | null;
  ultimoDiaReal: string | null;
  totalDiasReais: number;
};

export type HistoricoEstoqueFiltro = {
  cods?: string[]; // uso do Mapa de Compras (produto/grade selecionada)
  grupoIn?: string[];
};

function canalDoCode(code: string): CanalEstoque {
  if (CODE_LOJA.has(code)) return "lojas";
  if (code === "CD") return "cd";
  if (code === "ATACADO") return "atacado";
  return "outros"; // armazéns de insumo etc — nunca entram no total do histórico
}

// Otimização medida (investigação de performance, 2026-12-16): a versão anterior fazia
// `findMany` trazendo 1 linha por produto+loja+dia (149 mil linhas reais no dev, sem filtro) só
// pra somar em memória por canal+dia — o `EXPLAIN ANALYZE` mostra a query em si rodando rápido no
// Postgres (~20ms), o custo real estava no VOLUME de dados trafegado da Neon pro Node + overhead
// de desserialização do Prisma pra 149 mil objetos. Como só usamos `storeId`+`data`+SUM(quantidade)
// — nunca `cod`/`produto` individual — dá pra empurrar a agregação por produto pro Postgres via
// `groupBy(["storeId","data"])`: mesma soma (soma de somas == soma do total, associativo),
// confirmado byte-a-byte contra a versão antiga, mas só ~70 linhas voltam pro Node em vez de 149
// mil. Medido: 6.3s → 0.5s sem filtro, 1.6s → 0.5s filtrado por grupo (mesmo dado real do dev).
export async function getHistoricoEstoquePorCanal(filtro: HistoricoEstoqueFiltro = {}): Promise<HistoricoEstoqueResultado> {
  const stores = await prisma.store.findMany({ select: { id: true, code: true } });
  const canalPorStoreId = new Map(stores.map((s) => [s.id, canalDoCode(s.code)]));

  const grupos = await prisma.stockSnapshotDiario.groupBy({
    by: ["storeId", "data"],
    where: {
      ...(filtro.cods && filtro.cods.length > 0 ? { cod: { in: filtro.cods } } : {}),
      ...(filtro.grupoIn && filtro.grupoIn.length > 0 ? { grupo: { in: filtro.grupoIn } } : {}),
    },
    _sum: { quantidadeDisponivel: true },
  });

  const porDia = new Map<string, { total: number; lojas: number; cd: number; atacado: number }>();
  for (const g of grupos) {
    const canal = canalPorStoreId.get(g.storeId);
    if (!canal || canal === "outros") continue; // armazém de insumo não é posição comercial, fora do histórico
    const quantidade = g._sum.quantidadeDisponivel ?? 0;
    const diaKey = g.data.toISOString().slice(0, 10);
    const acc = porDia.get(diaKey) ?? { total: 0, lojas: 0, cd: 0, atacado: 0 };
    acc.total += quantidade;
    acc[canal] += quantidade;
    porDia.set(diaKey, acc);
  }

  const pontos: HistoricoEstoquePonto[] = [...porDia.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([data, v]) => ({ data, ...v }));

  return {
    pontos,
    primeiroDiaReal: pontos[0]?.data ?? null,
    ultimoDiaReal: pontos[pontos.length - 1]?.data ?? null,
    totalDiasReais: pontos.length,
  };
}

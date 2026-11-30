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

export async function getHistoricoEstoquePorCanal(filtro: HistoricoEstoqueFiltro = {}): Promise<HistoricoEstoqueResultado> {
  const stores = await prisma.store.findMany({ select: { id: true, code: true } });
  const canalPorStoreId = new Map(stores.map((s) => [s.id, canalDoCode(s.code)]));

  const rows = await prisma.stockSnapshotDiario.findMany({
    where: {
      ...(filtro.cods && filtro.cods.length > 0 ? { cod: { in: filtro.cods } } : {}),
      ...(filtro.grupoIn && filtro.grupoIn.length > 0 ? { grupo: { in: filtro.grupoIn } } : {}),
    },
    select: { data: true, storeId: true, quantidadeDisponivel: true },
  });

  const porDia = new Map<string, { total: number; lojas: number; cd: number; atacado: number }>();
  for (const r of rows) {
    const canal = canalPorStoreId.get(r.storeId);
    if (!canal || canal === "outros") continue; // armazém de insumo não é posição comercial, fora do histórico
    const diaKey = r.data.toISOString().slice(0, 10);
    const acc = porDia.get(diaKey) ?? { total: 0, lojas: 0, cd: 0, atacado: 0 };
    acc.total += r.quantidadeDisponivel;
    acc[canal] += r.quantidadeDisponivel;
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

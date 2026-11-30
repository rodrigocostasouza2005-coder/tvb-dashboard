// Diagnostico temporario, somente leitura (nenhum INSERT/UPDATE/DELETE) - levantar dado real de
// producao antes de desenhar o historico de estoque por canal (pedido do Rodrigo, 2026-11-29).
// Remover depois de usado, mesmo padrao das rodadas anteriores (ver docs/auditoria-*.md).
import { prisma } from "@/lib/prisma";

async function main() {
  const stores = await prisma.store.findMany({
    where: { sellsProducts: true },
    orderBy: { name: "asc" },
    select: { code: true, name: true, displayGroup: true },
  });
  console.log("=== STORES (sellsProducts=true) ===");
  console.log(JSON.stringify(stores, null, 2));

  const dias = await prisma.stockSnapshotDiario.groupBy({ by: ["data"], _count: { _all: true }, orderBy: { data: "asc" } });
  console.log("=== DIAS DISTINTOS StockSnapshotDiario ===");
  console.log(JSON.stringify({ totalDias: dias.length, primeiro: dias[0]?.data, ultimo: dias[dias.length - 1]?.data, porDia: dias.map((d) => ({ data: d.data, linhas: d._count._all })) }, null, 2));

  await prisma.$disconnect();
}
main();

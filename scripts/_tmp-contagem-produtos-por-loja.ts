import { prisma } from "@/lib/prisma";

async function main() {
  const porLoja = await prisma.stockSnapshot.groupBy({
    by: ["storeId"],
    _count: { _all: true },
  });
  const stores = await prisma.store.findMany();
  const nomeById = new Map(stores.map((s) => [s.id, `${s.name} (${s.code})`]));
  console.log("=== Contagem de linhas StockSnapshot por loja (proxy de páginas na API DAPIC, 1000/página) ===");
  for (const r of porLoja.sort((a, b) => (b._count._all ?? 0) - (a._count._all ?? 0))) {
    const count = r._count._all ?? 0;
    console.log(`  ${nomeById.get(r.storeId) ?? r.storeId}: ${count} linhas (~${Math.ceil(count / 1000)} página(s))`);
  }
}

main()
  .catch((e) => {
    console.error("ERRO:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

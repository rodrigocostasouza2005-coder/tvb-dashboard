import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const logs = await prisma.syncLog.findMany({
    orderBy: { startedAt: "desc" },
    take: 25,
    select: { source: true, status: true, recordsSynced: true, message: true, startedAt: true, finishedAt: true, storeId: true },
  });
  console.log("=== Últimos 25 SyncLog (produção) ===");
  for (const l of logs) {
    const dur = l.finishedAt ? `${Math.round((l.finishedAt.getTime() - l.startedAt.getTime()) / 1000)}s` : "EM ANDAMENTO/sem finishedAt";
    console.log(
      `${l.startedAt.toISOString()} | ${l.source} | ${l.status} | dur=${dur} | records=${l.recordsSynced} | store=${l.storeId ?? "-"} | msg=${l.message ?? "-"}`
    );
  }

  const ultimoStockSuccess = await prisma.syncLog.findFirst({
    where: { source: "STOCK", status: "SUCCESS" },
    orderBy: { startedAt: "desc" },
  });
  console.log("\n=== Último STOCK SUCCESS ===");
  console.log(ultimoStockSuccess ? ultimoStockSuccess.startedAt.toISOString() : "NENHUM");

  const agora = new Date();
  console.log("\n=== Agora (UTC) ===");
  console.log(agora.toISOString());

  const lock = await prisma.syncLock.findUnique({ where: { id: "sync" } });
  console.log("\n=== SyncLock (tentativas, mesmo as que morreram sem SyncLog) ===");
  console.log(lock ? JSON.stringify(lock, null, 2) : "NENHUM");
}

main()
  .catch((e) => {
    console.error("ERRO:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

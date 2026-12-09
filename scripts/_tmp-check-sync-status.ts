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

  // Checa se o progresso de cada loja ficou salvo de verdade mesmo quando a função inteira foi
  // matada pelo timeout antes de gravar o SyncLog agregado (syncEstoque faz upsert direto, loja
  // por loja, não espera o doSync inteiro acabar).
  const lojas = await prisma.store.findMany({ select: { id: true, name: true } });
  console.log("\n=== Último StockSnapshotDiario.syncedAt por loja (upsert direto, independe do SyncLog agregado) ===");
  for (const loja of lojas) {
    const ultimo = await prisma.stockSnapshotDiario.findFirst({
      where: { storeId: loja.id },
      orderBy: { syncedAt: "desc" },
      select: { syncedAt: true, data: true },
    });
    console.log(`${loja.name} (${loja.id}): syncedAt=${ultimo ? ultimo.syncedAt.toISOString() : "NENHUM"} data=${ultimo ? ultimo.data.toISOString() : "-"}`);
  }
}

main()
  .catch((e) => {
    console.error("ERRO:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

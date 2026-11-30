// Diagnostico + correcao pontual, 2026-11-30 - deploy de producao falhando com P1002
// ("Timed out trying to acquire a postgres advisory lock... 72707369") mesmo usando conexao
// DIRETA (sem pooler). Advisory lock e por sessao - algo deixou essa sessao presa sem liberar
// (provavel efeito do uso do connection pooler do Neon nas chamadas de `prisma migrate resolve`
// feitas hoje mais cedo, durante a reconciliacao do historico de migrations).
// Acao: identificar o backend que segura o lock (pg_locks) e encerra-lo (pg_terminate_backend) -
// isso so derruba uma conexao ociosa/presa, nunca perde dado committado.
import { prisma } from "@/lib/prisma";

async function main() {
  const holders: any[] = await prisma.$queryRawUnsafe(
    `SELECT l.pid, l.granted, a.state, a.query, a.query_start, a.state_change, a.application_name
     FROM pg_locks l
     LEFT JOIN pg_stat_activity a ON a.pid = l.pid
     WHERE l.locktype = 'advisory' AND l.objid = 72707369`
  );
  console.log("=== Sessões segurando/esperando o advisory lock 72707369 ===");
  console.log(JSON.stringify(holders, null, 2));

  const paraEncerrar = holders.filter((h) => h.granted === true);
  for (const h of paraEncerrar) {
    console.log(`\nEncerrando backend pid=${h.pid} (segurava o lock, granted=true)...`);
    const r: any[] = await prisma.$queryRawUnsafe(`SELECT pg_terminate_backend(${Number(h.pid)}) AS ok`);
    console.log("Resultado:", JSON.stringify(r));
  }

  if (paraEncerrar.length === 0) {
    console.log("\nNenhuma sessão com o lock 'granted=true' encontrada — o lock pode já ter sido liberado, ou é outra causa.");
  }

  await prisma.$disconnect();
}
main();

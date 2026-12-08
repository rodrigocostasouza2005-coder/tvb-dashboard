import { prisma } from "@/lib/prisma";
import { runSync, SYNC_LOCK_ID } from "@/lib/sync-runner";

// Rede de segurança contra o cron da Vercel falhar de vez em quando (ex: deploy caindo bem em
// cima do minuto agendado — aconteceu em 2026-08-10, os 2 crons do dia não dispararam). Se
// alguém abrir o dashboard e o último sync tiver mais de STALE_HOURS, dispara uma sync na hora,
// em background (via after(), não atrasa a página) — sem depender só da Vercel Cron rodar certo.
const STALE_HOURS = 5;

// Incidente real em produção (2026-12-08): syncClientes passou a travar (DAPIC lento/rate
// limit), fazendo a sync inteira bater no timeout de 300s da Vercel ANTES de gravar qualquer
// SyncLog de STOCK (nem SUCCESS nem FAILED). Como o lock ("sync") fica stale em só
// SYNC_LOCK_STALE_MIN=6min (sync-runner.ts), e QUALQUER aba com o dashboard aberto faz polling de
// 60s em /api/sync-status (que chama esta função), o self-heal reataca a cada ~6-7min — pra
// sempre, enquanto tiver 1 usuário online (o normal, >20 pessoas usam o painel). Cada nova
// tentativa bate de novo na API do DAPIC antes do rate limit ter chance de resetar — loop que se
// auto-sustenta indefinidamente, nunca dá um respiro real pro DAPIC se recuperar. Backoff aqui:
// olha a ÚLTIMA TENTATIVA (não só o último SUCESSO) via SyncLock "sync".startedAt — essa linha é
// escrita por acquireSyncLock no INÍCIO de toda tentativa (cron ou self-heal), mesmo se a função
// for matada pelo timeout antes de terminar, então é um sinal confiável de "uma tentativa rodou
// recentemente" mesmo quando nenhum SyncLog chega a ser gravado.
const BACKOFF_APOS_TENTATIVA_MIN = 20;

export async function scheduleCatchupSyncIfStale() {
  // Achado em 2026-10-30: sem filtrar por status, uma sequência de syncs que FALHAM também grava
  // um SyncLog STOCK recente (ver catch em runSyncLocked) — isso mantinha esse registro sempre
  // "parecendo recente" e o self-heal nunca disparava, justamente no cenário em que mais seria
  // necessário. Não reaproveitar getLastSyncAt() aqui: ele também aceita o lock "cancelamentos"
  // como sinal de sync recente, mas a reconciliação de cancelamento nunca toca estoque.
  const last = await prisma.syncLog.findFirst({
    where: { source: "STOCK", status: "SUCCESS" },
    orderBy: { startedAt: "desc" },
  });
  const staleMs = STALE_HOURS * 60 * 60 * 1000;
  if (last && Date.now() - last.startedAt.getTime() < staleMs) return;

  const ultimaTentativa = await prisma.syncLock.findUnique({ where: { id: SYNC_LOCK_ID } });
  const backoffMs = BACKOFF_APOS_TENTATIVA_MIN * 60_000;
  if (ultimaTentativa && Date.now() - ultimaTentativa.startedAt.getTime() < backoffMs) return;

  await runSync().catch(() => {
    // runSync já loga o erro e avisa no Telegram sozinho — aqui só evita derrubar o after().
  });
}

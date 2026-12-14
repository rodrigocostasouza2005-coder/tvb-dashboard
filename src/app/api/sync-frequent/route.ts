import type { NextRequest } from "next/server";
import { handleSyncGet, handleSyncPost } from "@/lib/sync-runner";

// Chamado pelo Vercel Cron a cada 30min (plano Pro — suporta cron de minuto, diferente do Hobby
// que só permite 1x/dia). Substituiu o agendador externo (cron-job.org, 2026-09-11) que nunca
// chegou a ter conta real criada (decisão de abandono em 2026-11-26, ver memória
// project_notebook_conciliacao_dapic_radar.md) — agora é nativo da Vercel, mesma auth
// (CRON_SECRET) das outras rotas de sync.
//
// Pedido do Rodrigo em 2026-12-14 (depois da auditoria de rate-limit DAPIC): só lojas físicas
// (Barra/Leblon/Rio Sul) rodam aqui — cd-atacado continua exclusivamente nos 5 horários fixos de
// /api/sync, /api/sync-noon etc. Motivo: cd-atacado já consome ~720-783s dos 800s de orçamento
// MESMO rodando só 5x/dia (reconciliação de faturas de 7 dias fixa, sem cache) — repetir esse
// custo 48x/dia (a cada 30min) multiplicaria por ~9,6x o volume de chamadas repetidas à DAPIC,
// que já rejeita em massa (429) no volume atual. Lojas físicas são baratas (~130-150s cada) e têm
// folga de sobra pra essa frequência.
export const maxDuration = 800;

const SYNC_OPTIONS = { silent: true, retryBudgetMs: 60_000, apenasLojasFisicas: true };

export async function GET(request: NextRequest) {
  return handleSyncGet(request, SYNC_OPTIONS);
}

export async function POST(request: NextRequest) {
  return handleSyncPost(request, SYNC_OPTIONS);
}

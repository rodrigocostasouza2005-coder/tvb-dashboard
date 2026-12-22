import type { NextRequest } from "next/server";
import { handleSyncGet, handleSyncPost } from "@/lib/sync-runner";

// Rota mantida, mas SEM cron ativo em vercel.json desde 2026-12-22 (ver abaixo) — não apagar,
// só não está agendada. Chamável manualmente (POST com x-cron-secret) se quiser reativar depois
// com um intervalo mais seguro.
//
// Histórico: entrou em produção em 2026-12-14 (pedido do Rodrigo, depois da auditoria de
// rate-limit DAPIC) rodando a cada 30min, só pra lojas físicas (Barra/Leblon/Rio Sul) — a ideia
// era que elas eram baratas (~130-150s cada) e tinham folga de sobra, enquanto cd-atacado
// continuava só nos 5 horários fixos de /api/sync, /api/sync-noon etc.
//
// **Desativada em 2026-12-22**: causou uma parada total da sincronização por ~6 dias (nenhum
// doSync completou com sucesso em produção entre 2026-12-16 e 2026-12-22 — todo mundo, incluindo
// cd-atacado nos horários fixos, passou a tomar 429 em quase toda chamada e estourar os 800s de
// maxDuration). A suposição de 2026-12-14 de que o rate limit da DAPIC era isolado por
// loja/token (por isso achava que só cd-atacado tinha risco) estava errada — o limite parece ser
// por conta (Empresa), compartilhado entre todos os tokens. Rodar lojas físicas 48x/dia (em cima
// dos 5x/dia que já existiam) empurrou o volume agregado de chamadas pra cima do limite real de
// forma praticamente permanente, e cada tentativa que estourava os 800s matava o processo sem
// liberar o SyncLock (finally não roda num kill de runtime timeout) — ciclo que nunca se
// recuperou sozinho porque o próximo cron (30min) chegava antes de qualquer folga real de rate
// limit. Revertido pro cronograma de 5x/dia (igual a antes de 2026-12-14, comprovadamente
// estável por meses) pra lojas físicas e cd-atacado. Reativar uma cadência mais frequente exige
// a Fase 1 de cache (ver project_investigacao_cache_dapic_faturas_fase0_20261211 na memória) ou
// confirmação direta com a DAPIC de que o limite é por token, não por conta.
export const maxDuration = 800;

const SYNC_OPTIONS = { silent: true, retryBudgetMs: 60_000, apenasLojasFisicas: true };

export async function GET(request: NextRequest) {
  return handleSyncGet(request, SYNC_OPTIONS);
}

export async function POST(request: NextRequest) {
  return handleSyncPost(request, SYNC_OPTIONS);
}

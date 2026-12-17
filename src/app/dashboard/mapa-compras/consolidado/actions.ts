"use server";

import { getSessionUser } from "@/lib/auth";
import { requireTabAccess } from "@/lib/tabs";
import { getConsolidadoMapaCompras, type ConsolidadoMapaCompras } from "@/lib/metrics";

// Server Action chamada DIRETO do client (não via <form>/useActionState) — devolve os dados já
// prontos pra tabela, sem redirect/revalidatePath. Troca de grupo/tamanhos na aba Consolidado
// chama isto dentro de um useTransition no client, nunca dispara router.push nem recarrega a
// página inteira (pedido explícito do Rodrigo, seção 2/5).
export async function buscarConsolidadoAction(grupo: string, tamanhos: string[]): Promise<ConsolidadoMapaCompras> {
  const user = await getSessionUser();
  if (!user) throw new Error("Sem sessão.");
  requireTabAccess(user, user.role, "mapa-compras");

  return getConsolidadoMapaCompras({ grupo, tamanhos });
}

-- Fase 0 de instrumentação passiva (2026-12-11, pedido do Rodrigo) — grava o `DataModificacao`
-- que a API de /faturas já manda, sem nenhuma mudança de comportamento do sync. Coluna nullable,
-- sem default: reversível com um simples DROP COLUMN, não quebra nenhuma linha existente (fica
-- null pra todo histórico anterior a este deploy — sem backfill, de propósito, nunca inventado).

-- AlterTable
ALTER TABLE "Sale" ADD COLUMN     "dataModificacaoDapic" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Gift" ADD COLUMN     "dataModificacaoDapic" TIMESTAMP(3);

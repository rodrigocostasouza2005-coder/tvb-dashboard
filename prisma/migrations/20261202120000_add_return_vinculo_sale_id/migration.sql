-- Etapa 8 (2026-12-02): reconciliação Sale(fatura)<->Return(vendaspdv) do canal cd-atacado.
-- Ver comentário em Return.vinculoSaleId (schema.prisma) para o porquê: dapicVendaId NÃO é chave
-- compartilhada entre Sale e Return nesse canal.

-- AlterTable
ALTER TABLE "Return" ADD COLUMN     "vinculoSaleId" TEXT;

-- CreateIndex
CREATE INDEX "Return_vinculoSaleId_idx" ON "Return"("vinculoSaleId");

-- AddForeignKey
ALTER TABLE "Return" ADD CONSTRAINT "Return_vinculoSaleId_fkey" FOREIGN KEY ("vinculoSaleId") REFERENCES "Sale"("id") ON DELETE SET NULL ON UPDATE CASCADE;

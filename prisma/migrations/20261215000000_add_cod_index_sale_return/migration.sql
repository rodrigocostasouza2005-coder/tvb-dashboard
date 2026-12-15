-- Revisão da Posição por Vendas (2026-12-15): consultas por SKU exato (cod) em Sale/Return
-- (getReplenishmentPorVendas, getStockAging, compras-inteligencia.ts) rodavam sem nenhum índice
-- cobrindo esse campo isoladamente. Migration só aditiva (nenhuma alteração de dado, nenhuma
-- coluna removida).

-- CreateIndex
CREATE INDEX "Sale_cod_idx" ON "Sale"("cod");

-- CreateIndex
CREATE INDEX "Return_cod_idx" ON "Return"("cod");

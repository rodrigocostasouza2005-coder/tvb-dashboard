-- Módulo Metas Comerciais (2026-12-11, pedido do Rodrigo) — tabelas novas, aditivas, sem
-- alterar nenhuma coluna existente. Reversível com DROP TABLE das duas (ordem: historico antes
-- da principal, por causa da FK).

-- CreateTable
CREATE TABLE "MetaComercial" (
    "id" TEXT NOT NULL,
    "ano" INTEGER NOT NULL,
    "mes" INTEGER NOT NULL,
    "storeId" TEXT NOT NULL,
    "valorMeta" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "criadoPor" TEXT,
    "atualizadoPor" TEXT,

    CONSTRAINT "MetaComercial_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaComercialHistorico" (
    "id" TEXT NOT NULL,
    "metaComercialId" TEXT NOT NULL,
    "valorAnterior" DOUBLE PRECISION,
    "valorNovo" DOUBLE PRECISION,
    "alteradoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "alteradoPor" TEXT,

    CONSTRAINT "MetaComercialHistorico_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MetaComercial_storeId_ano_mes_key" ON "MetaComercial"("storeId", "ano", "mes");

-- CreateIndex
CREATE INDEX "MetaComercial_ano_mes_idx" ON "MetaComercial"("ano", "mes");

-- CreateIndex
CREATE INDEX "MetaComercialHistorico_metaComercialId_idx" ON "MetaComercialHistorico"("metaComercialId");

-- AddForeignKey
ALTER TABLE "MetaComercial" ADD CONSTRAINT "MetaComercial_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaComercialHistorico" ADD CONSTRAINT "MetaComercialHistorico_metaComercialId_fkey" FOREIGN KEY ("metaComercialId") REFERENCES "MetaComercial"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

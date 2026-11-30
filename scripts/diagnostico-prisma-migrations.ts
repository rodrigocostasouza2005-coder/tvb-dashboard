// Diagnostico temporario, somente leitura - verificar o estado real da tabela _prisma_migrations
// em producao antes de ligar "prisma migrate deploy" no build (pedido do Rodrigo, 2026-11-30).
// Objetivo: descobrir se alguma migration foi aplicada manualmente (fora do fluxo oficial do
// Prisma) e por isso nao esta registrada aqui - isso e exatamente o que aconteceu com
// 20261123160000_raise_grao_classificacao_produto_cor (aplicada via script de backfill) e
// possivelmente 20261125170000_revert_classificacao_produto_para_cod (aplicada durante o
// incidente). Remover este script depois de usado.
import { prisma } from "@/lib/prisma";
import { readdirSync } from "fs";
import { join } from "path";

async function main() {
  const rows = await prisma.$queryRawUnsafe<
    { migration_name: string; finished_at: Date | null; rolled_back_at: Date | null; logs: string | null }[]
  >(`SELECT migration_name, finished_at, rolled_back_at, logs FROM "_prisma_migrations" ORDER BY started_at ASC`);
  console.log("=== _prisma_migrations (producao) ===");
  console.log(JSON.stringify(rows, null, 2));

  const pastas = readdirSync(join(process.cwd(), "prisma", "migrations"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  console.log("=== Pastas em prisma/migrations/ (ordem alfabetica/cronologica) ===");
  console.log(JSON.stringify(pastas, null, 2));

  const aplicadas = new Set(rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name));
  const faltando = pastas.filter((p) => !aplicadas.has(p));
  console.log("=== Pastas SEM registro de aplicacao bem-sucedida em _prisma_migrations ===");
  console.log(JSON.stringify(faltando, null, 2));

  // Estado real do schema (coluna cor existe? cod existe?) pra cruzar com o que a tabela de
  // controle do Prisma acha que esta aplicado.
  const colunas = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'ClassificacaoProduto' ORDER BY column_name`
  );
  console.log("=== Colunas reais de ClassificacaoProduto ===");
  console.log(JSON.stringify(colunas.map((c) => c.column_name), null, 2));

  // Verificar se as tabelas/coluna da migration 20261127170000_add_crescimento_premissas
  // (nao registrada em _prisma_migrations) ja existem de verdade em producao.
  const tabelasCrescimento = await prisma.$queryRawUnsafe<{ table_name: string }[]>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('CrescimentoCenario','CrescimentoAjusteLoja','CrescimentoAjusteGrupo','CrescimentoAjusteMensal')`
  );
  console.log("=== Tabelas de Crescimento existentes em producao ===");
  console.log(JSON.stringify(tabelasCrescimento.map((t) => t.table_name), null, 2));

  const colunaCenarioAtivo = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'MapaComprasConfig' AND column_name = 'cenarioAtivo'`
  );
  console.log("=== MapaComprasConfig.cenarioAtivo existe? ===");
  console.log(JSON.stringify(colunaCenarioAtivo, null, 2));

  await prisma.$disconnect();
}
main();

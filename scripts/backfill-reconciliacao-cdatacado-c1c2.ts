// Backfill: preenche Return.vinculoSaleId pros pares C1/C2 confirmados na reconciliação
// Sale(fatura)<->Return(vendaspdv) do canal cd-atacado (Etapa 8, 2026-12-02).
//
// Contexto: pro canal cd-atacado, Sale.dapicVendaId vem de /faturas (Fatura.Id) e
// Return.dapicVendaId vem de /vendaspdv (VendaPdv.Id) — espaços de Id DIFERENTES, sem chave
// compartilhada direta (dapicVendaId coincide entre os dois lados só por acaso numérico). O
// vínculo real foi encontrado via Cliente.Id + cronologia + produto/tamanho + valor(-frete),
// fora deste script — ver docs/etapa8-reconciliacao-cdatacado-detalhamento.md e
// src/lib/reconciliacao/sale-return-cdatacado.ts. Este script só EXECUTA a gravação, lendo os
// pares já classificados do JSON estático em scripts/data/ (sem Cliente.Id — só chaves técnicas).
//
// Localiza as linhas reais no banco por (storeId, dapicVendaId, itemIndex) — tentando os DOIS
// storeIds possíveis pro canal cd-atacado (site e atacado, ver resolveStoreId em sync-runner.ts),
// já que a tabela de preço real decide qual dos dois foi usado no sync e pode não bater 100% com
// o que foi inferido durante a coleta.
//
// Idempotente: um Return que já tem vinculoSaleId preenchido não é reprocessado.
//
// Uso:
//   npx tsx scripts/backfill-reconciliacao-cdatacado-c1c2.ts --dry-run   (padrão — não grava nada)
//   npx tsx scripts/backfill-reconciliacao-cdatacado-c1c2.ts --apply     (grava de verdade)
//   npx tsx scripts/backfill-reconciliacao-cdatacado-c1c2.ts --apply --file scripts/data/reconciliacao-cdatacado-c1c2-2026-12-02.json
import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";

type ParConfirmado = {
  tier: "C1" | "C2";
  freteAbsorvido: number;
  sale: { storeId: string; dapicVendaId: number; itemIndex: number };
  return: { storeId: string; dapicVendaId: number; itemIndex: number };
};

function parseArgs(argv: string[]) {
  const apply = argv.includes("--apply");
  const fileArgIdx = argv.indexOf("--file");
  const file = fileArgIdx >= 0 ? argv[fileArgIdx + 1] : null;
  return { apply, file };
}

function findLatestDataFile(): string {
  const dir = path.join(__dirname, "data");
  const candidatos = fs
    .readdirSync(dir)
    .filter((f) => /^reconciliacao-cdatacado-c1c2-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort(); // ISO date no nome -> ordem lexicográfica = ordem cronológica
  if (candidatos.length === 0) {
    throw new Error(`Nenhum arquivo reconciliacao-cdatacado-c1c2-<data>.json encontrado em ${dir}`);
  }
  return path.join(dir, candidatos[candidatos.length - 1]);
}

async function resolveStoreIdsCdAtacado(): Promise<string[]> {
  const stores = await prisma.store.findMany({ where: { code: { in: ["CD", "ATACADO"] } }, select: { id: true, code: true } });
  const ids = stores.map((s) => s.id);
  if (ids.length === 0) throw new Error('Nenhum Store com code "CD"/"ATACADO" encontrado no banco — confira o ambiente (dev/produção).');
  return ids;
}

async function main() {
  const { apply, file } = parseArgs(process.argv.slice(2));
  const dataFile = file ?? findLatestDataFile();
  console.log(`Lendo pares de ${dataFile}...`);
  const pares: ParConfirmado[] = JSON.parse(fs.readFileSync(dataFile, "utf8"));
  console.log(`${pares.length} pares C1/C2 no arquivo (C1: ${pares.filter((p) => p.tier === "C1").length}, C2: ${pares.filter((p) => p.tier === "C2").length}).`);
  console.log(apply ? "MODO: APLICAR (vai gravar vinculoSaleId de verdade)" : "MODO: DRY-RUN (só simula, nada é gravado — use --apply para gravar)");

  const storeIdsPossiveis = await resolveStoreIdsCdAtacado();
  console.log(`storeIds candidatos pro canal cd-atacado: ${storeIdsPossiveis.join(", ")}`);

  let saleEncontrada = 0;
  let saleNaoEncontrada = 0;
  let returnEncontrado = 0;
  let returnNaoEncontrado = 0;
  let returnJaVinculado = 0;
  let vinculosGravados = 0;
  const falhas: string[] = [];

  for (const par of pares) {
    const sale = await prisma.sale.findFirst({
      where: { storeId: { in: storeIdsPossiveis }, dapicVendaId: par.sale.dapicVendaId, itemIndex: par.sale.itemIndex },
      select: { id: true },
    });
    if (!sale) {
      saleNaoEncontrada++;
      falhas.push(`Sale não encontrada: dapicVendaId=${par.sale.dapicVendaId} itemIndex=${par.sale.itemIndex} (tier ${par.tier})`);
      continue;
    }
    saleEncontrada++;

    const ret = await prisma.return.findFirst({
      where: { storeId: { in: storeIdsPossiveis }, dapicVendaId: par.return.dapicVendaId, itemIndex: par.return.itemIndex },
      select: { id: true, vinculoSaleId: true },
    });
    if (!ret) {
      returnNaoEncontrado++;
      falhas.push(`Return não encontrado: dapicVendaId=${par.return.dapicVendaId} itemIndex=${par.return.itemIndex} (tier ${par.tier})`);
      continue;
    }
    returnEncontrado++;

    if (ret.vinculoSaleId) {
      returnJaVinculado++;
      continue; // idempotente — já vinculado (nesta rodada ou numa anterior), não reprocessa
    }

    if (apply) {
      await prisma.return.update({ where: { id: ret.id }, data: { vinculoSaleId: sale.id } });
    }
    vinculosGravados++;
  }

  console.log("\n=== RESUMO ===");
  console.log(`Sale encontrada: ${saleEncontrada} | Sale NÃO encontrada: ${saleNaoEncontrada}`);
  console.log(`Return encontrado: ${returnEncontrado} | Return NÃO encontrado: ${returnNaoEncontrado}`);
  console.log(`Return já vinculado antes (pulado): ${returnJaVinculado}`);
  console.log(`Vínculos ${apply ? "gravados" : "que SERIAM gravados (dry-run)"}: ${vinculosGravados}`);
  if (falhas.length > 0) {
    console.log(`\n${falhas.length} falhas de lookup (primeiras 20):`);
    for (const f of falhas.slice(0, 20)) console.log(`  - ${f}`);
  }
}

main()
  .catch((e) => {
    console.error("ERRO:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

/**
 * Diagnostico temporario, SOMENTE LEITURA (zero update/create/delete) — Etapa 8: reconcilia a
 * divergencia entre a contagem real de orfaos no banco (Etapa 6/7, 2026-11-13: 371 pedidos) e a
 * releitura direta da API do DAPIC feita em outra investigacao (2026-11-30: 675 pedidos, mesmo
 * periodo declarado 2025-11-26 a 2026-11-12). Hipoteses a testar:
 *  (1) Etapa 6/7 nunca tiveram filtro de periodo — o "periodo" era so a faixa de returnDate
 *      resultante, nao um filtro de busca. 17 dias se passaram desde 13/11, entao o total de
 *      orfaos hoje deve ser maior que 371 so por acumulo.
 *  (2) Sale.dapicVendaId (cd-atacado) = Fatura.Id (/faturas) e Return.dapicVendaId (cd-atacado)
 *      = VendaPdv.Id (/vendaspdv) sao espacos de Id DISJUNTOS por construcao (ver sync-runner.ts
 *      linhas ~337 e ~792) — reconciliar por dapicVendaId pode estar classificando quase TODO
 *      Return do canal como "orfao" (nao e um bug recem-achado, pode ser so como a Etapa 6/7
 *      sempre funcionou), em vez de medir um subconjunto problematico.
 *  (3) Pode haver gap real de sync (sync-runner so grava Status==="Fechada", e cancelamento
 *      zera DataFechamento) fazendo a API ter mais linhas de devolucao do que o banco.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const PERIODO_INICIO = new Date("2025-11-26T00:00:00Z");
const PERIODO_FIM = new Date("2026-11-12T23:59:59Z");

async function main() {
  const stores = await prisma.store.findMany({ select: { id: true, name: true, displayGroup: true } });
  const cdAtacadoStoreIds = stores.filter((s) => (s.displayGroup ?? s.name) === "TVB Site e Atacado").map((s) => s.id);
  console.log(`storeIds do canal "TVB Site e Atacado": ${JSON.stringify(cdAtacadoStoreIds)}`);

  // --- (2) sanity check: espaco de Id de Sale vs Return pro canal, disjunto ou nao ---
  const saleIdsCdAtacado = await prisma.sale.findMany({
    where: { storeId: { in: cdAtacadoStoreIds } },
    select: { dapicVendaId: true },
    distinct: ["dapicVendaId"],
  });
  const returnIdsCdAtacado = await prisma.return.findMany({
    where: { storeId: { in: cdAtacadoStoreIds }, dapicVendaId: { not: null } },
    select: { dapicVendaId: true },
    distinct: ["dapicVendaId"],
  });
  const saleIdSet = new Set(saleIdsCdAtacado.map((s) => s.dapicVendaId));
  const returnIdSet = new Set(returnIdsCdAtacado.map((r) => r.dapicVendaId as number));
  const interseccao = [...returnIdSet].filter((id) => saleIdSet.has(id));
  console.log(`\n=== (2) Espaco de Id — Sale.dapicVendaId x Return.dapicVendaId (canal cd-atacado, all-time) ===`);
  console.log(`dapicVendaId distintos em Sale (cd-atacado): ${saleIdSet.size} (min=${Math.min(...saleIdSet)}, max=${Math.max(...saleIdSet)})`);
  console.log(`dapicVendaId distintos em Return (cd-atacado): ${returnIdSet.size} (min=${Math.min(...returnIdSet)}, max=${Math.max(...returnIdSet)})`);
  console.log(`Interseccao (mesmo dapicVendaId aparece em Sale E Return do canal): ${interseccao.length} valores — ${JSON.stringify(interseccao.slice(0, 20))}${interseccao.length > 20 ? " ..." : ""}`);

  // --- (1) reproducao exata da Etapa 6/7: orfaos all-time, sem filtro de periodo ---
  const returnsAllTime = await prisma.return.findMany({
    where: { status: { not: "Cancelada" }, dapicVendaId: { not: null } },
    select: { storeId: true, dapicVendaId: true, returnDate: true },
  });
  const vendaIdsAllTime = [...new Set(returnsAllTime.map((r) => r.dapicVendaId as number))];
  const salesAllTime = await prisma.sale.findMany({
    where: { dapicVendaId: { in: vendaIdsAllTime } },
    select: { dapicVendaId: true },
    distinct: ["dapicVendaId"],
  });
  const vendaIdsComSaleAllTime = new Set(salesAllTime.map((s) => s.dapicVendaId));
  const orfaosAllTime = returnsAllTime.filter((r) => !vendaIdsComSaleAllTime.has(r.dapicVendaId as number));
  const orfaosCdAtacadoAllTime = orfaosAllTime.filter((r) => cdAtacadoStoreIds.includes(r.storeId));
  const vendaIdsDistintosOrfaosAllTime = new Set(orfaosCdAtacadoAllTime.map((r) => r.dapicVendaId as number));
  console.log(`\n=== (1) Reproducao Etapa 6/7 HOJE (sem filtro de periodo, all-time) ===`);
  console.log(`Linhas orfas cd-atacado (hoje): ${orfaosCdAtacadoAllTime.length} | pedidos distintos: ${vendaIdsDistintosOrfaosAllTime.size}`);
  console.log(`(Etapa 6/7 original, 2026-11-13: 507 linhas / 371 pedidos)`);

  // --- total de Return (qualquer status) pro canal, SEM filtro de periodo (universo completo) ---
  const totalReturnCdAtacadoAllTime = await prisma.return.count({ where: { storeId: { in: cdAtacadoStoreIds } } });
  const totalReturnCdAtacadoNaoCancelada = await prisma.return.count({ where: { storeId: { in: cdAtacadoStoreIds }, status: { not: "Cancelada" } } });
  console.log(`\nTotal Return cd-atacado all-time (qualquer status): ${totalReturnCdAtacadoAllTime}`);
  console.log(`Total Return cd-atacado all-time (nao cancelada): ${totalReturnCdAtacadoNaoCancelada}`);

  // --- (3) mesma janela declarada pela Etapa 7-redone (2025-11-26 a 2026-11-12), comparavel com os 909/675 lidos direto da API ---
  const returnsNoPeriodo = await prisma.return.findMany({
    where: { storeId: { in: cdAtacadoStoreIds }, returnDate: { gte: PERIODO_INICIO, lte: PERIODO_FIM } },
    select: { dapicVendaId: true, status: true, returnDate: true },
  });
  const pedidosDistintosNoPeriodo = new Set(returnsNoPeriodo.map((r) => r.dapicVendaId));
  console.log(`\n=== (3) Return cd-atacado NO BANCO, periodo 2025-11-26 a 2026-11-12 (comparavel aos 909 linhas/675 pedidos lidos direto da API do DAPIC) ===`);
  console.log(`Linhas de Return no banco nesse periodo: ${returnsNoPeriodo.length} | pedidos distintos: ${pedidosDistintosNoPeriodo.size}`);
  console.log(`Por status: ${JSON.stringify(Object.fromEntries([...new Set(returnsNoPeriodo.map((r) => r.status))].map((st) => [st, returnsNoPeriodo.filter((r) => r.status === st).length])))}`);

  // orfaos (via dapicVendaId) restritos a esse mesmo periodo, pra comparar com o 371 historico em base igual
  const orfaosNoPeriodo = orfaosCdAtacadoAllTime.filter((r) => r.returnDate >= PERIODO_INICIO && r.returnDate <= PERIODO_FIM);
  const pedidosOrfaosNoPeriodo = new Set(orfaosNoPeriodo.map((r) => r.dapicVendaId));
  console.log(`\nOrfaos (dapicVendaId sem Sale) RESTRITOS a esse periodo: ${orfaosNoPeriodo.length} linhas | ${pedidosOrfaosNoPeriodo.size} pedidos distintos`);

  console.log("\n(Diagnostico concluido — somente leitura, nenhum registro foi alterado.)");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

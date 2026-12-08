// Só leitura. Segunda passada da auditoria pedida pelo Rodrigo (2026-12-08) — a 1ª rodada achou
// candidatos pros padrões (b)/(c)/(d)/(e), mas não achou (a) "produto antigo e estável" porque o
// critério original exigia ZERO dia zerado em QUALQUER posição do cod inteiro (loja+CD juntos),
// quase impossível numa base de varejo real. Esta versão restringe a checagem de "sem zerada" só
// à posição loja+cod específica (não ao cod inteiro), e exige venda espalhada em várias semanas
// (não um pico único) — critério mais realista pro caso "comum, sem nada de especial".
// NUNCA escreve nada — só SELECT via Prisma + chamada direta à função real do motor.
import { prisma } from "@/lib/prisma";
import { getReplenishmentPorVendas } from "@/lib/metrics/estoque";
import { getMovimentacoesRecomendadas } from "@/lib/metrics/distribuicao-estoque";

function linha(char = "=", n = 100) {
  console.log(char.repeat(n));
}

async function acharCandidatoEstavel() {
  const agora = new Date();
  const desde56 = new Date(agora.getTime() - 56 * 86_400_000);

  // Vendas por storeId+cod nas últimas 8 semanas — candidato precisa vender de forma espalhada
  // (não um pico), volume moderado, SKU maduro (>=56 dias desde a 1ª venda NESSA loja).
  const vendasPorLojaCod = await prisma.sale.groupBy({
    by: ["storeId", "cod"],
    where: { status: { not: "Cancelada" }, saleDate: { gte: desde56 } },
    _sum: { quantidade: true },
    _count: true,
  });

  const candidatosOrdenados = vendasPorLojaCod
    .filter((v) => (v._sum.quantidade ?? 0) >= 6 && (v._sum.quantidade ?? 0) <= 30 && v._count >= 5)
    .sort((a, b) => (b._sum.quantidade ?? 0) - (a._sum.quantidade ?? 0));

  console.log(`[busca a v2] ${candidatosOrdenados.length} par(es) loja+cod candidato(s) após filtro de volume/contagem.`);

  const conhecidos = ["grafite", "legend mar", "ultra light", "midnight", "veludo caramelo"];
  // Exclui os cods já usados nos outros 4 casos desta mesma auditoria (1ª rodada), pra não repetir
  // o mesmo SKU em dois padrões diferentes do relatório: (b)=903, (c)=4233, (d)=3496, (e)=975.
  const codsJaUsados = new Set(["903", "4233", "3496", "975"]);

  for (const v of candidatosOrdenados) {
    if (codsJaUsados.has(v.cod)) continue;
    const primeira = await prisma.sale.aggregate({
      where: { status: { not: "Cancelada" }, storeId: v.storeId, cod: v.cod },
      _min: { saleDate: true },
    });
    if (!primeira._min.saleDate) continue;
    const diasDesdePrimeira = Math.floor((agora.getTime() - primeira._min.saleDate.getTime()) / 86_400_000);
    if (diasDesdePrimeira < 56) continue;

    const snap = await prisma.stockSnapshot.findUnique({ where: { storeId_cod: { storeId: v.storeId, cod: v.cod } } });
    if (!snap || snap.quantidadeDisponivel <= 0) continue;

    const nomeLower = `${snap.produto} ${snap.cor ?? ""} ${snap.colecao ?? ""}`.toLowerCase();
    if (conhecidos.some((k) => nomeLower.includes(k))) continue;

    const diario = await prisma.stockSnapshotDiario.findMany({
      where: { storeId: v.storeId, cod: v.cod, data: { gte: desde56 } },
      orderBy: { data: "asc" },
      select: { data: true, quantidadeDisponivel: true },
    });
    // StockSnapshotDiario só existe desde 2026-11-23 (~16 dias até hoje) — exigir 40 registros
    // pra 1 loja+cod era impossível (bug da 1ª tentativa). 10 já é cobertura boa o suficiente.
    if (diario.length < 10) continue;
    const teveZero = diario.some((d) => d.quantidadeDisponivel === 0);
    if (teveZero) continue; // sem ruptura no meio — caso estável de verdade, não o padrão (b)/(d)

    // Venda espalhada: pelo menos 4 semanas distintas com venda > 0 (não um único pico).
    const vendasDiarias = await prisma.sale.findMany({
      where: { status: { not: "Cancelada" }, storeId: v.storeId, cod: v.cod, saleDate: { gte: desde56 } },
      select: { saleDate: true, quantidade: true },
    });
    const semanasComVenda = new Set(vendasDiarias.map((s) => Math.floor(s.saleDate.getTime() / (7 * 86_400_000))));
    if (semanasComVenda.size < 4) continue;

    console.log(
      `[busca a v2] CANDIDATO: ${snap.produto} | cor=${snap.cor} | tam=${snap.tamanho} | cod=${v.cod} | storeId=${v.storeId} | vendido56d=${v._sum.quantidade} | semanasComVenda=${semanasComVenda.size} | diasDesdePrimeiraVendaNessaLoja=${diasDesdePrimeira} | estoqueAtual=${snap.quantidadeDisponivel}`
    );
    return { cod: v.cod, produto: snap.produto, cor: snap.cor, storeId: v.storeId, storeName: (await prisma.store.findUnique({ where: { id: v.storeId } }))?.name };
  }
  console.log("[busca a v2] nenhum candidato encontrado.");
  return null;
}

async function dumpDadoBrutoPorCod(cod: string) {
  const agora = new Date();
  const desde = (dias: number) => new Date(agora.getTime() - dias * 86_400_000);

  const stock = await prisma.stockSnapshot.findMany({
    where: { cod },
    include: { store: { select: { name: true, code: true } } },
  });
  console.log(`  Estoque atual (StockSnapshot) cod=${cod}:`);
  for (const s of stock) {
    console.log(`    ${s.store.name} (${s.store.code}) | tamanho=${s.tamanho} | disponível=${s.quantidadeDisponivel} | colecao=${s.colecao}`);
  }

  const primeiraVenda = await prisma.sale.aggregate({
    where: { status: { not: "Cancelada" }, cod },
    _min: { saleDate: true },
    _sum: { quantidade: true },
  });
  console.log(`  1ª venda histórica (todo canal): ${primeiraVenda._min.saleDate?.toISOString() ?? "nunca"} | total vendido histórico=${primeiraVenda._sum.quantidade ?? 0}`);

  for (const janela of [7, 14, 30, 56, 90]) {
    const v = await prisma.sale.aggregate({
      where: { status: { not: "Cancelada" }, cod, saleDate: { gte: desde(janela) } },
      _sum: { quantidade: true },
    });
    console.log(`    vendas últimos ${janela}d: ${v._sum.quantidade ?? 0}`);
  }

  const diarioSimples = await prisma.stockSnapshotDiario.findMany({
    where: { cod, data: { gte: desde(60) } },
    orderBy: { data: "asc" },
    select: { storeId: true, data: true, quantidadeDisponivel: true },
  });
  const storeIds = [...new Set(diarioSimples.map((d) => d.storeId))];
  const stores = await prisma.store.findMany({ where: { id: { in: storeIds } }, select: { id: true, name: true } });
  const nomeStore = new Map(stores.map((s) => [s.id, s.name]));
  console.log(`  StockSnapshotDiario (últimos 60 dias), ${diarioSimples.length} registro(s):`);
  const porLoja = new Map<string, { data: Date; qtd: number }[]>();
  for (const d of diarioSimples) {
    const arr = porLoja.get(d.storeId) ?? [];
    arr.push({ data: d.data, qtd: d.quantidadeDisponivel });
    porLoja.set(d.storeId, arr);
  }
  for (const [storeId, arr] of porLoja) {
    const serie = arr
      .sort((a, b) => a.data.getTime() - b.data.getTime())
      .map((p) => `${p.data.toISOString().slice(5, 10)}:${p.qtd}`)
      .join(" ");
    console.log(`    ${nomeStore.get(storeId) ?? storeId}: ${serie}`);
  }
}

async function dumpReplenishmentPorCod(cod: string, label: string) {
  const vendas = await getReplenishmentPorVendas({});
  const linhas = vendas.filter((r) => r.cod === cod);
  console.log(`\n--- getReplenishmentPorVendas (função REAL) para cod=${cod} (${label}) ---`);
  if (linhas.length === 0) {
    console.log("  (nenhuma linha retornada — não entrou nos candidatos, ou precisaRepor=false em todas as lojas)");
  }
  for (const r of linhas) {
    console.log(
      `  loja=${r.storeName} | disp=${r.quantidadeDisponivel} | vendasNoPeriodo(56d)=${r.vendasNoPeriodo} | diasComDado=${r.diasComDado} | mediaVendaSemanal=${r.mediaVendaSemanal} | semGiroNoPeriodo=${r.semGiroNoPeriodo} | precisaRepor=${r.precisaRepor} | FALTA(qtd sugerida)=${r.falta} | estoqueNaOrigem(CD)=${r.estoqueNaOrigem}`
    );
  }
}

async function dumpMovimentacoesPorBusca(busca: string, label: string) {
  const r = await getMovimentacoesRecomendadas({ busca });
  console.log(`\n--- getMovimentacoesRecomendadas({ busca: "${busca}" }) (função REAL) (${label}) ---`);
  console.log(`  total antes do filtro=${r.totalAntesDoFiltro} | movimentacoes=${r.movimentacoes.length} | manter=${r.manter.length} | necessidadesNaoAtendidas=${r.necessidadesNaoAtendidas.length}`);
  for (const m of r.movimentacoes) {
    console.log(
      `  [MOV] ${m.produto} cor=${m.cor} tam=${m.tamanho} cod=${m.cod} tipo=${m.tipoMovimentacao} prioridade=${m.prioridade} confianca=${m.confianca} QTD=${m.quantidadeSugerida}`
    );
    console.log(
      `        origem=${m.origemNome}(${m.estoqueOrigemAntes}->${m.estoqueOrigemDepois}) destino=${m.destinoNome}(${m.estoqueDestinoAntes}->${m.estoqueDestinoDepois}) giroOrigemDia=${m.giroOrigemDia} giroDestinoDia=${m.giroDestinoDia}`
    );
    console.log(`        justificativa: ${m.justificativa.join(" | ")}`);
  }
  for (const n of r.necessidadesNaoAtendidas) {
    console.log(
      `  [NECESSIDADE NAO ATENDIDA] ${n.produto} cor=${n.cor} tam=${n.tamanho} cod=${n.cod} posicao=${n.posicaoNome} necessidadeRestante=${n.necessidadeRestante} diagnostico=${n.diagnostico}`
    );
  }
  for (const k of r.manter) {
    console.log(`  [MANTER] ${k.produto} cor=${k.cor} tam=${k.tamanho} cod=${k.cod} posicao=${k.posicaoNome} estoqueAtual=${k.estoqueAtual} diagnostico=${k.diagnostico} necessidadeReposicao=${k.necessidadeReposicao ?? false}`);
  }
}

async function main() {
  linha("#");
  console.log("AUDITORIA 5 CASOS — PASSO EXTRA — achar caso (a) ESTÁVEL");
  linha("#");
  const cand = await acharCandidatoEstavel();
  if (!cand) {
    console.log("SEM CANDIDATO (a) — critério ainda estrito demais, reportar como não encontrado.");
    return;
  }
  linha("-");
  console.log(`CASO (a) ESTÁVEL — produto="${cand.produto}" cor=${cand.cor} cod=${cand.cod} loja=${cand.storeName}`);
  linha("-");
  await dumpDadoBrutoPorCod(cand.cod);
  await dumpReplenishmentPorCod(cand.cod, "(a) ESTÁVEL");
  if (cand.produto) await dumpMovimentacoesPorBusca(cand.produto, "(a) ESTÁVEL");
  linha("#");
  console.log("FIM");
  linha("#");
}

main()
  .catch((e) => {
    console.error("ERRO:", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());

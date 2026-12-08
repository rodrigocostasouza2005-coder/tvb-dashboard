// Só leitura. Investigação dos 3 casos reais reportados pelo Rodrigo (2026-12-08) de recomendação
// de reposição/transferência que ele considera ERRADA:
//   1. "Classic ... Grafite" — Leblon zerada, voltou a vender bem nos últimos 6 dias, sugestão
//      pede só 1 unidade (parece subestimação).
//   2. "Legend Mar" tamanho 40 — sugestão de mandar 14 unidades (ele considera errado).
//   3. "Ultra Light SS Midnight SS" tamanho 40 — sugestão de mandar 11 unidades (ele considera
//      errado).
// Objetivo: rodar a função REAL (getMovimentacoesRecomendadas / calcularMovimentacoes, em
// src/lib/metrics/distribuicao-estoque.ts; e getReplenishment/getReplenishmentPorVendas em
// estoque.ts, só por exclusão) contra o dado REAL de produção, e dumpar os números/entradas que
// alimentam a conta, pra achar causa raiz (lógica vs. dado desatualizado). NUNCA escreve nada.
import { prisma } from "@/lib/prisma";
import { getMovimentacoesRecomendadas } from "@/lib/metrics/distribuicao-estoque";
import { getReplenishment, getReplenishmentPorVendas } from "@/lib/metrics/estoque";

function linha(char = "=", n = 90) {
  console.log(char.repeat(n));
}

async function dumpMovimentacoes(busca: string) {
  linha();
  console.log(`getMovimentacoesRecomendadas({ busca: "${busca}" }) — FUNÇÃO REAL, dado de produção AGORA`);
  linha();
  const r = await getMovimentacoesRecomendadas({ busca });
  console.log(`Total antes do filtro: ${r.totalAntesDoFiltro} | movimentações: ${r.movimentacoes.length} | manter: ${r.manter.length} | necessidadesNaoAtendidas: ${r.necessidadesNaoAtendidas.length}`);

  for (const m of r.movimentacoes) {
    console.log(
      `\n[MOVIMENTAÇÃO] ${m.produto} | cor=${m.cor} | tam=${m.tamanho} | cod=${m.cod} | tipo=${m.tipoMovimentacao} | classificacao=${m.classificacao} | prioridade=${m.prioridade} | confianca=${m.confianca}`
    );
    console.log(`  origem=${m.origemNome} (${m.estoqueOrigemAntes} -> ${m.estoqueOrigemDepois}) destino=${m.destinoNome} (${m.estoqueDestinoAntes} -> ${m.estoqueDestinoDepois})`);
    console.log(`  QUANTIDADE SUGERIDA = ${m.quantidadeSugerida}`);
    console.log(`  coberturaOrigem ${m.coberturaOrigemAntes} -> ${m.coberturaOrigemDepois} | coberturaDestino ${m.coberturaDestinoAntes} -> ${m.coberturaDestinoDepois}`);
    console.log(`  vendasOrigem30/90=${m.vendasOrigem30}/${m.vendasOrigem90} | vendasDestino30/90=${m.vendasDestino30}/${m.vendasDestino90}`);
    console.log(`  giroOrigemDia=${m.giroOrigemDia} giroDestinoDia=${m.giroDestinoDia}`);
    console.log(`  justificativa: ${m.justificativa.join(" | ")}`);
    console.log(`  avisos: ${m.avisos.join(" | ") || "(nenhum)"}`);
  }

  for (const n of r.necessidadesNaoAtendidas) {
    console.log(
      `\n[NECESSIDADE NÃO ATENDIDA] ${n.produto} | cor=${n.cor} | tam=${n.tamanho} | cod=${n.cod} | posicao=${n.posicaoNome} | necessidadeRestante=${n.necessidadeRestante} | diagnostico=${n.diagnostico} | producaoEmAndamento=${JSON.stringify(n.producaoEmAndamento ?? null)}`
    );
  }

  for (const k of r.manter) {
    console.log(
      `\n[MANTER] ${k.produto} | cor=${k.cor} | tam=${k.tamanho} | cod=${k.cod} | posicao=${k.posicaoNome} | estoqueAtual=${k.estoqueAtual} | diagnostico=${k.diagnostico} | necessidadeReposicao=${k.necessidadeReposicao ?? false}`
    );
    console.log(`  motivo: ${k.motivo.join(" | ")}`);
  }
}

async function dumpReposicao(nomeBusca: string) {
  linha();
  console.log(`getReplenishment / getReplenishmentPorVendas — filtrando por nome contendo "${nomeBusca}" (pós-fetch)`);
  linha();
  const [min, vendas] = await Promise.all([getReplenishment({}), getReplenishmentPorVendas({})]);
  const nb = nomeBusca.toLowerCase();
  const minF = min.filter((r) => r.produto.toLowerCase().includes(nb));
  const vendasF = vendas.filter((r) => r.produto.toLowerCase().includes(nb));
  console.log(`modo MINIMO — ${minF.length} linha(s):`);
  for (const r of minF) {
    console.log(
      `  ${r.storeName} | ${r.produto} | tam=${r.tamanho} | disp=${r.quantidadeDisponivel} | minimo=${r.estoqueMinimo} | FALTA=${r.falta} | origem=${r.origemSugerida} | estoqueNaOrigem=${r.estoqueNaOrigem}`
    );
  }
  console.log(`modo VENDAS — ${vendasF.length} linha(s):`);
  for (const r of vendasF) {
    console.log(
      `  ${r.storeName} | ${r.produto} | tam=${r.tamanho} | disp=${r.quantidadeDisponivel} | mediaVendaSemanal=${r.mediaVendaSemanal} | diasComDado=${r.diasComDado} | semGiroNoPeriodo=${r.semGiroNoPeriodo} | precisaRepor=${r.precisaRepor} | NECESSIDADE(falta)=${r.falta} | origem=${r.origemSugerida} | estoqueNaOrigem=${r.estoqueNaOrigem}`
    );
  }
}

async function dumpDadoBrutoPorCod(cod: string, produtoLabel: string) {
  linha("-");
  console.log(`DADO BRUTO — cod=${cod} (${produtoLabel})`);
  linha("-");
  const agora = new Date();
  const desde = (dias: number) => new Date(agora.getTime() - dias * 86_400_000);

  const stock = await prisma.stockSnapshot.findMany({
    where: { cod },
    include: { store: { select: { name: true, code: true } } },
  });
  console.log("Estoque atual (StockSnapshot) por loja:");
  for (const s of stock) {
    console.log(`  ${s.store.name} (${s.store.code}) | tamanho=${s.tamanho} | disponível=${s.quantidadeDisponivel} | minimoDapic=${s.estoqueMinimo} | syncedAt=${s.syncedAt.toISOString()}`);
  }

  for (const janela of [6, 10, 30, 60, 90]) {
    const vendas = await prisma.sale.groupBy({
      by: ["storeId"],
      where: { status: { not: "Cancelada" }, cod, saleDate: { gte: desde(janela) } },
      _sum: { quantidade: true },
    });
    const devol = await prisma.return.groupBy({
      by: ["storeId"],
      where: { status: { not: "Cancelada" }, cod, returnDate: { gte: desde(janela) } },
      _sum: { quantidade: true },
    });
    const storeIds = [...new Set([...vendas.map((v) => v.storeId), ...devol.map((d) => d.storeId)])];
    const stores = await prisma.store.findMany({ where: { id: { in: storeIds } }, select: { id: true, name: true } });
    const nomeDe = new Map(stores.map((s) => [s.id, s.name]));
    console.log(`Vendas líquidas últimos ${janela} dias, por loja:`);
    for (const v of vendas) {
      const dv = devol.find((d) => d.storeId === v.storeId)?._sum.quantidade ?? 0;
      console.log(`  ${nomeDe.get(v.storeId) ?? v.storeId}: venda=${v._sum.quantidade ?? 0} devolucao=${dv} líquido=${Math.max(0, (v._sum.quantidade ?? 0) - dv)}`);
    }
    if (vendas.length === 0) console.log("  (nenhuma venda)");
  }

  const primeiraVenda = await prisma.sale.aggregate({
    where: { status: { not: "Cancelada" }, cod },
    _min: { saleDate: true },
  });
  console.log(`1ª venda (histórico completo, qualquer loja): ${primeiraVenda._min.saleDate?.toISOString() ?? "NUNCA"}`);

  // Série diária de estoque (StockSnapshotDiario, existe desde 2026-11-19) — pra checar se a loja
  // ficou com estoque zerado por boa parte da janela de 30 dias (diluindo velocidadeDiaria mesmo
  // com venda forte recente).
  const diario = await prisma.stockSnapshotDiario.findMany({
    where: { cod, data: { gte: desde(30) } },
    include: { store: { select: { name: true } } },
    orderBy: { data: "asc" },
  });
  console.log(`StockSnapshotDiario (últimos 30 dias, desde que a série existe) — ${diario.length} linha(s):`);
  const porLoja = new Map<string, { data: string; qtd: number }[]>();
  for (const d of diario) {
    const arr = porLoja.get(d.store.name) ?? [];
    arr.push({ data: d.data.toISOString().slice(0, 10), qtd: d.quantidadeDisponivel });
    porLoja.set(d.store.name, arr);
  }
  for (const [loja, serie] of porLoja) {
    console.log(`  ${loja}: ${serie.map((s) => `${s.data}=${s.qtd}`).join(", ")}`);
  }

  const classif = await prisma.classificacaoProduto.findMany({ where: {} });
  console.log(`(ClassificacaoProduto completo será listado por produto+cor abaixo, se houver match)`);
  void classif;
}

async function buscarCodsPorNome(contains: string[]) {
  const rows = await prisma.stockSnapshot.findMany({
    where: { AND: contains.map((c) => ({ produto: { contains: c, mode: "insensitive" as const } })) },
    distinct: ["cod"],
    select: { cod: true, produto: true, cor: true, tamanho: true, grupo: true, colecao: true },
  });
  return rows;
}

async function main() {
  console.log(`=== DIAGNÓSTICO (somente leitura) — rodando em ${new Date().toISOString()} ===\n`);

  // --- SyncLog: confirmar frescor do dado antes de qualquer conclusão de lógica ---
  linha();
  console.log("SyncLog — últimas execuções (pra separar causa LÓGICA de causa DADO DESATUALIZADO)");
  linha();
  const logs = await prisma.syncLog.findMany({ orderBy: { startedAt: "desc" }, take: 15 });
  for (const l of logs) {
    console.log(`  ${l.startedAt.toISOString()} | ${l.source} | ${l.status} | records=${l.recordsSynced} | store=${l.storeId ?? "-"} | msg=${l.message ?? "-"}`);
  }
  const ultimoStockOk = await prisma.syncLog.findFirst({ where: { source: "STOCK", status: "SUCCESS" }, orderBy: { startedAt: "desc" } });
  console.log(`Último STOCK SUCCESS: ${ultimoStockOk?.startedAt.toISOString() ?? "NENHUM"} (agora=${new Date().toISOString()})`);

  // --- Caso 1: Classic ... Grafite ---
  linha("#");
  console.log("CASO 1 — Classic ... Grafite, Leblon");
  linha("#");
  const classicGrafite = await buscarCodsPorNome(["classic", "grafite"]);
  console.log(`Cods encontrados (produto contém "classic" E "grafite"): ${classicGrafite.length}`);
  for (const c of classicGrafite) console.log(`  cod=${c.cod} produto="${c.produto}" cor=${c.cor} tamanho=${c.tamanho} grupo=${c.grupo} colecao=${c.colecao}`);
  for (const c of classicGrafite) await dumpDadoBrutoPorCod(c.cod, c.produto);
  await dumpMovimentacoes("classic");
  await dumpReposicao("classic");

  // --- Caso 2: Legend Mar, tamanho 40 ---
  linha("#");
  console.log("CASO 2 — Legend Mar, tamanho 40");
  linha("#");
  const legendMar = await buscarCodsPorNome(["legend", "mar"]);
  console.log(`Cods encontrados (produto contém "legend" E "mar"): ${legendMar.length}`);
  for (const c of legendMar) console.log(`  cod=${c.cod} produto="${c.produto}" cor=${c.cor} tamanho=${c.tamanho} grupo=${c.grupo} colecao=${c.colecao}`);
  const legendMar40 = legendMar.filter((c) => c.tamanho === "40");
  for (const c of legendMar40) await dumpDadoBrutoPorCod(c.cod, c.produto);
  await dumpMovimentacoes("legend mar");
  await dumpReposicao("legend mar");

  // --- Caso 3: Ultra Light SS Midnight SS, tamanho 40 ---
  linha("#");
  console.log("CASO 3 — Ultra Light SS Midnight SS, tamanho 40");
  linha("#");
  const ultraLight = await buscarCodsPorNome(["ultra light", "midnight"]);
  console.log(`Cods encontrados (produto contém "ultra light" E "midnight"): ${ultraLight.length}`);
  for (const c of ultraLight) console.log(`  cod=${c.cod} produto="${c.produto}" cor=${c.cor} tamanho=${c.tamanho} grupo=${c.grupo} colecao=${c.colecao}`);
  const ultraLight40 = ultraLight.filter((c) => c.tamanho === "40");
  for (const c of ultraLight40) await dumpDadoBrutoPorCod(c.cod, c.produto);
  await dumpMovimentacoes("ultra light");
  await dumpReposicao("ultra light");

  // --- Caso 4 (2026-12-08, pós-fix de diasComDado/amortecimento): Veludo Caramelo, tamanho 46 ---
  linha("#");
  console.log("CASO 4 — Veludo Caramelo, tamanho 46 (Leblon pedindo 4, 1un na loja, 5un no CD)");
  linha("#");
  const veludoCaramelo = await buscarCodsPorNome(["veludo", "caramelo"]);
  console.log(`Cods encontrados (produto contém "veludo" E "caramelo"): ${veludoCaramelo.length}`);
  for (const c of veludoCaramelo) console.log(`  cod=${c.cod} produto="${c.produto}" cor=${c.cor} tamanho=${c.tamanho} grupo=${c.grupo} colecao=${c.colecao}`);
  const veludoCaramelo46 = veludoCaramelo.filter((c) => c.tamanho === "46");
  for (const c of veludoCaramelo46) await dumpDadoBrutoPorCod(c.cod, c.produto);
  await dumpMovimentacoes("veludo caramelo");
  await dumpReposicao("veludo caramelo");

  // --- ClassificacaoProduto pros 4 produtos ---
  linha("#");
  console.log("ClassificacaoProduto (Best Seller/Drop cadastrado) pros 4 produtos");
  linha("#");
  const produtosUnicos = [
    ...new Set([...classicGrafite, ...legendMar, ...ultraLight, ...veludoCaramelo].map((c) => `${c.produto}::${c.cor ?? ""}`)),
  ];
  for (const chave of produtosUnicos) {
    const [produto, cor] = chave.split("::");
    const classif = await prisma.classificacaoProduto.findUnique({ where: { produtoCor: chave } });
    console.log(`  produto="${produto}" cor="${cor}" -> ${classif ? JSON.stringify({ tipoCompra: classif.tipoCompra, statusComercial: classif.statusComercial }) : "SEM CLASSIFICAÇÃO MANUAL"}`);
  }

  // --- Hipótese "tamanho 40 é privilegiado por coincidência de distribuição, não bug" ---
  linha("#");
  console.log("HIPÓTESE: tamanho 40 domina as movimentações só porque é o tamanho mais vendido (não bug)?");
  linha("#");
  const todasMovimentacoes = await getMovimentacoesRecomendadas({});
  const porTamanho = new Map<string, number>();
  for (const m of todasMovimentacoes.movimentacoes) {
    const t = m.tamanho ?? "(sem tamanho)";
    porTamanho.set(t, (porTamanho.get(t) ?? 0) + 1);
  }
  console.log(`Total de movimentações (sem filtro): ${todasMovimentacoes.movimentacoes.length}`);
  console.log("Distribuição por tamanho (contagem de linhas de movimentação):");
  for (const [t, n] of [...porTamanho.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${t}: ${n} (${((n / todasMovimentacoes.movimentacoes.length) * 100).toFixed(1)}%)`);
  }
  // Comparar com a participação de "40" no volume de VENDA total (90 dias), pra saber se é só
  // reflexo do mix de venda real ou um viés introduzido pelo motor.
  const vendasPorTamanho = await prisma.sale.groupBy({
    by: ["tamanho"],
    where: { status: { not: "Cancelada" }, saleDate: { gte: new Date(Date.now() - 90 * 86_400_000) } },
    _sum: { quantidade: true },
  });
  const totalVendas90 = vendasPorTamanho.reduce((s, v) => s + (v._sum.quantidade ?? 0), 0);
  console.log("\nParticipação de cada tamanho na VENDA real (90 dias, todas as lojas):");
  for (const v of vendasPorTamanho.sort((a, b) => (b._sum.quantidade ?? 0) - (a._sum.quantidade ?? 0)).slice(0, 10)) {
    console.log(`  ${v.tamanho}: ${v._sum.quantidade} (${(((v._sum.quantidade ?? 0) / totalVendas90) * 100).toFixed(1)}%)`);
  }

  console.log("\n=== FIM DO DIAGNÓSTICO ===");
}

main()
  .catch((e) => {
    console.error("ERRO:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

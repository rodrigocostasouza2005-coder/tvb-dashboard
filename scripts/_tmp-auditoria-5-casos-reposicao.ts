// Só leitura. Auditoria pedida pelo Rodrigo (2026-12-08): validar, com dado REAL de produção, se
// os números de reposição/transferência fazem sentido PRODUTO POR PRODUTO depois da sequência de
// fixes aplicados hoje em getReplenishmentPorVendas (estoque.ts) e velocidadeDiaria/
// prepararDestinos (distribuicao-estoque.ts). Ele já validou manualmente 4 casos (Classic Grafite,
// Legend Mar, Ultra Light SS Midnight, Veludo Caramelo) — este script escolhe 5 casos NOVOS,
// diferentes desses 4, cobrindo 5 padrões:
//   (a) produto antigo e estável (giro normal, sem zerada, sem lançamento recente)
//   (b) ruptura recente que reabasteceu (mesmo padrão do caso Classic Grafite)
//   (c) alocação nova (poucos dias de histórico, mesmo padrão dos casos 2/3/4)
//   (d) vendeu tudo e está zerado AGORA sem reabastecer ainda (mesmo padrão do bug Legend Mar)
//   (e) Best Seller de alto giro, MUITOS dias de dado real
// NUNCA escreve nada — só SELECT via Prisma + chamada direta às funções reais do motor.
import { prisma } from "@/lib/prisma";
import { getReplenishmentPorVendas } from "@/lib/metrics/estoque";
import { getMovimentacoesRecomendadas } from "@/lib/metrics/distribuicao-estoque";

function linha(char = "=", n = 100) {
  console.log(char.repeat(n));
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
  for (const k of r.manter.slice(0, 15)) {
    console.log(`  [MANTER] ${k.produto} cor=${k.cor} tam=${k.tamanho} cod=${k.cod} posicao=${k.posicaoNome} estoqueAtual=${k.estoqueAtual} diagnostico=${k.diagnostico} necessidadeReposicao=${k.necessidadeReposicao ?? false}`);
  }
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

// -----------------------------------------------------------------------------------------------
// BUSCA DE CANDIDATOS (read-only) — 1 cod/loja real por padrão pedido.
// -----------------------------------------------------------------------------------------------

async function acharCandidatoZeradoSemReabastecer() {
  // (d) Posição com estoque atual = 0, venda real recente (teve demanda), e a série diária
  // (StockSnapshotDiario) NUNCA mostra um dia positivo depois do dia em que zerou — ou seja, zerou
  // por consequência da própria venda e ainda não foi reabastecida. Evita os 4 casos já conhecidos.
  const agora = new Date();
  const desde60 = new Date(agora.getTime() - 60 * 86_400_000);

  const zeradas = await prisma.stockSnapshot.findMany({
    where: { quantidadeDisponivel: 0 },
    select: { storeId: true, cod: true, produto: true, cor: true, tamanho: true, grupo: true },
  });
  console.log(`[busca d] ${zeradas.length} posição(ões) com estoque=0 na base inteira.`);

  const conhecidos = ["grafite", "legend mar", "ultra light", "midnight", "veludo caramelo"];

  for (const z of zeradas) {
    const nomeLower = `${z.produto} ${z.cor ?? ""}`.toLowerCase();
    if (conhecidos.some((k) => nomeLower.includes(k))) continue;

    const vendas60 = await prisma.sale.aggregate({
      where: { status: { not: "Cancelada" }, storeId: z.storeId, cod: z.cod, saleDate: { gte: desde60 } },
      _sum: { quantidade: true },
    });
    const vendidoRecente = vendas60._sum.quantidade ?? 0;
    if (vendidoRecente < 3) continue; // quer demanda real, não ruído

    const diario = await prisma.stockSnapshotDiario.findMany({
      where: { storeId: z.storeId, cod: z.cod, data: { gte: desde60 } },
      orderBy: { data: "asc" },
      select: { data: true, quantidadeDisponivel: true },
    });
    if (diario.length < 5) continue;
    // Último dia positivo precisa ser ANTES do último dia zerado (sem reabastecimento depois).
    let ultimoPositivoIdx = -1;
    let ultimoZeradoIdx = -1;
    diario.forEach((d, i) => {
      if (d.quantidadeDisponivel > 0) ultimoPositivoIdx = i;
      if (d.quantidadeDisponivel === 0) ultimoZeradoIdx = i;
    });
    if (ultimoZeradoIdx === -1) continue;
    if (ultimoPositivoIdx > ultimoZeradoIdx) continue; // teve reabastecimento depois -> não é esse padrão
    if (ultimoPositivoIdx === -1) continue; // nunca teve estoque positivo na janela -> não é "vendeu tudo"

    console.log(
      `[busca d] CANDIDATO: ${z.produto} | cor=${z.cor} | tam=${z.tamanho} | cod=${z.cod} | storeId=${z.storeId} | vendido60d=${vendidoRecente}`
    );
    return z;
  }
  console.log("[busca d] nenhum candidato novo encontrado.");
  return null;
}

async function acharCandidatoRupturaReabasteceu() {
  // (b) Posição que ficou zerada em algum momento da janela de 60 dias e DEPOIS voltou a ter
  // estoque positivo (reabastecimento real), com venda recente nos últimos 10 dias (mostra que
  // voltou a vender depois de reabastecer) — mesmo padrão do caso "Classic Grafite".
  const agora = new Date();
  const desde60 = new Date(agora.getTime() - 60 * 86_400_000);
  const desde10 = new Date(agora.getTime() - 10 * 86_400_000);

  const todosComDado = await prisma.stockSnapshotDiario.findMany({
    where: { data: { gte: desde60 } },
    select: { storeId: true, cod: true, data: true, quantidadeDisponivel: true },
  });
  const porKey = new Map<string, { data: Date; qtd: number }[]>();
  for (const d of todosComDado) {
    const k = `${d.storeId}::${d.cod}`;
    const arr = porKey.get(k) ?? [];
    arr.push({ data: d.data, qtd: d.quantidadeDisponivel });
    porKey.set(k, arr);
  }

  const conhecidos = ["grafite", "legend mar", "ultra light", "midnight", "veludo caramelo"];

  for (const [key, arr] of porKey) {
    const ordenado = [...arr].sort((a, b) => a.data.getTime() - b.data.getTime());
    let teveZero = false;
    let reabasteceuDepois = false;
    for (const p of ordenado) {
      if (p.qtd === 0) teveZero = true;
      else if (teveZero && p.qtd > 0) reabasteceuDepois = true;
    }
    if (!teveZero || !reabasteceuDepois) continue;
    const atual = ordenado[ordenado.length - 1].qtd;
    if (atual <= 0) continue; // quer estar COM estoque agora (já reabastecido)

    const [storeId, cod] = key.split("::");
    const vendasRecentes = await prisma.sale.aggregate({
      where: { status: { not: "Cancelada" }, storeId, cod, saleDate: { gte: desde10 } },
      _sum: { quantidade: true },
    });
    if ((vendasRecentes._sum.quantidade ?? 0) < 2) continue;

    const meta = await prisma.stockSnapshot.findUnique({ where: { storeId_cod: { storeId, cod } } });
    if (!meta) continue;
    const nomeLower = `${meta.produto} ${meta.cor ?? ""}`.toLowerCase();
    if (conhecidos.some((k) => nomeLower.includes(k))) continue;

    console.log(
      `[busca b] CANDIDATO: ${meta.produto} | cor=${meta.cor} | tam=${meta.tamanho} | cod=${cod} | storeId=${storeId} | vendidoUlt10d=${vendasRecentes._sum.quantidade}`
    );
    return meta;
  }
  console.log("[busca b] nenhum candidato novo encontrado.");
  return null;
}

async function acharCandidatoAlocacaoNova() {
  // (c) cod cuja 1ª venda em QUALQUER loja aconteceu há <= 10 dias (mesma classe dos casos
  // Legend Mar/Ultra Light/Veludo Caramelo), com pelo menos 2 vendas reais já registradas.
  const agora = new Date();
  const desde10 = new Date(agora.getTime() - 10 * 86_400_000);

  const vendasRecentes = await prisma.sale.groupBy({
    by: ["cod"],
    where: { status: { not: "Cancelada" }, saleDate: { gte: desde10 } },
    _sum: { quantidade: true },
    _count: true,
  });

  const conhecidos = ["grafite", "legend mar", "ultra light", "midnight", "veludo caramelo"];

  for (const v of vendasRecentes) {
    if ((v._sum.quantidade ?? 0) < 2) continue;
    const primeira = await prisma.sale.aggregate({
      where: { status: { not: "Cancelada" }, cod: v.cod },
      _min: { saleDate: true },
    });
    if (!primeira._min.saleDate) continue;
    const diasDesdePrimeira = Math.floor((agora.getTime() - primeira._min.saleDate.getTime()) / 86_400_000);
    if (diasDesdePrimeira > 10) continue; // quer alocação NOVA, não produto antigo com venda recente

    const meta = await prisma.sale.findFirst({ where: { cod: v.cod }, select: { produto: true, cor: true, grupo: true } });
    if (!meta) continue;
    const nomeLower = `${meta.produto} ${meta.cor ?? ""}`.toLowerCase();
    if (conhecidos.some((k) => nomeLower.includes(k))) continue;

    console.log(
      `[busca c] CANDIDATO: ${meta.produto} | cor=${meta.cor} | cod=${v.cod} | diasDesdePrimeiraVenda=${diasDesdePrimeira} | vendidoUlt10d=${v._sum.quantidade}`
    );
    return { cod: v.cod, produto: meta.produto, cor: meta.cor };
  }
  console.log("[busca c] nenhum candidato novo encontrado.");
  return null;
}

async function acharCandidatoEstavel() {
  // (a) produto com venda constante ao longo das 8 semanas inteiras (diasComDado = 56 cheio,
  // sem zerada no meio), estoque positivo hoje, nem ruptura nem lançamento recente — o caso
  // "comum", chato de propósito.
  const agora = new Date();
  const desde56 = new Date(agora.getTime() - 56 * 86_400_000);

  const vendasPorCod = await prisma.sale.groupBy({
    by: ["cod"],
    where: { status: { not: "Cancelada" }, saleDate: { gte: desde56 } },
    _sum: { quantidade: true },
  });
  const ordenado = vendasPorCod
    .filter((v) => (v._sum.quantidade ?? 0) >= 8 && (v._sum.quantidade ?? 0) <= 40)
    .sort((a, b) => (b._sum.quantidade ?? 0) - (a._sum.quantidade ?? 0));

  const conhecidos = ["grafite", "legend mar", "ultra light", "midnight", "veludo caramelo", "bestseller"];

  for (const v of ordenado) {
    const primeira = await prisma.sale.aggregate({ where: { status: { not: "Cancelada" }, cod: v.cod }, _min: { saleDate: true } });
    if (!primeira._min.saleDate) continue;
    const diasDesdePrimeira = Math.floor((agora.getTime() - primeira._min.saleDate.getTime()) / 86_400_000);
    if (diasDesdePrimeira < 56) continue; // quer histórico maduro, janela cheia

    const estoque = await prisma.stockSnapshot.findMany({ where: { cod: v.cod } });
    const estoqueTotal = estoque.reduce((s, e) => s + e.quantidadeDisponivel, 0);
    if (estoqueTotal <= 0) continue;

    const diario = await prisma.stockSnapshotDiario.findMany({ where: { cod: v.cod, data: { gte: desde56 } }, select: { quantidadeDisponivel: true } });
    const teveZero = diario.some((d) => d.quantidadeDisponivel === 0);
    if (teveZero) continue; // quer SEM ruptura no meio — caso estável de verdade

    const meta = estoque[0];
    const nomeLower = `${meta.produto} ${meta.cor ?? ""} ${meta.colecao ?? ""}`.toLowerCase();
    if (conhecidos.some((k) => nomeLower.includes(k))) continue;

    console.log(
      `[busca a] CANDIDATO: ${meta.produto} | cor=${meta.cor} | cod=${v.cod} | vendido56d=${v._sum.quantidade} | diasDesdePrimeiraVenda=${diasDesdePrimeira} | estoqueTotal=${estoqueTotal}`
    );
    return { cod: v.cod, produto: meta.produto, cor: meta.cor };
  }
  console.log("[busca a] nenhum candidato novo encontrado.");
  return null;
}

async function acharCandidatoBestSellerAltoGiro() {
  // (e) colecao="BESTSELLER" (fonte real de Best Seller, ver memória do projeto) com MUITA venda
  // nas 8 semanas cheias — garante diasComDado=56 (amostra grande) pra confirmar que o
  // amortecimento de amostra curta (Math.min(bruta, vendasNoPeriodo)) NÃO se aplica indevidamente.
  const agora = new Date();
  const desde56 = new Date(agora.getTime() - 56 * 86_400_000);

  const bestsellerCods = await prisma.stockSnapshot.findMany({
    where: { colecao: "BESTSELLER" },
    select: { cod: true, produto: true, cor: true },
    distinct: ["cod"],
  });
  console.log(`[busca e] ${bestsellerCods.length} cod(s) com colecao=BESTSELLER.`);

  const cods = bestsellerCods.map((b) => b.cod);
  if (cods.length === 0) {
    console.log("[busca e] nenhum cod com colecao=BESTSELLER encontrado — tentando fallback por nome.");
    return null;
  }

  const vendasPorCod = await prisma.sale.groupBy({
    by: ["cod"],
    where: { status: { not: "Cancelada" }, cod: { in: cods }, saleDate: { gte: desde56 } },
    _sum: { quantidade: true },
  });
  const ordenado = vendasPorCod.sort((a, b) => (b._sum.quantidade ?? 0) - (a._sum.quantidade ?? 0));

  for (const v of ordenado.slice(0, 20)) {
    const primeira = await prisma.sale.aggregate({ where: { status: { not: "Cancelada" }, cod: v.cod }, _min: { saleDate: true } });
    if (!primeira._min.saleDate) continue;
    const diasDesdePrimeira = Math.floor((agora.getTime() - primeira._min.saleDate.getTime()) / 86_400_000);
    if (diasDesdePrimeira < 56) continue;
    const meta = bestsellerCods.find((b) => b.cod === v.cod);
    console.log(
      `[busca e] CANDIDATO: ${meta?.produto} | cor=${meta?.cor} | cod=${v.cod} | vendido56d=${v._sum.quantidade} | diasDesdePrimeiraVenda=${diasDesdePrimeira}`
    );
    return { cod: v.cod, produto: meta?.produto ?? "", cor: meta?.cor ?? null };
  }
  console.log("[busca e] nenhum candidato com amostra madura encontrado entre os top 20.");
  return null;
}

async function main() {
  linha("#");
  console.log("AUDITORIA 5 CASOS — Reposição por Vendas / Movimentações (dado real, só leitura)");
  linha("#");

  linha();
  console.log("PASSO 1 — buscando candidatos (read-only)");
  linha();
  const candA = await acharCandidatoEstavel();
  const candB = await acharCandidatoRupturaReabasteceu();
  const candC = await acharCandidatoAlocacaoNova();
  const candD = await acharCandidatoZeradoSemReabastecer();
  const candE = await acharCandidatoBestSellerAltoGiro();

  const casos: { label: string; cod: string | null; produto: string | null }[] = [
    { label: "(a) ESTÁVEL", cod: candA?.cod ?? null, produto: candA?.produto ?? null },
    { label: "(b) RUPTURA REABASTECEU", cod: candB?.cod ?? null, produto: candB?.produto ?? null },
    { label: "(c) ALOCAÇÃO NOVA", cod: candC?.cod ?? null, produto: candC?.produto ?? null },
    { label: "(d) ZERADO SEM REABASTECER", cod: candD?.cod ?? null, produto: candD?.produto ?? null },
    { label: "(e) BEST SELLER ALTO GIRO", cod: candE?.cod ?? null, produto: candE?.produto ?? null },
  ];

  linha();
  console.log("PASSO 2 — dado bruto + função real por caso");
  linha();
  for (const c of casos) {
    linha("-");
    console.log(`CASO ${c.label} — produto="${c.produto}" cod=${c.cod}`);
    linha("-");
    if (!c.cod) {
      console.log("  SEM CANDIDATO ENCONTRADO.");
      continue;
    }
    await dumpDadoBrutoPorCod(c.cod);
    await dumpReplenishmentPorCod(c.cod, c.label);
    if (c.produto) {
      await dumpMovimentacoesPorBusca(c.produto, c.label);
    }
  }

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

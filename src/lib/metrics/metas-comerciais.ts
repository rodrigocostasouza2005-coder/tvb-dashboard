import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { ORDEM_CANAL } from "./canais";

// Metas Comerciais (pedido do Rodrigo, 2026-12-11) — meta de faturamento mensal por canal
// (Store.code real, ver ORDEM_CANAL em canais.ts). Mesmo padrão exato de
// EstoqueMinimoManual/EstoqueMinimoManualHistorico (estoque-minimo-manual.ts): tabela-pai guarda
// o valor VIGENTE (upsert, nunca 2ª linha pra "editar"), tabela-filha é histórico append-only
// gravado só quando o valor muda de verdade.

export type MetaComercialComCanal = {
  id: string;
  ano: number;
  mes: number;
  storeId: string;
  code: string;
  nome: string;
  valorMeta: number;
  updatedAt: Date;
  atualizadoPor: string | null;
};

// Ajuste de 1 meta (canal+ano+mês) — grava histórico (de/para + quem/quando), nunca inventa
// valor. upsert porque um canal+mês pode nunca ter tido meta definida antes. Mesma assinatura de
// atualizarEstoqueMinimoManual (estoque-minimo-manual.ts) — usada tanto pela edição manual quanto
// pelo import de Excel (um único caminho de gravação, nunca dois divergentes).
export async function upsertMetaComercial(
  input: { storeId: string; ano: number; mes: number; valorMeta: number },
  alteradoPor?: string,
  // tx opcional: permite rodar dentro de prisma.$transaction (import em lote) OU direto (edição
  // manual de 1 meta só) — mesmo client Prisma nos dois casos, nenhuma lógica duplicada.
  tx: Prisma.TransactionClient | typeof prisma = prisma
) {
  const existente = await tx.metaComercial.findUnique({
    where: { storeId_ano_mes: { storeId: input.storeId, ano: input.ano, mes: input.mes } },
  });

  const salvo = await tx.metaComercial.upsert({
    where: { storeId_ano_mes: { storeId: input.storeId, ano: input.ano, mes: input.mes } },
    create: {
      storeId: input.storeId,
      ano: input.ano,
      mes: input.mes,
      valorMeta: input.valorMeta,
      criadoPor: alteradoPor ?? null,
      atualizadoPor: alteradoPor ?? null,
    },
    update: { valorMeta: input.valorMeta, atualizadoPor: alteradoPor ?? null },
  });

  if (!existente || existente.valorMeta !== input.valorMeta) {
    await tx.metaComercialHistorico.create({
      data: {
        metaComercialId: salvo.id,
        valorAnterior: existente?.valorMeta ?? null,
        valorNovo: input.valorMeta,
        alteradoPor: alteradoPor ?? null,
      },
    });
  }

  return salvo;
}

// Lista as metas vigentes de um mês (todos os canais de ORDEM_CANAL, mesmo os sem meta cadastrada
// — aparecem com valorMeta ausente, nunca com 0 fake; ver getDesempenhoComercialMes em
// desempenho-comercial.ts pra quem precisa dessa distinção). Ordenado por ORDEM_CANAL, mesma
// convenção de montarVendasPorCanal.
export async function getMetasComerciais(ano: number, mes?: number): Promise<MetaComercialComCanal[]> {
  const stores = await prisma.store.findMany({ where: { code: { in: ORDEM_CANAL } }, select: { id: true, code: true, name: true } });
  const metas = await prisma.metaComercial.findMany({
    where: { ano, ...(mes != null ? { mes } : {}) },
    orderBy: { mes: "asc" },
  });
  const storeById = new Map(stores.map((s) => [s.id, s]));

  return metas
    .map((m) => {
      const store = storeById.get(m.storeId);
      return store
        ? { id: m.id, ano: m.ano, mes: m.mes, storeId: m.storeId, code: store.code, nome: store.name, valorMeta: m.valorMeta, updatedAt: m.updatedAt, atualizadoPor: m.atualizadoPor }
        : null;
    })
    .filter((m): m is MetaComercialComCanal => m !== null)
    .sort((a, b) => {
      const ia = ORDEM_CANAL.indexOf(a.code);
      const ib = ORDEM_CANAL.indexOf(b.code);
      if (a.mes !== b.mes) return a.mes - b.mes;
      if (ia !== -1 && ib !== -1) return ia - ib;
      return a.nome.localeCompare(b.nome);
    });
}

export async function getHistoricoMetaComercial(storeId: string, ano: number, mes: number) {
  const m = await prisma.metaComercial.findUnique({ where: { storeId_ano_mes: { storeId, ano, mes } } });
  if (!m) return [];
  return prisma.metaComercialHistorico.findMany({
    where: { metaComercialId: m.id },
    orderBy: { alteradoEm: "desc" },
  });
}

// Import em lote (Excel) — tudo ou nada: 1 linha que falhar faz a transação inteira reverter,
// nenhuma meta fica gravada pela metade (decisão confirmada com o Rodrigo: import bloqueia tudo
// se houver qualquer linha inválida — mas essa validação acontece ANTES de chegar aqui, ver
// src/lib/metas-comerciais/validacao.ts; aqui as linhas já chegam validadas, a transação é a
// segunda camada de segurança contra falha de gravação no meio do lote, ex: perda de conexão).
// Volume real é pequeno (5 canais × 12 meses × poucos anos) — timeout explícito só por precaução,
// nunca confiar no default implícito do Prisma pra isso.
export async function importarMetasComerciaisEmLote(
  linhas: { storeId: string; ano: number; mes: number; valorMeta: number }[],
  alteradoPor?: string
): Promise<{ importadas: number }> {
  await prisma.$transaction(
    async (tx) => {
      for (const linha of linhas) {
        await upsertMetaComercial(linha, alteradoPor, tx);
      }
    },
    { timeout: 30_000 }
  );
  return { importadas: linhas.length };
}

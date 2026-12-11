// Validação pura (SEM Prisma, sem nenhum import que alcance banco) do Excel de import de Metas
// Comerciais (pedido do Rodrigo, 2026-12-11) — roda igual no preview client (browser, feedback
// imediato antes de confirmar) e na revalidação server-side (Server Action, nunca confia só no
// client). Qualquer mudança aqui vale pros dois lados automaticamente.
//
// Canais aceitos: nome de exibição (mesmo que nomeCanal produz em metrics/canais.ts, confirmado
// contra Store.name real do banco) OU código cru, case-insensitive. Lista DUPLICADA de propósito
// aqui (não importa metrics/canais.ts) — esse import traria o módulo inteiro de metrics (que
// referencia Prisma no nível de arquivo) pra dentro do bundle client. Se ORDEM_CANAL mudar em
// canais.ts, atualizar esta lista também.
const CANAIS_ACEITOS: { code: string; nomeExibicao: string; aliases: string[] }[] = [
  { code: "CD", nomeExibicao: "Site (CD)", aliases: ["cd", "site", "site (cd)", "tvb site e atacado"] },
  { code: "Leblon", nomeExibicao: "TVB Leblon", aliases: ["leblon", "tvb leblon"] },
  { code: "Rio Sul", nomeExibicao: "TVB Rio Sul", aliases: ["rio sul", "tvb rio sul", "riosul"] },
  { code: "Barra", nomeExibicao: "TVB Barra", aliases: ["barra", "tvb barra"] },
  { code: "ATACADO", nomeExibicao: "ATACADO", aliases: ["atacado"] },
];

// Modelo de Excel pra download (usado também por modelo/route.ts) — nome de exibição, mesmo
// formato que o usuário já vê na Central Black Friday.
export const CANAIS_MODELO_EXCEL = CANAIS_ACEITOS.map((c) => c.nomeExibicao);

function resolverCanal(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const norm = raw.trim().toLowerCase();
  if (!norm) return null;
  const encontrado = CANAIS_ACEITOS.find((c) => c.code.toLowerCase() === norm || c.nomeExibicao.toLowerCase() === norm || c.aliases.includes(norm));
  return encontrado?.code ?? null;
}

function campoVazio(v: unknown): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}

// Ano/Mês: inteiro simples, sem separador de milhar. Aceita número (célula numérica do Excel) ou
// string numérica (célula formatada como texto).
function paraInteiro(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return parseInt(v.trim(), 10);
  return null;
}

// Valor monetário: aceita número puro (célula numérica), ou string em formato BR ("500.000,00",
// "500000,00") ou simples ("500000", "500000.00"), com ou sem prefixo "R$". Formato ambíguo (nem
// número nem string reconhecível) -> null, vira erro "formato inválido".
function paraValorMonetario(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const limpo = v.trim().replace(/^R\$\s*/i, "");
  if (!limpo) return null;
  // Formato BR com separador de milhar: "500.000,00" ou "500.000" -> remove pontos, troca vírgula por ponto.
  if (/^\d{1,3}(\.\d{3})*(,\d+)?$/.test(limpo)) {
    return Number(limpo.replace(/\./g, "").replace(",", "."));
  }
  // Formato simples, com ou sem decimal: "500000", "500000.00", "500000,00".
  if (/^\d+([.,]\d+)?$/.test(limpo)) {
    return Number(limpo.replace(",", "."));
  }
  return null;
}

// 1 linha do Excel, ainda crua (tipos "unknown" de propósito — o parser do xlsx pode devolver
// number, string, undefined dependendo de como a célula foi formatada na planilha).
export type LinhaExcelBruta = {
  linha: number; // número real da linha na planilha (cabeçalho = linha 1, dados a partir da 2)
  ano: unknown;
  mes: unknown;
  canal: unknown;
  valorMeta: unknown;
};

export type LinhaMetaValidada = {
  linha: number;
  ano: number;
  mes: number;
  canalCode: string;
  valorMeta: number;
};

export type ErroLinhaMeta = { linha: number; mensagem: string };

// Valida TODAS as linhas de uma vez (precisa ver o conjunto inteiro pra detectar duplicata entre
// linhas). Nunca lança exceção — qualquer problema vira entrada em `erros`, nunca interrompe a
// validação das demais linhas. `validas` só contém linha que passou em TODAS as regras.
export function validarLinhasMetaComercial(linhas: LinhaExcelBruta[]): { validas: LinhaMetaValidada[]; erros: ErroLinhaMeta[] } {
  const erros: ErroLinhaMeta[] = [];
  const candidatas: LinhaMetaValidada[] = [];

  for (const linha of linhas) {
    const camposVazios: string[] = [];
    if (campoVazio(linha.ano)) camposVazios.push("Ano");
    if (campoVazio(linha.mes)) camposVazios.push("Mês");
    if (campoVazio(linha.canal)) camposVazios.push("Canal");
    if (campoVazio(linha.valorMeta)) camposVazios.push("Meta");
    if (camposVazios.length > 0) {
      erros.push({ linha: linha.linha, mensagem: `Linha ${linha.linha}: campo${camposVazios.length > 1 ? "s" : ""} obrigatório${camposVazios.length > 1 ? "s" : ""} vazio (${camposVazios.join(", ")}).` });
      continue;
    }

    const ano = paraInteiro(linha.ano);
    if (ano == null || ano < 2000 || ano > 2100) {
      erros.push({ linha: linha.linha, mensagem: `Linha ${linha.linha}: formato inválido em Ano.` });
      continue;
    }

    const mes = paraInteiro(linha.mes);
    if (mes == null || mes < 1 || mes > 12) {
      erros.push({ linha: linha.linha, mensagem: `Linha ${linha.linha}: formato inválido em Mês (precisa ser de 1 a 12).` });
      continue;
    }

    const canalCode = resolverCanal(linha.canal);
    if (!canalCode) {
      erros.push({ linha: linha.linha, mensagem: `Linha ${linha.linha}: canal "${String(linha.canal)}" não reconhecido.` });
      continue;
    }

    const valorMeta = paraValorMonetario(linha.valorMeta);
    if (valorMeta == null) {
      erros.push({ linha: linha.linha, mensagem: `Linha ${linha.linha}: formato inválido em Meta (R$).` });
      continue;
    }
    if (valorMeta < 0) {
      erros.push({ linha: linha.linha, mensagem: `Linha ${linha.linha}: meta não pode ser negativa.` });
      continue;
    }

    candidatas.push({ linha: linha.linha, ano, mes, canalCode, valorMeta });
  }

  // Duplicata (mesmo canal+mês+ano) DENTRO do próprio arquivo — só entre linhas que já passaram
  // em todas as outras regras (uma linha com erro de formato não "ocupa" a chave de duplicata).
  const primeiraLinhaPorChave = new Map<string, number>();
  const validas: LinhaMetaValidada[] = [];
  for (const c of candidatas) {
    const chave = `${c.ano}::${c.mes}::${c.canalCode}`;
    const primeira = primeiraLinhaPorChave.get(chave);
    if (primeira != null) {
      erros.push({ linha: c.linha, mensagem: `Linha ${c.linha}: duplicado com a linha ${primeira} (mesmo canal, mês e ano).` });
      continue;
    }
    primeiraLinhaPorChave.set(chave, c.linha);
    validas.push(c);
  }

  erros.sort((a, b) => a.linha - b.linha);
  return { validas, erros };
}

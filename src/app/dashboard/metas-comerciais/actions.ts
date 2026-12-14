"use server";

import ExcelJS from "exceljs";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { requireTabAccess } from "@/lib/tabs";
import { ORDEM_CANAL } from "@/lib/metrics";
import { upsertMetaComercial, importarMetasComerciaisEmLote } from "@/lib/metrics";
import { validarLinhasMetaComercial, type LinhaExcelBruta, type LinhaMetaValidada, type ErroLinhaMeta } from "@/lib/metas-comerciais/validacao";

const TAMANHO_MAX_ARQUIVO = 900 * 1024; // mesmo limite já usado no import de CSV (atacado-prospeccao)
const MAX_LINHAS = 500; // volume real é pequeno (5 canais x 12 meses x poucos anos) — generoso o bastante

async function requireGestao() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  requireTabAccess(user, user.role, "metas-comerciais");
  if (user.role !== "ADMIN" && user.role !== "GESTAO") throw new Error("Sem permissão.");
  return user;
}

// Extrai o valor "cru" de uma célula ExcelJS — células de fórmula/hyperlink vêm como objeto
// ({formula, result} ou {text, hyperlink}), nunca o valor direto. Desembrulha pro caso o usuário
// acidentalmente cole uma fórmula na planilha (ex: "=2026"), em vez de rejeitar como formato
// inválido sem necessidade.
function valorCelula(v: unknown): unknown {
  if (v && typeof v === "object") {
    if ("result" in v) return (v as { result: unknown }).result;
    if ("text" in v) return (v as { text: unknown }).text;
  }
  return v;
}

type ParseResultado = { ok: true; linhasBrutas: LinhaExcelBruta[] } | { ok: false; mensagem: string };

// Parse do .xlsx via ExcelJS (nunca "xlsx"/SheetJS — ver comentário em modelo/route.ts) — chamado
// tanto pelo preview quanto pela confirmação de import, SEMPRE no servidor. Não exportado (helper
// interno) — só funções async exportadas de um arquivo "use server" viram Server Action, e isto
// aqui não deveria ser chamável direto do client.
async function parseArquivoExcelMetas(formData: FormData): Promise<ParseResultado> {
  const file = formData.get("arquivo");
  if (!(file instanceof File) || file.size === 0) return { ok: false, mensagem: "Selecione um arquivo .xlsx." };
  if (file.size > TAMANHO_MAX_ARQUIVO) return { ok: false, mensagem: `Arquivo acima do limite de ${TAMANHO_MAX_ARQUIVO / 1024} KB.` };

  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(await file.arrayBuffer());
  } catch {
    return { ok: false, mensagem: "Arquivo inválido ou corrompido — confirme que é um .xlsx real." };
  }

  const ws = wb.worksheets[0];
  if (!ws) return { ok: false, mensagem: "A planilha não tem nenhuma aba." };

  const linhasBrutas: LinhaExcelBruta[] = [];
  ws.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return; // cabeçalho
    // Linha completamente vazia (Excel às vezes mantém linhas "fantasma" no fim) — ignorada sem
    // virar erro, nunca contada como linha de dado real.
    const valores = [1, 2, 3, 4].map((col) => valorCelula(row.getCell(col).value));
    if (valores.every((v) => v === null || v === undefined || v === "")) return;
    linhasBrutas.push({ linha: rowNumber, ano: valores[0], mes: valores[1], canal: valores[2], valorMeta: valores[3] });
  });

  if (linhasBrutas.length === 0) return { ok: false, mensagem: "A planilha não tem nenhuma linha de dado (só o cabeçalho)." };
  if (linhasBrutas.length > MAX_LINHAS) return { ok: false, mensagem: `Limite de ${MAX_LINHAS} linhas por arquivo.` };

  return { ok: true, linhasBrutas };
}

export type PreviewMetasState = {
  status: "idle" | "erro" | "pronto";
  nomeArquivo?: string;
  mensagemErro?: string;
  totalLinhas?: number;
  validas?: LinhaMetaValidada[];
  erros?: ErroLinhaMeta[];
};

// Passo 1 — pré-visualização (sem gravar nada no banco). Devolve as linhas já validadas + os
// erros encontrados pro client renderizar a prévia. Reparsing/revalidação completa acontece de
// novo no passo 2 (importarMetasComerciaisAction) — este resultado NUNCA é confiado como prova de
// nada, é só pra UX.
export async function previsualizarImportMetasAction(_prev: PreviewMetasState, formData: FormData): Promise<PreviewMetasState> {
  await requireGestao();

  const parse = await parseArquivoExcelMetas(formData);
  if (!parse.ok) return { status: "erro", mensagemErro: parse.mensagem };

  const { validas, erros } = validarLinhasMetaComercial(parse.linhasBrutas);
  const file = formData.get("arquivo") as File;
  return { status: "pronto", nomeArquivo: file.name, totalLinhas: parse.linhasBrutas.length, validas, erros };
}

export type ImportMetasState = { status: "idle" | "erro" | "sucesso"; mensagem?: string; importadas?: number };

// Passo 2 — confirmação real. Bloqueia TUDO se houver qualquer linha inválida (decisão confirmada
// com o Rodrigo: nunca importação parcial) — repete a mesma validação do passo 1, nunca confia no
// que o client mandou de volta.
export async function importarMetasComerciaisAction(_prev: ImportMetasState, formData: FormData): Promise<ImportMetasState> {
  const user = await requireGestao();

  const parse = await parseArquivoExcelMetas(formData);
  if (!parse.ok) return { status: "erro", mensagem: parse.mensagem };

  const { validas, erros } = validarLinhasMetaComercial(parse.linhasBrutas);
  if (erros.length > 0) {
    return { status: "erro", mensagem: `${erros.length} linha(s) inválida(s) — corrija e reenvie o arquivo. Primeiro erro: ${erros[0].mensagem}` };
  }
  if (validas.length === 0) {
    return { status: "erro", mensagem: "Nenhuma linha de dado encontrada no arquivo." };
  }

  const stores = await prisma.store.findMany({ where: { code: { in: ORDEM_CANAL } }, select: { id: true, code: true } });
  const storeIdPorCode = new Map(stores.map((s) => [s.code, s.id]));
  const semStore = validas.find((v) => !storeIdPorCode.has(v.canalCode));
  if (semStore) {
    return { status: "erro", mensagem: `Canal "${semStore.canalCode}" não está cadastrado como loja no sistema — contate o suporte antes de importar.` };
  }

  const resultado = await importarMetasComerciaisEmLote(
    validas.map((v) => ({ storeId: storeIdPorCode.get(v.canalCode)!, ano: v.ano, mes: v.mes, valorMeta: v.valorMeta })),
    user.name
  );

  revalidatePath("/dashboard/metas-comerciais");
  return { status: "sucesso", importadas: resultado.importadas };
}

// Edição manual inline (pedido confirmado: ajustar direto no elemento, mesmo padrão já usado em
// updateCoberturaMetaAction/mapa-compras) — usa o MESMO upsertMetaComercial do import, converge
// no mesmo caminho de gravação+histórico, nunca dois divergentes.
export async function atualizarMetaComercialAction(formData: FormData) {
  const user = await requireGestao();

  const storeId = String(formData.get("storeId") ?? "");
  const ano = Number(formData.get("ano"));
  const mes = Number(formData.get("mes"));
  const valorMeta = Number(formData.get("valorMeta"));
  if (!storeId || !Number.isFinite(ano) || !Number.isFinite(mes) || !Number.isFinite(valorMeta) || valorMeta < 0) return;

  await upsertMetaComercial({ storeId, ano, mes, valorMeta }, user.name);
  revalidatePath("/dashboard/metas-comerciais");
}

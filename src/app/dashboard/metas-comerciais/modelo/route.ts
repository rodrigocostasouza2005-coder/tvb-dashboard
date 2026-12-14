import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getSessionUser } from "@/lib/auth";
import { requireTabAccess } from "@/lib/tabs";
import { CANAIS_MODELO_EXCEL } from "@/lib/metas-comerciais/validacao";

// Modelo de Excel pra download (pedido do Rodrigo, 2026-12-11) — mesmo padrão já usado nas
// exportações existentes (src/app/api/export/*/route.ts): ExcelJS, Route Handler GET,
// Content-Disposition attachment. ExcelJS é dependency real (produção) — ao contrário de "xlsx"
// (SheetJS), que é só devDependency e tem vulnerabilidade documentada de parsing de arquivo não
// confiável (ver comentário em scripts/import-minimos-excel.ts), nunca usada aqui de propósito.
export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  requireTabAccess(user, user.role, "metas-comerciais");

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Metas Comerciais");
  ws.columns = [
    { header: "Ano", key: "ano", width: 10 },
    { header: "Mês", key: "mes", width: 8 },
    { header: "Canal", key: "canal", width: 18 },
    { header: "Meta (R$)", key: "valorMeta", width: 16 },
  ];
  // 1 linha de exemplo por canal (nome de exibição, mesmo que aparece na Central Black Friday) —
  // facilita o usuário ver o formato esperado sem precisar adivinhar. Mês de exemplo = próximo
  // mês, só pra não parecer um valor "mágico" arbitrário.
  const hoje = new Date();
  const proximoMes = hoje.getMonth() === 11 ? 1 : hoje.getMonth() + 2;
  const anoProximoMes = hoje.getMonth() === 11 ? hoje.getFullYear() + 1 : hoje.getFullYear();
  for (const canal of CANAIS_MODELO_EXCEL) {
    ws.addRow({ ano: anoProximoMes, mes: proximoMes, canal, valorMeta: 0 });
  }

  const buf = await wb.xlsx.writeBuffer();

  return new NextResponse(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="modelo-metas-comerciais.xlsx"`,
    },
  });
}

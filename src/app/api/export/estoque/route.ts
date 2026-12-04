import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getStockVsSalesCombinado } from "@/lib/metrics";
import { getGrupoRestriction, getStoreRestriction, getMarcaRestriction, getTabelaPrecoRestrictionSemAtacado } from "@/lib/permissions";
import { parseFilters, toArray, type RawSearchParams } from "@/lib/filters";
import ExcelJS from "exceljs";

// Exportação da aba Estoque × Vendas — missão "evolução completa do Radar", Pilar VI, item #9 da
// matriz de priorização. Reaproveita getStockVsSalesCombinado (mesma função da tela, unitsSold já
// é líquido de devolução) e replica EXATAMENTE a mesma composição de filtro de grupo/tamanho de
// src/app/dashboard/estoque/page.tsx (grupo cruza com a restrição de permissão, nunca amplia).
export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const rawParams: RawSearchParams = {};
  for (const [key, value] of request.nextUrl.searchParams.entries()) {
    const existing = rawParams[key];
    if (existing === undefined) rawParams[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else rawParams[key] = [existing, value];
  }

  const grupoPermitido = await getGrupoRestriction(user.role);
  const grupoSelecionado = toArray(rawParams.grupo);
  const grupoIn =
    grupoSelecionado.length > 0
      ? grupoPermitido
        ? grupoPermitido.filter((g) => grupoSelecionado.includes(g))
        : grupoSelecionado
      : grupoPermitido;
  const tamanhoSelecionado = toArray(rawParams.tamanho);
  const allowedStores = getStoreRestriction(user);
  const allowedMarcas = getMarcaRestriction(user);
  const allowedTabelasPreco = getTabelaPrecoRestrictionSemAtacado(user);
  const filters = {
    ...parseFilters(rawParams, { allowedStoreIds: allowedStores, allowedMarcas, allowedTabelasPreco }),
    grupoIn,
    tamanhoIn: tamanhoSelecionado.length > 0 ? tamanhoSelecionado : undefined,
  };

  const rows = (await getStockVsSalesCombinado(filters))
    .slice()
    .sort((a, b) => a.grupo.localeCompare(b.grupo, "pt-BR") || a.produto.localeCompare(b.produto, "pt-BR") || a.tamanho.localeCompare(b.tamanho, "pt-BR"));

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Estoque x Vendas");
  ws.addRow(["Grupo", "Produto", "Tamanho", "Estoque atual", "Vendido no período (líquido)"]);
  for (const r of rows) {
    ws.addRow([r.grupo, r.produto, r.tamanho, r.currentStock, r.unitsSold]);
  }

  const buf = await wb.xlsx.writeBuffer();

  return new NextResponse(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="estoque-vendas-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    },
  });
}

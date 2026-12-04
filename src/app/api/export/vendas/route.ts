import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { getSalesByDimension, getReturnsByDimension } from "@/lib/metrics";
import { canSeeFinancials, getGrupoRestriction, getStoreRestriction, getMarcaRestriction, getTabelaPrecoRestrictionSemAtacado } from "@/lib/permissions";
import { parseFilters, parseDimension, type RawSearchParams } from "@/lib/filters";
import ExcelJS from "exceljs";

const DIMENSION_LABEL: Record<string, string> = { grupo: "Grupo", produto: "Produto", tamanho: "Tamanho" };

// Exportação da aba Vendas (Família/produto/tamanho) — missão "evolução completa do Radar",
// Pilar VI, item #9 da matriz de priorização. Reaproveita exatamente getSalesByDimension/
// getReturnsByDimension (mesma fonte da tela, nunca um 2º cálculo divergente) e aplica a MESMA
// regra de líquida = bruta - devolução já usada em todo o resto do Radar — a tela em si só mostra
// bruto na tabela principal, mas o Excel é mais informativo de propósito (bruto, devolução E
// líquida lado a lado), sem inventar nenhum número novo.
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

  const grupoIn = await getGrupoRestriction(user.role);
  const allowedStores = getStoreRestriction(user);
  const allowedMarcas = getMarcaRestriction(user);
  const allowedTabelasPreco = getTabelaPrecoRestrictionSemAtacado(user);
  const filters = {
    ...parseFilters(rawParams, { allowedStoreIds: allowedStores, allowedMarcas, allowedTabelasPreco }),
    grupoIn,
  };
  const dimension = parseDimension(rawParams);
  const showFinancials = canSeeFinancials(user);

  const [salesRows, returnRows] = await Promise.all([
    getSalesByDimension(filters, dimension),
    getReturnsByDimension(filters, dimension),
  ]);
  const devolvidoByKey = new Map(returnRows.map((r) => [r.key, r]));

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Vendas");

  const header = [DIMENSION_LABEL[dimension] ?? "Grupo", "Unidades brutas", "Unidades devolvidas", "Unidades líquidas"];
  if (showFinancials) header.push("Receita bruta", "Valor devolvido", "Receita líquida");
  ws.addRow(header);

  for (const s of salesRows) {
    const dev = devolvidoByKey.get(s.key) ?? { unitsReturned: 0, value: 0 };
    const row = [s.key, s.unitsSold, dev.unitsReturned, s.unitsSold - dev.unitsReturned];
    if (showFinancials) row.push(s.revenue, dev.value, s.revenue - dev.value);
    ws.addRow(row);
  }

  const buf = await wb.xlsx.writeBuffer();

  return new NextResponse(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="vendas-${dimension}-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    },
  });
}

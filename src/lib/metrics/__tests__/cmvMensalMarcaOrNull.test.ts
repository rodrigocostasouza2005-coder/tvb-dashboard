import { describe, it, expect, vi, beforeEach } from "vitest";

// Bug corrigido 2026-12-07 (varredura sistemática pelo padrão descoberto na auditoria "evolução
// completa"): getCmvMensalPorGrupo filtrava marca estrito na query raw SQL, sem o OR-com-null que
// a linha de tabelaPreco (mesma query) já tinha — inconsistência dentro da mesma função.

const stockSnapshotFindMany = vi.fn();
const queryRaw = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockSnapshot: { findMany: (...a: unknown[]) => stockSnapshotFindMany(...a) },
    $queryRaw: (...a: unknown[]) => queryRaw(...a),
  },
}));

function sqlDeTodosOsFragmentos(call: unknown[]): string {
  return call
    .filter((v): v is { sql: string } => typeof v === "object" && v !== null && "sql" in v)
    .map((v) => v.sql)
    .join(" | ");
}

describe("getCmvMensalPorGrupo — marca entra com OR-com-null, não estrito", () => {
  beforeEach(() => {
    stockSnapshotFindMany.mockReset().mockResolvedValue([]);
    queryRaw.mockReset().mockResolvedValue([]);
    vi.resetModules();
  });

  it('inclui AND ("marca" = ANY ... OR "marca" IS NULL) quando marcas é fornecido', async () => {
    const { getCmvMensalPorGrupo } = await import("../custo");
    await getCmvMensalPorGrupo(
      { from: new Date("2026-01-01"), to: new Date("2026-01-31"), marcas: ["TVBSHORTS"] },
      ["Camisetas"]
    );

    const sql = sqlDeTodosOsFragmentos(queryRaw.mock.calls[0]);
    expect(sql).toContain('"marca" = ANY');
    expect(sql).toContain('"marca" IS NULL');
  });

  it("sem filtro de marca, não adiciona condição nenhuma (comportamento anterior preservado)", async () => {
    const { getCmvMensalPorGrupo } = await import("../custo");
    await getCmvMensalPorGrupo({ from: new Date("2026-01-01"), to: new Date("2026-01-31") }, ["Camisetas"]);

    const sql = sqlDeTodosOsFragmentos(queryRaw.mock.calls[0]);
    expect(sql).not.toContain('"marca"');
  });
});

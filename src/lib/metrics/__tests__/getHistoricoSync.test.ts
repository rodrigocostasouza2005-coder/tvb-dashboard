import { describe, it, expect, vi, beforeEach } from "vitest";

// Tela de Qualidade de Dados (missão "evolução completa do Radar", Pilar I, item #7 da matriz de
// priorização, 2026-12) — histórico/tendência de sync por fonte, não só a última tentativa.

const syncLogFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    syncLog: { findMany: (...a: unknown[]) => syncLogFindMany(...a) },
  },
}));

beforeEach(() => {
  syncLogFindMany.mockReset();
});

describe("getHistoricoSync", () => {
  it("agrega tentativas/falhas/taxa de sucesso por fonte", async () => {
    syncLogFindMany.mockResolvedValue([
      { source: "SALES", status: "SUCCESS", startedAt: new Date("2026-12-01T10:00:00Z"), finishedAt: new Date("2026-12-01T10:00:10Z"), message: null },
      { source: "SALES", status: "FAILED", startedAt: new Date("2026-12-01T09:00:00Z"), finishedAt: new Date("2026-12-01T09:00:05Z"), message: "timeout" },
      { source: "SALES", status: "SUCCESS", startedAt: new Date("2026-12-01T08:00:00Z"), finishedAt: new Date("2026-12-01T08:00:15Z"), message: null },
    ]);

    const { getHistoricoSync } = await import("../core");
    const r = await getHistoricoSync(14);

    expect(r.porFonte).toHaveLength(1);
    expect(r.porFonte[0]).toMatchObject({ source: "SALES", totalTentativas: 3, totalFalhas: 1 });
    expect(r.porFonte[0].taxaSucessoPct).toBeCloseTo((2 / 3) * 100, 1);
    // duração média só das 3 (10s, 5s, 15s) = 10s = 10000ms
    expect(r.porFonte[0].duracaoMediaMs).toBe(10_000);
  });

  it("falhasRecentes lista só os status FAILED, mais recentes primeiro (ordem já vem do banco)", async () => {
    syncLogFindMany.mockResolvedValue([
      { source: "STOCK", status: "FAILED", startedAt: new Date("2026-12-02T10:00:00Z"), finishedAt: new Date("2026-12-02T10:00:05Z"), message: "erro B" },
      { source: "SALES", status: "SUCCESS", startedAt: new Date("2026-12-01T10:00:00Z"), finishedAt: new Date("2026-12-01T10:00:05Z"), message: null },
      { source: "RETURNS", status: "FAILED", startedAt: new Date("2026-11-30T10:00:00Z"), finishedAt: null, message: "erro A" },
    ]);

    const { getHistoricoSync } = await import("../core");
    const r = await getHistoricoSync(14);

    expect(r.falhasRecentes).toHaveLength(2);
    expect(r.falhasRecentes.map((f) => f.message)).toEqual(["erro B", "erro A"]);
    expect(r.totalFalhasNaJanela).toBe(2);
  });

  // Achado da auditoria "evolução completa" (2026-12): falhasRecentes corta em 50 (achado
  // deliberado de performance), mas sem totalFalhasNaJanela o badge da UI mostrava "50" sem
  // indicar que o total real era maior — truncamento sem aviso, contra o princípio desta sessão
  // de nunca esconder dado sem avisar.
  it("totalFalhasNaJanela reflete o total real, mesmo quando falhasRecentes corta em 50", async () => {
    const logs = Array.from({ length: 60 }, (_, i) => ({
      source: "SALES",
      status: "FAILED" as const,
      startedAt: new Date(`2026-12-01T${String(i % 24).padStart(2, "0")}:00:00Z`),
      finishedAt: new Date(`2026-12-01T${String(i % 24).padStart(2, "0")}:00:05Z`),
      message: `erro ${i}`,
    }));
    syncLogFindMany.mockResolvedValue(logs);

    const { getHistoricoSync } = await import("../core");
    const r = await getHistoricoSync(14);

    expect(r.falhasRecentes).toHaveLength(50);
    expect(r.totalFalhasNaJanela).toBe(60);
  });

  it("fonte sem nenhuma tentativa no período não aparece em porFonte (nunca inventa linha vazia)", async () => {
    syncLogFindMany.mockResolvedValue([]);

    const { getHistoricoSync } = await import("../core");
    const r = await getHistoricoSync(14);

    expect(r.porFonte).toEqual([]);
    expect(r.falhasRecentes).toEqual([]);
  });

  it("taxaSucessoPct e duracaoMediaMs são null quando não há como calcular, nunca 0 ou NaN por omissão", async () => {
    syncLogFindMany.mockResolvedValue([
      { source: "GIFTS", status: "FAILED", startedAt: new Date("2026-12-01T10:00:00Z"), finishedAt: null, message: "sem finishedAt" },
    ]);

    const { getHistoricoSync } = await import("../core");
    const r = await getHistoricoSync(14);

    expect(r.porFonte[0].duracaoMediaMs).toBeNull();
    expect(r.porFonte[0].taxaSucessoPct).toBe(0); // 1 tentativa, 1 falha -> 0% sucesso (calculável, correto)
  });

  // Achado real validando contra o dev (2026-12): tentativas que falham em poucos ms às vezes
  // têm finishedAt uns ms ANTES de startedAt (artefato do caminho de falha rápida em
  // sync-runner.ts) — sem o clamp, a duração média exibida ficava negativa.
  it("nunca reporta duracaoMediaMs negativa, mesmo quando finishedAt vem antes de startedAt", async () => {
    syncLogFindMany.mockResolvedValue([
      { source: "SALES", status: "FAILED", startedAt: new Date("2026-12-01T10:00:00.100Z"), finishedAt: new Date("2026-12-01T10:00:00.097Z"), message: "falha rápida" },
    ]);

    const { getHistoricoSync } = await import("../core");
    const r = await getHistoricoSync(14);

    expect(r.porFonte[0].duracaoMediaMs).toBe(0);
  });
});

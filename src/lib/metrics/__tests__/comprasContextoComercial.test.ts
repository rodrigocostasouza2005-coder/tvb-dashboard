import { describe, it, expect, vi } from "vitest";
import type { DesempenhoComercialMes } from "../desempenho-comercial";

const getDesempenhoComercialMes = vi.fn();
// Mock isolado (sem vi.importActual) — importActual carrega o módulo real, que puxa @/lib/prisma e
// tenta inicializar conexão real com o banco, estourando o timeout padrão do teste. Como
// compras-contexto-comercial só usa getDesempenhoComercialMes em runtime (o resto é só tipo), não
// precisa de nenhum export real aqui.
vi.mock("../desempenho-comercial", () => ({ getDesempenhoComercialMes: (...a: unknown[]) => getDesempenhoComercialMes(...a) }));

function mockDesempenho(overrides: Partial<DesempenhoComercialMes>): DesempenhoComercialMes {
  return {
    ano: 2026,
    mes: 12,
    canais: [],
    metaTotal: 500_000,
    realizadoTotal: 350_000,
    percentualAtingimentoTotal: 70,
    faltaTotal: 150_000,
    ritmo: {
      diaAtual: 22,
      totalDiasNoMes: 31,
      diasRestantesParaRitmo: 10,
      diasRestantesParaProjecao: 9,
      diasTranscorridos: 22,
      ritmoNecessario: 15_000,
      projecaoFechamento: 493_181.82,
      mesVigente: true,
    },
    ...overrides,
  };
}

// getContextoComercialMes é só reshape de getDesempenhoComercialMes (Parte 5, pedido do Rodrigo
// 2026-12-11) — zero cálculo novo, então o teste é sobre o mapeamento ficar fiel, não sobre
// recalcular meta/ritmo/projeção (isso já é coberto por desempenhoComercial.test.ts).
describe("getContextoComercialMes", () => {
  it("repassa meta/realizado/atingimento/falta e ritmo/projeção sem recalcular nada", async () => {
    getDesempenhoComercialMes.mockResolvedValue(mockDesempenho({}));

    const { getContextoComercialMes } = await import("../compras-contexto-comercial");
    const r = await getContextoComercialMes(2026, 12);

    expect(getDesempenhoComercialMes).toHaveBeenCalledWith(2026, 12);
    expect(r).toEqual({
      ano: 2026,
      mes: 12,
      mesVigente: true,
      metaTotal: 500_000,
      realizadoTotal: 350_000,
      percentualAtingimentoGeral: 70,
      faltaTotal: 150_000,
      diasRestantes: 10,
      ritmoNecessario: 15_000,
      projecaoFechamento: 493_181.82,
    });
  });

  it("mês não vigente -> diasRestantes fica null (ritmo não faz sentido fora do mês atual)", async () => {
    getDesempenhoComercialMes.mockResolvedValue(
      mockDesempenho({
        ritmo: { diaAtual: 31, totalDiasNoMes: 31, diasRestantesParaRitmo: 0, diasRestantesParaProjecao: 0, diasTranscorridos: 31, ritmoNecessario: null, projecaoFechamento: null, mesVigente: false },
      })
    );

    const { getContextoComercialMes } = await import("../compras-contexto-comercial");
    const r = await getContextoComercialMes(2026, 1);

    expect(r.mesVigente).toBe(false);
    expect(r.diasRestantes).toBeNull();
  });

  it("sem meta cadastrada (metaTotal null) -> percentualAtingimentoGeral e faltaTotal ficam null, nunca 0 fake", async () => {
    getDesempenhoComercialMes.mockResolvedValue(mockDesempenho({ metaTotal: null, percentualAtingimentoTotal: null, faltaTotal: null }));

    const { getContextoComercialMes } = await import("../compras-contexto-comercial");
    const r = await getContextoComercialMes(2026, 12);

    expect(r.metaTotal).toBeNull();
    expect(r.percentualAtingimentoGeral).toBeNull();
    expect(r.faltaTotal).toBeNull();
  });
});

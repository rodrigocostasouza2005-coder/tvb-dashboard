import { describe, it, expect } from "vitest";
import { calcularRitmoEProjecao } from "../desempenho-comercial";

// Função PURA, sem Prisma — off-by-one de dia é o risco real aqui, não lógica de negócio.
describe("calcularRitmoEProjecao", () => {
  it("exemplo do pedido original do Rodrigo: meta 500k, realizado 350k, falta 150k, 10 dias restantes -> 15k/dia", () => {
    // Mês com 31 dias, hoje = dia 22 -> diasRestantesParaRitmo = 31-22+1 = 10 (bate com o exemplo).
    const r = calcularRitmoEProjecao({ ano: 2026, mes: 12, metaTotal: 500_000, realizadoTotal: 350_000, hojeBrasiliaStr: "2026-12-22" });
    expect(r.mesVigente).toBe(true);
    expect(r.diasRestantesParaRitmo).toBe(10);
    expect(r.ritmoNecessario).toBeCloseTo(15_000, 2);
  });

  it("dias restantes PARA PROJEÇÃO não inclui hoje de novo (evita contar hoje 2x)", () => {
    const r = calcularRitmoEProjecao({ ano: 2026, mes: 12, metaTotal: 500_000, realizadoTotal: 350_000, hojeBrasiliaStr: "2026-12-22" });
    expect(r.diasTranscorridos).toBe(22);
    expect(r.diasRestantesParaProjecao).toBe(9); // 31 - 22, sem +1
    expect(r.diasRestantesParaRitmo).toBe(10); // 31 - 22 + 1, com +1 (inclui hoje)
  });

  it("projeção de fechamento = realizado + (média diária observada * dias futuros)", () => {
    // média diária = 350000/22 ≈ 15909,09; projeção = 350000 + 15909,09*9 ≈ 493181,82
    const r = calcularRitmoEProjecao({ ano: 2026, mes: 12, metaTotal: 500_000, realizadoTotal: 350_000, hojeBrasiliaStr: "2026-12-22" });
    expect(r.projecaoFechamento).toBeCloseTo(350_000 + (350_000 / 22) * 9, 2);
  });

  it("mês fora do vigente -> ritmo e projeção ficam null (não faz sentido calcular pro passado/futuro)", () => {
    const r = calcularRitmoEProjecao({ ano: 2026, mes: 1, metaTotal: 500_000, realizadoTotal: 350_000, hojeBrasiliaStr: "2026-12-22" });
    expect(r.mesVigente).toBe(false);
    expect(r.ritmoNecessario).toBeNull();
    expect(r.projecaoFechamento).toBeNull();
  });

  it("sem meta cadastrada (metaTotal null) -> falta/ritmo ficam null, nunca 0 fake", () => {
    const r = calcularRitmoEProjecao({ ano: 2026, mes: 12, metaTotal: null, realizadoTotal: 350_000, hojeBrasiliaStr: "2026-12-22" });
    expect(r.ritmoNecessario).toBeNull();
    // projeção continua calculável mesmo sem meta (é sobre o realizado, não sobre a meta).
    expect(r.projecaoFechamento).not.toBeNull();
  });

  it("meta já atingida (falta = 0) -> ritmoNecessario é 0, não null nem negativo", () => {
    const r = calcularRitmoEProjecao({ ano: 2026, mes: 12, metaTotal: 300_000, realizadoTotal: 350_000, hojeBrasiliaStr: "2026-12-22" });
    expect(r.ritmoNecessario).toBe(0);
  });

  it("último dia do mês (dia 31) -> diasRestantesParaRitmo=1 (ainda hoje), diasRestantesParaProjecao=0", () => {
    const r = calcularRitmoEProjecao({ ano: 2026, mes: 12, metaTotal: 500_000, realizadoTotal: 480_000, hojeBrasiliaStr: "2026-12-31" });
    expect(r.diasRestantesParaRitmo).toBe(1);
    expect(r.diasRestantesParaProjecao).toBe(0);
    expect(r.projecaoFechamento).toBe(480_000); // sem dias futuros, projeção = realizado atual
  });

  it("fevereiro (28 dias, ano não bissexto) calcula totalDiasNoMes corretamente", () => {
    const r = calcularRitmoEProjecao({ ano: 2027, mes: 2, metaTotal: 100_000, realizadoTotal: 0, hojeBrasiliaStr: "2027-02-01" });
    expect(r.totalDiasNoMes).toBe(28);
  });

  it("dia 1 do mês: diasTranscorridos=1 (nunca 0, nunca divide por zero)", () => {
    const r = calcularRitmoEProjecao({ ano: 2026, mes: 12, metaTotal: 100_000, realizadoTotal: 5_000, hojeBrasiliaStr: "2026-12-01" });
    expect(r.diasTranscorridos).toBe(1);
    expect(r.projecaoFechamento).not.toBeNaN();
  });
});

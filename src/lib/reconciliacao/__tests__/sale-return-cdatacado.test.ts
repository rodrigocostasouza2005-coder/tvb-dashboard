import { describe, it, expect } from "vitest";
import { reconciliarSaleReturnCdAtacado, type MatchSide } from "../sale-return-cdatacado";

// Etapa 8 (2026-12-02) — reconciliação Sale(fatura)<->Return(vendaspdv) do canal cd-atacado.
// dapicVendaId NUNCA é usado como critério de match aqui (espaços de Id diferentes entre os dois
// endpoints) — só Cliente.Id + cronologia + produto/tamanho + valor(-frete). Ver
// docs/etapa8-reconciliacao-cdatacado-detalhamento.md pro relatório completo com dados reais.

function sale(partial: Partial<MatchSide> & Pick<MatchSide, "dapicVendaId" | "clienteId" | "data">): MatchSide {
  return {
    storeId: "store-atacado",
    itemIndex: 0,
    cod: "SKU-1",
    tamanho: "M",
    quantidade: 1,
    valor: 100,
    frete: 0,
    ...partial,
  };
}

function ret(partial: Partial<MatchSide> & Pick<MatchSide, "dapicVendaId" | "clienteId" | "data">): MatchSide {
  return {
    storeId: "store-atacado",
    itemIndex: 0,
    cod: "SKU-1",
    tamanho: "M",
    quantidade: 1,
    valor: 100,
    ...partial,
  };
}

describe("reconciliarSaleReturnCdAtacado", () => {
  it("C1 óbvio: mesmo cliente, fatura antes da devolução, mesmo produto/tamanho, valor exato", () => {
    const s = sale({ dapicVendaId: 1001, clienteId: 55, data: new Date("2026-10-01"), valor: 199.9 });
    const r = ret({ dapicVendaId: 7001, clienteId: 55, data: new Date("2026-10-15"), valor: 199.9 });

    const resultado = reconciliarSaleReturnCdAtacado([s], [r]);

    expect(resultado.pares).toHaveLength(1);
    expect(resultado.pares[0]).toMatchObject({ tier: "C1", freteAbsorvido: 0 });
    expect(resultado.c3).toHaveLength(0);
    expect(resultado.x).toHaveLength(0);
    expect(resultado.semCandidato).toHaveLength(0);
  });

  it("C2: valor só bate subtraindo o ValorFrete da fatura (frete nunca é devolvido ao cliente)", () => {
    const s = sale({ dapicVendaId: 1002, clienteId: 56, data: new Date("2026-10-01"), valor: 250, frete: 30 });
    const r = ret({ dapicVendaId: 7002, clienteId: 56, data: new Date("2026-10-10"), valor: 220 }); // 250 - 30

    const resultado = reconciliarSaleReturnCdAtacado([s], [r]);

    expect(resultado.pares).toHaveLength(1);
    expect(resultado.pares[0]).toMatchObject({ tier: "C2", freteAbsorvido: 30 });
  });

  it("C3: 2 faturas distintas do mesmo cliente batem como candidatas — não resolve", () => {
    const s1 = sale({ dapicVendaId: 1003, clienteId: 57, data: new Date("2026-09-01"), valor: 300 });
    const s2 = sale({ dapicVendaId: 1004, clienteId: 57, data: new Date("2026-09-15"), valor: 300 });
    const r = ret({ dapicVendaId: 7003, clienteId: 57, data: new Date("2026-10-01"), valor: 300 });

    const resultado = reconciliarSaleReturnCdAtacado([s1, s2], [r]);

    expect(resultado.pares).toHaveLength(0);
    expect(resultado.c3).toHaveLength(1);
    expect(resultado.c3[0].return).toBe(r);
    expect(resultado.c3[0].candidatosSale.map((c) => c.dapicVendaId).sort()).toEqual([1003, 1004]);
  });

  it("X: 2 devoluções distintas reclamam a mesma linha de fatura e a soma excede a quantidade vendida", () => {
    // Fatura: 1 unidade vendida. 2 devoluções diferentes (clientes diferentes por simplicidade,
    // mas poderia ser o mesmo) tentam casar com a MESMA linha — soma de quantidade (1+1=2) > 1.
    const s = sale({ dapicVendaId: 1005, clienteId: 58, data: new Date("2026-08-01"), valor: 150, quantidade: 1 });
    const r1 = ret({ dapicVendaId: 7004, clienteId: 58, data: new Date("2026-08-10"), valor: 150, quantidade: 1 });
    const r2 = ret({ dapicVendaId: 7005, clienteId: 58, data: new Date("2026-08-20"), valor: 150, quantidade: 1 });

    const resultado = reconciliarSaleReturnCdAtacado([s], [r1, r2]);

    expect(resultado.pares).toHaveLength(0);
    expect(resultado.x).toHaveLength(1);
    expect(resultado.x[0].sale).toBe(s);
    expect(resultado.x[0].returnsConflitantes.map((r) => r.dapicVendaId).sort()).toEqual([7004, 7005]);
  });

  it("tamanho incompatível nunca casa, mesmo com cliente/cronologia/valor exatos", () => {
    const s = sale({ dapicVendaId: 1006, clienteId: 59, data: new Date("2026-07-01"), valor: 100, tamanho: "P" });
    const r = ret({ dapicVendaId: 7006, clienteId: 59, data: new Date("2026-07-10"), valor: 100, tamanho: "G" });

    const resultado = reconciliarSaleReturnCdAtacado([s], [r]);

    expect(resultado.pares).toHaveLength(0);
    expect(resultado.c3).toHaveLength(0);
    expect(resultado.x).toHaveLength(0);
    expect(resultado.semCandidato).toHaveLength(1);
    expect(resultado.semCandidato[0]).toBe(r);
  });

  it("cliente diferente nunca casa, mesmo com produto/tamanho/valor exatos", () => {
    const s = sale({ dapicVendaId: 1007, clienteId: 60, data: new Date("2026-06-01"), valor: 80 });
    const r = ret({ dapicVendaId: 7007, clienteId: 61, data: new Date("2026-06-10"), valor: 80 });

    const resultado = reconciliarSaleReturnCdAtacado([s], [r]);

    expect(resultado.pares).toHaveLength(0);
    expect(resultado.semCandidato).toHaveLength(1);
  });

  it("cronologia invertida (devolução antes da fatura) não casa — fatura precisa vir ANTES", () => {
    const s = sale({ dapicVendaId: 1008, clienteId: 62, data: new Date("2026-10-20"), valor: 100 });
    const r = ret({ dapicVendaId: 7008, clienteId: 62, data: new Date("2026-10-10"), valor: 100 }); // antes da fatura

    const resultado = reconciliarSaleReturnCdAtacado([s], [r]);

    expect(resultado.pares).toHaveLength(0);
    expect(resultado.semCandidato).toHaveLength(1);
  });

  it("valor que não bate nem exato nem subtraindo frete não casa", () => {
    const s = sale({ dapicVendaId: 1009, clienteId: 63, data: new Date("2026-05-01"), valor: 100, frete: 10 });
    const r = ret({ dapicVendaId: 7009, clienteId: 63, data: new Date("2026-05-10"), valor: 70 }); // nem 100 nem 90

    const resultado = reconciliarSaleReturnCdAtacado([s], [r]);

    expect(resultado.pares).toHaveLength(0);
    expect(resultado.semCandidato).toHaveLength(1);
  });

  it("múltiplos pares independentes são todos classificados corretamente na mesma chamada", () => {
    const sC1 = sale({ dapicVendaId: 2001, clienteId: 70, data: new Date("2026-10-01"), valor: 50 });
    const rC1 = ret({ dapicVendaId: 8001, clienteId: 70, data: new Date("2026-10-05"), valor: 50 });
    const sC2 = sale({ dapicVendaId: 2002, clienteId: 71, data: new Date("2026-10-01"), valor: 60, frete: 5, cod: "SKU-2" });
    const rC2 = ret({ dapicVendaId: 8002, clienteId: 71, data: new Date("2026-10-05"), valor: 55, cod: "SKU-2" });

    const resultado = reconciliarSaleReturnCdAtacado([sC1, sC2], [rC1, rC2]);

    expect(resultado.pares).toHaveLength(2);
    const tiers = resultado.pares.map((p) => p.tier).sort();
    expect(tiers).toEqual(["C1", "C2"]);
  });
});

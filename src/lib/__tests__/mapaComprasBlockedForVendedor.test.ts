import { describe, it, expect } from "vitest";
import { defaultAllowedTabs, hasTabAccess } from "../tabs";

// Achado da auditoria "evolução completa" (2026-12-07): Mapa de Compras não tinha nenhuma
// restrição de loja/marca/tabela, inconsistente com as telas-irmãs do mesmo menu (distribuicao-
// estoque/planejamento-estoque). As funções de métrica por trás são empresa-toda por design (não
// dá pra restringir por loja sem reescrever o motor de recomendação de compra), então Rodrigo
// confirmou bloquear por padrão — mesma régua já aplicada a black-friday/performance/analytics-site.

describe("mapa-compras — bloqueada por padrão pra VENDEDOR", () => {
  it("defaultAllowedTabs(VENDEDOR) não inclui mapa-compras", () => {
    const allowed = defaultAllowedTabs("VENDEDOR");
    expect(allowed).not.toContain("mapa-compras");
  });

  it("ADMIN continua com acesso padrão a mapa-compras (não é um bloqueio geral)", () => {
    const allowed = defaultAllowedTabs("ADMIN");
    expect(allowed).toContain("mapa-compras");
  });

  it("hasTabAccess: VENDEDOR sem allowedTabs explícito (usa o default) não acessa mapa-compras", () => {
    const user = { allowedTabs: [] as string[] };
    expect(hasTabAccess(user, "mapa-compras", "VENDEDOR")).toBe(false);
  });

  it("hasTabAccess: VENDEDOR com override explícito liberando mapa-compras acessa normalmente", () => {
    const user = { allowedTabs: ["mapa-compras"] };
    expect(hasTabAccess(user, "mapa-compras", "VENDEDOR")).toBe(true);
  });

  it("hasTabAccess: ADMIN sem allowedTabs explícito acessa mapa-compras normalmente", () => {
    const user = { allowedTabs: [] as string[] };
    expect(hasTabAccess(user, "mapa-compras", "ADMIN")).toBe(true);
  });
});

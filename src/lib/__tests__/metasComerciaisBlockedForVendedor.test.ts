import { describe, it, expect } from "vitest";
import { defaultAllowedTabs, hasTabAccess } from "../tabs";

// Metas Comerciais (pedido confirmado do Rodrigo, 2026-12-11) — mesma régua de dado financeiro/
// estratégico já aplicada a black-friday/performance/analytics-site/mapa-compras: bloqueada por
// padrão pro VENDEDOR, admin libera manualmente se quiser. Mesmo padrão de teste de
// mapaComprasBlockedForVendedor.test.ts.

describe("metas-comerciais — bloqueada por padrão pra VENDEDOR", () => {
  it("defaultAllowedTabs(VENDEDOR) não inclui metas-comerciais", () => {
    const allowed = defaultAllowedTabs("VENDEDOR");
    expect(allowed).not.toContain("metas-comerciais");
  });

  it("ADMIN continua com acesso padrão a metas-comerciais (não é um bloqueio geral)", () => {
    const allowed = defaultAllowedTabs("ADMIN");
    expect(allowed).toContain("metas-comerciais");
  });

  it("hasTabAccess: VENDEDOR sem allowedTabs explícito (usa o default) não acessa metas-comerciais", () => {
    const user = { allowedTabs: [] as string[] };
    expect(hasTabAccess(user, "metas-comerciais", "VENDEDOR")).toBe(false);
  });

  it("hasTabAccess: VENDEDOR com override explícito liberando metas-comerciais acessa normalmente", () => {
    const user = { allowedTabs: ["metas-comerciais"] };
    expect(hasTabAccess(user, "metas-comerciais", "VENDEDOR")).toBe(true);
  });

  it("hasTabAccess: ADMIN sem allowedTabs explícito acessa metas-comerciais normalmente", () => {
    const user = { allowedTabs: [] as string[] };
    expect(hasTabAccess(user, "metas-comerciais", "ADMIN")).toBe(true);
  });
});

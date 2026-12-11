import { describe, it, expect } from "vitest";
import { validarLinhasMetaComercial, CANAIS_MODELO_EXCEL, type LinhaExcelBruta } from "../validacao";

function linha(overrides: Partial<LinhaExcelBruta> = {}): LinhaExcelBruta {
  return { linha: 2, ano: 2026, mes: 12, canal: "Site (CD)", valorMeta: 500000, ...overrides };
}

describe("validarLinhasMetaComercial", () => {
  it("linha totalmente válida entra em validas, sem erro", () => {
    const { validas, erros } = validarLinhasMetaComercial([linha()]);
    expect(erros).toEqual([]);
    expect(validas).toEqual([{ linha: 2, ano: 2026, mes: 12, canalCode: "CD", valorMeta: 500000 }]);
  });

  it("campo vazio (cada um dos 4) gera erro com a linha certa", () => {
    const casos: [Partial<LinhaExcelBruta>, string][] = [
      [{ ano: null }, "Ano"],
      [{ mes: "" }, "Mês"],
      [{ canal: undefined }, "Canal"],
      [{ valorMeta: "" }, "Meta"],
    ];
    for (const [overrides, campoEsperado] of casos) {
      const { validas, erros } = validarLinhasMetaComercial([linha(overrides)]);
      expect(validas).toEqual([]);
      expect(erros).toHaveLength(1);
      expect(erros[0].mensagem).toContain("Linha 2");
      expect(erros[0].mensagem).toContain(campoEsperado);
    }
  });

  it("canal inexistente é rejeitado com o nome que veio no arquivo na mensagem", () => {
    const { validas, erros } = validarLinhasMetaComercial([linha({ canal: "Shopping Leblon" })]);
    expect(validas).toEqual([]);
    expect(erros[0].mensagem).toBe('Linha 2: canal "Shopping Leblon" não reconhecido.');
  });

  it("canal aceita nome de exibição E código cru, case-insensitive", () => {
    const entradas = ["Site (CD)", "cd", "CD", "TVB Leblon", "leblon", "Rio Sul", "rio sul", "TVB Barra", "barra", "ATACADO", "atacado"];
    for (const canal of entradas) {
      const { validas, erros } = validarLinhasMetaComercial([linha({ canal })]);
      expect(erros, `canal "${canal}" deveria ser aceito`).toEqual([]);
      expect(validas).toHaveLength(1);
    }
  });

  it("valor negativo é rejeitado", () => {
    const { validas, erros } = validarLinhasMetaComercial([linha({ valorMeta: -100 })]);
    expect(validas).toEqual([]);
    expect(erros[0].mensagem).toBe("Linha 2: meta não pode ser negativa.");
  });

  it("formato de valor monetário: aceita BR com milhar, BR simples, número puro e R$ prefixado", () => {
    const casos: [unknown, number][] = [
      [500000, 500000],
      ["500000", 500000],
      ["500000.50", 500000.5],
      ["500000,50", 500000.5],
      ["500.000,50", 500000.5],
      ["R$ 500.000,50", 500000.5],
    ];
    for (const [valorMeta, esperado] of casos) {
      const { validas, erros } = validarLinhasMetaComercial([linha({ valorMeta })]);
      expect(erros, `valor "${valorMeta}" deveria ser válido`).toEqual([]);
      expect(validas[0].valorMeta).toBeCloseTo(esperado, 2);
    }
  });

  it("formato de valor monetário inválido (texto que não é número) é rejeitado", () => {
    const { validas, erros } = validarLinhasMetaComercial([linha({ valorMeta: "não é número" })]);
    expect(validas).toEqual([]);
    expect(erros[0].mensagem).toBe("Linha 2: formato inválido em Meta (R$).");
  });

  it("mês fora de 1-12 é rejeitado como formato inválido", () => {
    const { validas, erros } = validarLinhasMetaComercial([linha({ mes: 13 })]);
    expect(validas).toEqual([]);
    expect(erros[0].mensagem).toContain("Mês");
  });

  it("ano não numérico é rejeitado como formato inválido", () => {
    const { validas, erros } = validarLinhasMetaComercial([linha({ ano: "vinte e vinte e seis" })]);
    expect(validas).toEqual([]);
    expect(erros[0].mensagem).toContain("Ano");
  });

  it("duplicata de mesmo canal+mês+ano dentro do arquivo — 1ª linha válida, 2ª rejeitada apontando a 1ª", () => {
    const { validas, erros } = validarLinhasMetaComercial([linha({ linha: 2 }), linha({ linha: 5 })]);
    expect(validas).toHaveLength(1);
    expect(validas[0].linha).toBe(2);
    expect(erros).toHaveLength(1);
    expect(erros[0].mensagem).toBe("Linha 5: duplicado com a linha 2 (mesmo canal, mês e ano).");
  });

  it("mesmo canal em meses DIFERENTES não é duplicata", () => {
    const { validas, erros } = validarLinhasMetaComercial([linha({ linha: 2, mes: 11 }), linha({ linha: 3, mes: 12 })]);
    expect(erros).toEqual([]);
    expect(validas).toHaveLength(2);
  });

  it("arquivo com várias linhas mistura válidas e inválidas corretamente, cada erro aponta a linha certa", () => {
    const { validas, erros } = validarLinhasMetaComercial([
      linha({ linha: 2 }),
      linha({ linha: 3, canal: "Marte" }),
      linha({ linha: 4, valorMeta: -1 }),
      linha({ linha: 5, mes: "10" }),
    ]);
    expect(validas.map((v) => v.linha)).toEqual([2, 5]);
    expect(erros.map((e) => e.linha)).toEqual([3, 4]);
  });

  it("CANAIS_MODELO_EXCEL expõe os 5 nomes de exibição pro modelo de download", () => {
    expect(CANAIS_MODELO_EXCEL).toEqual(["Site (CD)", "TVB Leblon", "TVB Rio Sul", "TVB Barra", "ATACADO"]);
  });
});

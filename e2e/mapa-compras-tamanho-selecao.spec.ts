import { test, expect, type Page } from "@playwright/test";

// Valida num navegador REAL o seletor de tamanho dentro do painel de detalhe da Visão Analítica
// do Mapa de Compras (pedido do Rodrigo, 2026-12-16): grupo → produto → tamanho, com a info de
// compra (estoque/vendido/compra sugerida) mudando pra cada tamanho selecionado. Roda contra o
// banco de DEV (.env.local) com dado real — por isso procura dinamicamente o primeiro produto com
// grade por tamanho, em vez de fixar um nome de produto específico.
async function login(page: Page) {
  await page.goto("/login");
  await page.fill("#email", "rodrigo@tvbshorts.com");
  await page.fill("#password", "trocar123");
  await page.click('button[type="submit"]');
  await page.waitForURL("**/dashboard");
}

// Clica produtos em sequência até achar um que tenha grade por tamanho (chips visíveis no painel
// de detalhe) — produtos sem grade (achado conhecido, grade vazia em casos raros) são pulados sem
// falhar o teste. Opera SÓ dentro dos grupos já abertos por padrão (o componente auto-abre o
// grupo com mais pendência, ver seletor-produto-compacto.tsx) — abrir TODOS os ~20 grupos de
// propósito (testado e descartado) sobrecarrega o `next dev` sem build otimizado (todo grupo
// renderiza seu próprio gráfico) a ponto de derrubar o servidor local.
async function selecionarProdutoComGrade(page: Page): Promise<string> {
  // Primeira abertura da rota no `next dev` (sem build otimizado) agrega o catálogo inteiro e
  // pode passar de 60s pra compilar/renderizar (mesmo motivo do timeout de 120s em
  // playwright.config.ts) — espera o cabeçalho real da seção aparecer antes de procurar botões,
  // em vez de confiar só no "load" do goto (que resolve antes do conteúdo client-side existir).
  await expect(page.getByText("Mapa de Estoque e Demanda")).toBeVisible({ timeout: 100_000 });

  // Linha de produto (LinhaProdutoCompacta) — classes exatas: rounded-md border + text-left +
  // text-xs + transition-colors + hover:bg-[var(--page-plane)]. Só os produtos JÁ visíveis (grupo
  // auto-aberto), sem clicar em cabeçalho nenhum.
  const produtoButtons = page.locator("button.rounded-md.border.text-left.text-xs.transition-colors");
  const totalProdutos = await produtoButtons.count();
  const chips = page.getByRole("group", { name: "Selecionar tamanho" }).locator("button");
  for (let i = 0; i < Math.min(totalProdutos, 25); i++) {
    const nomeProduto = (await produtoButtons.nth(i).locator("span").first().textContent()) ?? "";
    await produtoButtons.nth(i).click();
    // Espera o React re-renderizar o painel de detalhe (client-state, sem round-trip de servidor)
    // antes de checar os chips — `.count()` sozinho roda ANTES do commit do novo render e dava
    // falso negativo em quase todo produto testado.
    const apareceram = await chips
      .first()
      .waitFor({ state: "visible", timeout: 2000 })
      .then(() => true)
      .catch(() => false);
    if (apareceram) return nomeProduto;
  }
  throw new Error("Nenhum produto com grade por tamanho encontrado entre os produtos já visíveis (grupo auto-aberto) no dado de dev atual.");
}

test("seleção grupo→produto→tamanho mostra a info de compra isolada por tamanho", async ({ page }) => {
  await login(page);
  await page.goto("/dashboard/mapa-compras");

  await selecionarProdutoComGrade(page);

  const chips = page.getByRole("group", { name: "Selecionar tamanho" }).locator("button");
  const totalChips = await chips.count();
  expect(totalChips).toBeGreaterThan(0);

  // Painel ainda sem tamanho selecionado: nenhum card de destaque, só o gráfico geral.
  await expect(page.getByText(/^Tamanho .* — só esta combinação produto\+tamanho$/)).toHaveCount(0);

  // Seleciona o 1º tamanho — chip fica marcado (aria-pressed) e o card de destaque aparece.
  const primeiroChip = chips.nth(0);
  const tamanho1 = (await primeiroChip.textContent())?.trim() ?? "";
  await primeiroChip.click();
  await expect(primeiroChip).toHaveAttribute("aria-pressed", "true");
  const cardDestaque = page.getByText(new RegExp(`^Tamanho ${tamanho1.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} — só esta combinação produto\\+tamanho$`));
  await expect(cardDestaque).toBeVisible();
  // O card de destaque tem exatamente as 3 informações isoladas daquele tamanho (estoque atual,
  // vendido no período, compra sugerida estimada) — nunca o cálculo agregado do produto inteiro.
  // Classe exata do card (produto-detalhe-panel.tsx) — `.first()` porque `has:` casa com todo
  // ancestral que contém o texto, não só o card mais interno.
  const cardContainer = page.locator("div.rounded-md.border.p-2\\.5", { has: cardDestaque }).first();
  await expect(cardContainer.getByText("Estoque atual")).toBeVisible();
  await expect(cardContainer.getByText("Vendido no período")).toBeVisible();
  await expect(cardContainer.getByText("Compra sugerida (estimada)")).toBeVisible();

  if (totalChips > 1) {
    // Troca pra um 2º tamanho diferente — o chip anterior desmarca, o novo marca, e o card de
    // destaque atualiza pro novo tamanho (confirma que a seleção reage corretamente, 1 de cada vez).
    const segundoChip = chips.nth(1);
    const tamanho2 = (await segundoChip.textContent())?.trim() ?? "";
    await segundoChip.click();
    await expect(segundoChip).toHaveAttribute("aria-pressed", "true");
    await expect(primeiroChip).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByText(new RegExp(`^Tamanho ${tamanho2.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} — só esta combinação produto\\+tamanho$`))).toBeVisible();
  }

  // Clicar de novo no chip ativo desseleciona e volta pra visão geral (card de destaque some).
  const chipAtivo = page.locator('button[aria-pressed="true"]').first();
  await chipAtivo.click();
  await expect(page.getByText(/— só esta combinação produto\+tamanho$/)).toHaveCount(0);
});

test("troca de produto reseta o tamanho selecionado (não herda seleção do produto anterior)", async ({ page }) => {
  await login(page);
  await page.goto("/dashboard/mapa-compras");

  const nomeProduto1 = await selecionarProdutoComGrade(page);
  const chips = page.getByRole("group", { name: "Selecionar tamanho" }).locator("button");
  await chips.nth(0).click();
  await expect(chips.nth(0)).toHaveAttribute("aria-pressed", "true");

  // Seleciona outro produto (qualquer linha visível com nome diferente do já selecionado) — a
  // seleção de tamanho anterior não deve "vazar" pro produto novo.
  const produtoButtons = page.locator("button.rounded-md.border.text-left.text-xs.transition-colors");
  const total = await produtoButtons.count();
  let trocou = false;
  for (let i = 0; i < Math.min(total, 25); i++) {
    const nome = (await produtoButtons.nth(i).locator("span").first().textContent())?.trim() ?? "";
    if (nome && nome !== nomeProduto1.trim()) {
      await produtoButtons.nth(i).click();
      trocou = true;
      break;
    }
  }
  test.skip(!trocou, "Só existe 1 produto visível no dado de dev atual — nada pra trocar.");

  // `expect(...).toHaveCount(0)` já tem retry/wait embutido do Playwright — evita contar os
  // chips "cedo demais" (antes do React commitar o re-render do produto novo).
  await expect(page.locator('[role="group"][aria-label="Selecionar tamanho"] button[aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByText(/— só esta combinação produto\+tamanho$/)).toHaveCount(0);
});

test("seletor de tamanho funciona em viewport mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.goto("/dashboard/mapa-compras");

  await selecionarProdutoComGrade(page);
  const chips = page.getByRole("group", { name: "Selecionar tamanho" }).locator("button");
  await expect(chips.first()).toBeVisible();
  await chips.first().click();
  await expect(chips.first()).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(/— só esta combinação produto\+tamanho$/)).toBeVisible();
});

import { redirect } from "next/navigation";
import type { Role } from "@prisma/client";

export type TabKey =
  | "visao-geral"
  | "resumo-dia"
  | "vendas"
  | "analise-vendas"
  | "brindes"
  | "estoque-atual"
  | "estoque"
  | "sellthrough"
  | "curva-vida-colecao"
  | "reposicao"
  | "pesquisa"
  | "clientes"
  | "vendedores"
  | "marketing"
  | "estoque-minimo"
  | "envelhecimento"
  | "atacado"
  | "atacado-cidades"
  | "atacado-clientes"
  | "atacado-prospeccao"
  | "cobertura"
  | "inadimplencia"
  | "top-mais-vendidos"
  | "top-menos-vendidos"
  | "curva-abc"
  | "lamina-mensal"
  | "indicadores"
  | "clientes-segmentacao"
  | "clientes-ficha"
  | "clientes-produto"
  | "clientes-produtos-entrada"
  | "marketing-templates"
  | "clientes-sugestoes-contato"
  | "contatos-vendedores"
  | "estoque-retirada"
  | "mapa-compras"
  | "distribuicao-estoque"
  | "planejamento-estoque"
  | "estoque-minimo-manual"
  | "estoque-minimo-alertas"
  | "performance"
  | "analise-performance"
  | "analytics-site"
  | "analises-promocao"
  | "custo-familia"
  | "atacado-custo-familia"
  | "black-friday"
  | "qualidade-dados"
  | "metas-comerciais";

export type TabGroup = "visao-geral" | "resumo-dia" | "vendas" | "estoque" | "atacado" | "clientes" | "marketing" | "pesquisa" | "lamina" | "performance" | "black-friday" | "qualidade-dados" | "metas-comerciais";

export type TabEntry =
  // `parent` é opcional e só existe pra marcar uma tab como FILHA de outra tab do MESMO group,
  // pro dropdown de navegação (tab-nav.tsx) renderizar indentada sob a mãe. Não afeta controle de
  // acesso (allowedTabs continua por TabKey individual) nem nenhum outro consumidor de TABS —
  // é lido só na renderização do menu.
  | { key: TabKey; label: string; href: string; group: TabGroup; parent?: TabKey; todo?: false }
  | { key?: never; label: string; href?: never; group: TabGroup; todo: true };

export const TABS: TabEntry[] = [
  // visao-geral
  { key: "visao-geral", label: "Visão Geral", href: "/dashboard", group: "visao-geral" },

  // resumo do dia (direct link, like visao-geral) — pensada pro vendedor de loja física
  { key: "resumo-dia", label: "Resumo do Dia", href: "/dashboard/resumo-dia", group: "resumo-dia" },

  // lamina mensal (direct link, like visao-geral)
  { key: "lamina-mensal", label: "Lâmina Mensal", href: "/dashboard/lamina-mensal", group: "lamina" },

  // Central Black Friday (direct link, like visao-geral) — missão 2026-11-05, visão própria
  // (não cabe em "vendas" nem em "marketing" sozinha: mistura venda por canal, mídia/CAC e
  // produtos num painel único e temporário pro período).
  { key: "black-friday", label: "Central Black Friday", href: "/dashboard/black-friday", group: "black-friday" },

  // vendas
  { key: "vendas", label: "Família/produto/tamanho", href: "/dashboard/vendas", group: "vendas" },
  { key: "vendedores", label: "Por vendedor", href: "/dashboard/vendedores", group: "vendas" },
  { key: "brindes", label: "Brinde", href: "/dashboard/brindes", group: "vendas" },
  { key: "curva-abc", label: "Curva ABC", href: "/dashboard/curva-abc", group: "vendas" },
  { key: "indicadores", label: "Indicadores no Tempo", href: "/dashboard/indicadores", group: "vendas" },
  { key: "analise-vendas", label: "Análise", href: "/dashboard/analise-vendas", group: "vendas" },
  { key: "custo-familia", label: "Custo por Família", href: "/dashboard/custo-familia", group: "vendas" },
  { key: "analises-promocao", label: "Análises de Promoção", href: "/dashboard/analises-promocao", group: "vendas" },
  { label: "Comparativo vs. meta/ano ant.", group: "vendas", todo: true },

  // estoque
  { key: "estoque-atual", label: "Por família/produto/tamanho", href: "/dashboard/estoque-atual", group: "estoque" },
  { key: "estoque", label: "Estoque × Vendas", href: "/dashboard/estoque", group: "estoque" },
  { key: "cobertura", label: "Cobertura", href: "/dashboard/cobertura", group: "estoque" },
  { key: "sellthrough", label: "Sell-through", href: "/dashboard/sellthrough", group: "estoque" },
  { key: "curva-vida-colecao", label: "Cohort", href: "/dashboard/curva-vida-colecao", group: "estoque" },
  { key: "envelhecimento", label: "Envelhecimento", href: "/dashboard/envelhecimento", group: "estoque" },
  { key: "reposicao", label: "Reposição de lojas", href: "/dashboard/reposicao", group: "estoque" },
  { key: "estoque-minimo", label: "Estoque Mínimo", href: "/dashboard/estoque-minimo", group: "estoque" },
  { key: "estoque-retirada", label: "Sugestão de Retirada", href: "/dashboard/estoque-retirada", group: "estoque" },
  // Fase 1 do Planejamento Inteligente de Estoque (2026-11-16) — colocado dentro do grupo
  // "estoque" já existente de propósito (pedido do Rodrigo: não criar 11ª aba isolada sem
  // resolver navegação primeiro). Desde 2026-11-24 é a ABA-MÃE no menu: Mapa de Compras,
  // Inteligência de Distribuição e Estoque Mínimo Manual são suas filhas (`parent:
  // "planejamento-estoque"` abaixo) — pedido explícito do Rodrigo pra não ficarem soltas no
  // mesmo nível do dropdown junto com itens não relacionados (estoque-atual, cobertura, etc).
  // Continua sendo uma página real e clicável, não um "guarda-chuva" vazio.
  { key: "planejamento-estoque", label: "Planejamento de Estoque", href: "/dashboard/planejamento-estoque", group: "estoque" },
  { key: "mapa-compras", label: "Mapa de Compras", href: "/dashboard/mapa-compras", group: "estoque", parent: "planejamento-estoque" },
  // Agente de Inteligência de Distribuição (2026-10-30) — deliberadamente separado do Mapa de
  // Compras: aqui não se calcula compra, só compara o mesmo produto entre as posições de estoque
  // comerciais. Desde 2026-11-11 isso inclui o CD/Site nas 3 direções (loja↔loja, CD/Site→loja,
  // loja→CD/Site), não só varejo-com-varejo. Ver src/lib/metrics/distribuicao-estoque.ts.
  { key: "distribuicao-estoque", label: "Inteligência de Distribuição", href: "/dashboard/distribuicao-estoque", group: "estoque", parent: "planejamento-estoque" },
  // Estoque mínimo MANUAL por SKU (pedido do Rodrigo, 2026-11-18 — generaliza §19, que começou só
  // Best Seller) — NÃO é a mesma coisa que "Estoque Mínimo" acima (StockMinimumRule, por LOJA
  // individual). Este aqui é definido manualmente pela empresa, por cod (= produto+cor+tamanho),
  // somando TODAS as posições (lojas + CD/Site), pra QUALQUER SKU — nome diferente de propósito
  // pra não repetir a confusão já documentada (§19.3 item 1: "estoque mínimo" significava 3 coisas
  // diferentes, mesmo nome).
  { key: "estoque-minimo-manual", label: "Estoque Mínimo Manual", href: "/dashboard/estoque-minimo-manual", group: "estoque", parent: "planejamento-estoque" },
  // Aba nova (pedido do Rodrigo, 2026-11-24): checagem rápida de "quem está perto/abaixo do
  // mínimo da empresa" — SEM editar nada aqui, só ler. É o mesmo cálculo de nivelAlerta já usado
  // em Estoque Mínimo Manual (getEstoqueMinimoManual), filtrado pra CRÍTICO/ATENÇÃO. Separado de
  // propósito da tela de edição: um é "ajustar o número", o outro é "o que preciso olhar hoje".
  { key: "estoque-minimo-alertas", label: "Alertas de Estoque Mínimo", href: "/dashboard/estoque-minimo-alertas", group: "estoque", parent: "planejamento-estoque" },

  // atacado
  { key: "atacado", label: "Vendas", href: "/dashboard/atacado", group: "atacado" },
  { key: "atacado-cidades", label: "Por estado/cidade", href: "/dashboard/atacado-cidades", group: "atacado" },
  { key: "atacado-clientes", label: "Por cliente", href: "/dashboard/atacado-clientes", group: "atacado" },
  { key: "atacado-prospeccao", label: "Prospecção", href: "/dashboard/atacado-prospeccao", group: "atacado" },
  { key: "inadimplencia", label: "Inadimplência", href: "/dashboard/inadimplencia", group: "atacado" },
  { key: "atacado-custo-familia", label: "Custo por Família", href: "/dashboard/atacado-custo-familia", group: "atacado" },

  // clientes
  { key: "clientes", label: "Visão Geral", href: "/dashboard/clientes", group: "clientes" },
  { key: "clientes-segmentacao", label: "Segmentação", href: "/dashboard/clientes-segmentacao", group: "clientes" },
  { key: "clientes-ficha", label: "Ficha do Cliente", href: "/dashboard/clientes-ficha", group: "clientes" },
  { key: "clientes-produto", label: "Produto → Cliente", href: "/dashboard/clientes-produto", group: "clientes" },
  { key: "clientes-produtos-entrada", label: "Produtos de Entrada", href: "/dashboard/clientes-produtos-entrada", group: "clientes" },
  { key: "clientes-sugestoes-contato", label: "Sugestões de Contato", href: "/dashboard/clientes-sugestoes-contato", group: "clientes" },
  { key: "contatos-vendedores", label: "Contatos por Vendedor", href: "/dashboard/contatos-vendedores", group: "clientes" },

  // marketing
  { key: "top-mais-vendidos", label: "Top 10 mais vendidos", href: "/dashboard/top-mais-vendidos", group: "marketing" },
  { key: "top-menos-vendidos", label: "Top 10 menos vendidos", href: "/dashboard/top-menos-vendidos", group: "marketing" },
  { key: "marketing-templates", label: "Templates de Mensagem", href: "/dashboard/marketing-templates", group: "marketing" },
  { key: "analytics-site", label: "Analytics do Site", href: "/dashboard/analytics-site", group: "marketing" },

  // pesquisa (direct link, like visao-geral)
  { key: "pesquisa", label: "Pesquisa", href: "/dashboard/pesquisa", group: "pesquisa" },

  // performance — registro (Performance) e análise (Análise de Performance) de conteúdo/influenciador
  { key: "performance", label: "Performance", href: "/dashboard/performance", group: "performance" },
  { key: "analise-performance", label: "Análise de Performance", href: "/dashboard/analise-performance", group: "performance" },

  // back in nav
  { key: "marketing", label: "Marketing", href: "/dashboard/marketing", group: "marketing" },

  // Central de qualidade de dados (missão "evolução completa do Radar", Pilar I, 2026-12) —
  // histórico/tendência de sincronização por fonte, além da última tentativa já visível no
  // dropdown do header (sync-status-indicator.tsx). Só leitura de SyncLog já existente.
  { key: "qualidade-dados", label: "Qualidade de Dados", href: "/dashboard/qualidade-dados", group: "qualidade-dados" },

  // Metas Comerciais (pedido do Rodrigo, 2026-12-11) — import de meta de faturamento por canal
  // (Excel) + dashboard de desempenho (meta x realizado, ritmo, projeção). Grupo próprio (igual
  // Black Friday) em vez de entrar dentro de "vendas": é dado financeiro/estratégico, com 2
  // sub-abas internas (Metas / Desempenho, ver tabs-nav-metas.tsx) sob uma única entrada de menu
  // e um único ponto de controle de acesso — nunca duas TabKey pra não esquecer de liberar uma
  // das duas (achado real documentado na missão: "mapa-compras" já teve esse tipo de lacuna).
  { key: "metas-comerciais", label: "Metas Comerciais", href: "/dashboard/metas-comerciais", group: "metas-comerciais" },
];

export const GROUPS: { key: TabGroup; label: string; single?: boolean }[] = [
  { key: "visao-geral", label: "Visão Geral", single: true },
  { key: "resumo-dia", label: "Resumo do Dia", single: true },
  { key: "lamina", label: "Lâmina Mensal", single: true },
  { key: "black-friday", label: "Central Black Friday", single: true },
  { key: "vendas", label: "Vendas" },
  { key: "estoque", label: "Estoque" },
  { key: "atacado", label: "Atacado" },
  { key: "clientes", label: "Clientes" },
  { key: "marketing", label: "Marketing" },
  { key: "pesquisa", label: "Pesquisa", single: true },
  { key: "performance", label: "Performance" },
  { key: "qualidade-dados", label: "Qualidade de Dados", single: true },
  { key: "metas-comerciais", label: "Metas Comerciais", single: true },
];

const BLOCKED_BY_DEFAULT_FOR_VENDEDOR: TabKey[] = [
  "clientes", "clientes-segmentacao", "clientes-ficha", "clientes-produto", "clientes-produtos-entrada", "vendedores", "estoque-minimo", "estoque-minimo-manual", "estoque-minimo-alertas", "contatos-vendedores", "marketing-templates",
  "performance", "analise-performance",
  // Central Black Friday mistura CAC/investimento em mídia e dado por canal — mesma régua de
  // "informação financeira/estratégica" que já esconde Performance/Análise de Performance do
  // VENDEDOR por padrão. Admin libera manualmente em /dashboard/admin se quiser.
  "black-friday",
  // Analytics do Site mistura tráfego (GA4, sem problema) com investimento em mídia do Meta Ads
  // (gasto, CPC, CPM, custo/compra, ROAS) — mesmo vazamento financeiro já bloqueado em
  // black-friday/performance/analise-performance. Achado em auditoria 2026-11-25: a página nunca
  // chamava canSeeFinancials, então mesmo sem essa aba VENDEDOR já não via os números (não tinha
  // acesso à página); agora que a página gira em showFinancials, bloquear por padrão aqui também
  // (admin libera manualmente se quiser, mesmo padrão das outras).
  "analytics-site",
  // Diagnóstico operacional de sync (histórico de falha por fonte) — mesmo padrão de Performance,
  // não é dado relevante pro vendedor de loja física.
  "qualidade-dados",
  // Achado na auditoria "evolução completa" (2026-12-07): Mapa de Compras não tinha NENHUMA
  // restrição de loja/marca/tabela — inconsistente com as telas-irmãs do mesmo menu
  // (distribuicao-estoque/planejamento-estoque, que restringem por getStoreRestriction). Diferença
  // real: as funções de métrica por trás do Mapa de Compras (getMapaDeComprasDetalhado,
  // getVisaoConsolidadaCompras, compras-inteligencia.ts) são deliberadamente EMPRESA TODA — nem
  // têm campo storeIds/marcas/tabelasPreco (decisão de produto, "quanto comprar" é sempre
  // consolidado) — não dá pra "restringir por loja" sem reescrever o motor de recomendação de
  // compra. Rodrigo confirmou (2026-12-07): bloquear por padrão, mesmo padrão de Performance/
  // Black Friday/Analytics do Site/Qualidade de Dados — admin libera manualmente se quiser.
  "mapa-compras",
  // Metas Comerciais (pedido confirmado do Rodrigo, 2026-12-11): mesma régua de dado financeiro/
  // estratégico já aplicada a Black Friday/Performance/Analytics do Site/Mapa de Compras — admin
  // libera manualmente por vendedor se quiser.
  "metas-comerciais",
];

export function defaultAllowedTabs(role: Role): TabKey[] {
  const keys = TABS.filter((t): t is Extract<TabEntry, { key: TabKey }> => t.key !== undefined).map((t) => t.key);
  if (role === "VENDEDOR") {
    return keys.filter((k) => !BLOCKED_BY_DEFAULT_FOR_VENDEDOR.includes(k));
  }
  return keys;
}

export function hasTabAccess(user: { allowedTabs: string[] }, tab: TabKey, role: Role): boolean {
  const allowed = user.allowedTabs.length > 0 ? user.allowedTabs : defaultAllowedTabs(role);
  return allowed.includes(tab);
}

// Chama no topo de cada página de aba — redireciona para a primeira aba permitida se não tiver acesso.
export function requireTabAccess(user: { allowedTabs: string[] }, role: Role, tab: TabKey) {
  if (!hasTabAccess(user, tab, role)) {
    const allowed = user.allowedTabs.length > 0 ? user.allowedTabs : defaultAllowedTabs(role);
    const first = TABS.filter((t): t is Extract<TabEntry, { key: TabKey }> => t.key !== undefined).find((t) =>
      allowed.includes(t.key)
    );
    redirect(first?.href ?? "/dashboard");
  }
}

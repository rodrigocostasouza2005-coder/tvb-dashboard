// Reconciliacao pontual do historico de migrations do Prisma em producao (2026-11-30).
//
// Achado (diagnostico anterior, mesmo workflow): _prisma_migrations tinha uma migration travada
// em estado de FALHA (20261125170000_revert_classificacao_produto_para_cod - tentou reverter
// ClassificacaoProduto de volta pra `cod`, falhou com "column cod contains null values", Postgres
// reverteu a transacao inteira automaticamente - a mudanca NUNCA ficou em vigor de verdade) e 2
// outras migrations (raise_grao, add_crescimento_premissas) cujo efeito real JA EXISTE no banco
// (confirmado por leitura de schema: colunas cor/produtoCor presentes, cod ausente; as 4 tabelas
// de Crescimento + MapaComprasConfig.cenarioAtivo presentes) mas nunca foram REGISTRADAS em
// _prisma_migrations - foram aplicadas por fora do fluxo oficial (script de backfill / prisma db
// push), nao por `prisma migrate deploy`.
//
// Isso bloqueia QUALQUER uso futuro de `prisma migrate deploy` (ele recusa seguir em frente
// enquanto houver uma migration "failed" pendente). A correcao é só de BOOKKEEPING — marcar as 3
// como resolvidas na tabela de controle, usando `prisma migrate resolve --applied`, SEM rodar o
// SQL de nenhuma delas (o schema real já está no estado final desejado; rodar o SQL da migration
// de revert de novo seria destrutivo — por isso NUNCA usar --rolled-back aqui, que faria o Prisma
// tentar reaplicar o DROP na próxima vez).
import { execSync } from "child_process";

const MIGRATIONS_PARA_RESOLVER = [
  "20261123160000_raise_grao_classificacao_produto_cor",
  "20261125170000_revert_classificacao_produto_para_cod",
  "20261127170000_add_crescimento_premissas",
];

for (const nome of MIGRATIONS_PARA_RESOLVER) {
  console.log(`\n=== Resolvendo (--applied, sem rodar SQL): ${nome} ===`);
  try {
    const saida = execSync(`npx prisma migrate resolve --applied ${nome}`, { encoding: "utf-8", stdio: "pipe" });
    console.log(saida);
  } catch (e: unknown) {
    const err = e as { stdout?: string; stderr?: string; message?: string };
    console.log("STDOUT:", err.stdout);
    console.log("STDERR:", err.stderr);
    throw e;
  }
}

console.log("\n=== Verificacao final: prisma migrate status ===");
try {
  const status = execSync("npx prisma migrate status", { encoding: "utf-8", stdio: "pipe" });
  console.log(status);
} catch (e: unknown) {
  const err = e as { stdout?: string; stderr?: string };
  console.log("STDOUT:", err.stdout);
  console.log("STDERR:", err.stderr);
}

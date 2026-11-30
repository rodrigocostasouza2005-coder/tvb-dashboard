// Orquestra o build do Vercel (2026-11-30, correcao estrutural pos-incidente PR #117).
//
// Causa raiz do incidente: o build era so `next build` - nenhum lugar rodava
// `prisma migrate deploy`. O merge do PR #117 (mudanca de schema) foi deployado com sucesso de
// BUILD, mas o banco de producao ficou desatualizado em relacao ao schema esperado pelo codigo
// ate alguem notar e aplicar a migration manualmente. Existia tambem um workflow paralelo
// (.github/workflows/reconcile-production-prisma.yml) que tentava rodar `migrate deploy`
// via GitHub Actions a cada push - mas ele era DESACOPLADO do deploy real do Vercel (uma falha
// ali nunca impedia o Vercel de publicar o codigo novo mesmo assim) e vinha falhando
// silenciosamente desde 2026-11-25 (migration travada em estado de erro, nunca resolvida).
//
// Correcao: `prisma migrate deploy` passa a rodar AQUI, dentro do proprio processo de build do
// Vercel, e so quando VERCEL_ENV === "production" - nunca em Preview nem em build local (onde
// VERCEL_ENV e undefined). Se a migration falhar, este script sai com codigo != 0 ANTES de rodar
// `next build`, o que faz o Vercel marcar o build (e portanto o deploy) como FALHO - a versao
// nova do app nunca fica no ar com um schema que nao bate com o banco.
//
// Concorrencia: o Prisma Migrate usa um advisory lock no Postgres (`pg_advisory_lock`) durante
// `migrate deploy` - 2 deploys de producao disparados perto um do outro serializam a aplicacao de
// migrations no nivel do banco (um espera o outro), em vez de correr em paralelo e corromper o
// estado. MAS: advisory lock e amarrado a SESSAO da conexao - o Neon pooler (`DATABASE_URL` aponta
// pro endpoint "-pooler", pensado pra reusar conexoes entre requests) nao preserva sessao do jeito
// que isso precisa, e a tentativa real de deploy em 2026-11-30 confirmou isso na pratica (erro
// P1002, "Timed out trying to acquire a postgres advisory lock", 10s). Correcao: migrations
// precisam de conexao DIRETA (sem pooler) - calculada aqui a partir da propria DATABASE_URL
// (mesmo endpoint Neon, só sem o sufixo "-pooler" no host; ver prisma/schema.prisma `directUrl`),
// nunca uma env var nova pra configurar manualmente em lugar nenhum.
import { spawnSync } from "node:child_process";

function derivarUrlDireta(databaseUrl) {
  if (!databaseUrl) return undefined;
  // Convenção do Neon: endpoint pooled é "<id>-pooler.<região>...", direto é "<id>.<região>..." -
  // troca só o host, preserva usuário/senha/porta/query string intactos.
  return databaseUrl.replace(/^(postgres(?:ql)?:\/\/[^@]+@)([^.]+)-pooler(\..+)$/, "$1$2$3");
}

if (!process.env.DIRECT_DATABASE_URL) {
  const direta = derivarUrlDireta(process.env.DATABASE_URL);
  if (direta && direta !== process.env.DATABASE_URL) {
    process.env.DIRECT_DATABASE_URL = direta;
    console.log("[build] DIRECT_DATABASE_URL calculada a partir de DATABASE_URL (removendo \"-pooler\" do host).");
  } else if (process.env.DATABASE_URL) {
    // Host já não tem "-pooler" (ex: banco local/dev sem pooler) - usa a mesma URL pras duas.
    process.env.DIRECT_DATABASE_URL = process.env.DATABASE_URL;
  }
}

function run(cmd, args) {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) {
    console.error(`\n[build] "${cmd} ${args.join(" ")}" falhou (exit ${r.status}) - build interrompido.`);
    process.exit(r.status ?? 1);
  }
}

const vercelEnv = process.env.VERCEL_ENV;

if (vercelEnv === "production") {
  console.log("[build] VERCEL_ENV=production - rodando `prisma migrate deploy` antes do build.");
  run("npx", ["prisma", "migrate", "deploy"]);
} else {
  console.log(`[build] VERCEL_ENV=${vercelEnv ?? "(local/dev)"} - pulando \`prisma migrate deploy\` (só roda em Production).`);
}

run("npx", ["next", "build"]);

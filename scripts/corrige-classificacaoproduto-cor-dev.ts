// Correção pontual, SÓ-DEV, de um drift real entre dev e produção em ClassificacaoProduto
// (investigação 2026-12-03, ver commit desta mudança para o diagnóstico completo).
//
// Causa raiz: a migration 20261125170000_revert_classificacao_produto_para_cod aplicou com
// sucesso em dev (tabela vazia) revertendo o grão de produto+cor pra `cod`, mas FALHOU em
// segurança em produção (tabela já tinha dado real, Postgres abortou a transação automaticamente
// por violar NOT NULL) — produção nunca saiu do formato novo (cor/produtoCor), que é o que
// schema.prisma e o Prisma Client gerado hoje esperam. Dev é o único ambiente desalinhado.
//
// Esta NÃO é uma migration nova de propósito: dev já tem 20261123160000_raise_grao_... registrada
// como aplicada em _prisma_migrations (rodou de verdade em 2026-11-23, antes do revert desfazer).
// Criar uma migration nova de schema duplicaria essa entrada e tentaria rodar de novo em produção
// (que já está no estado final desejado) — exatamente o que se quer evitar. Esta é só a correção
// física da tabela de dev pra bater com o que o histórico de migrations já diz que está aplicado.
//
// Seguro de rodar: assert explícito de host de dev (nunca produção) + assert de tabela vazia
// (aborta se houver qualquer linha real) antes de tocar em DDL.
import { prisma } from "@/lib/prisma";

const HOST_DEV = "ep-super-paper-axg87hqn";
const HOST_PRODUCAO = "ep-green-dew-axlg84qg";

async function main() {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (databaseUrl.includes(HOST_PRODUCAO)) {
    throw new Error("DATABASE_URL aponta para produção — este script é só-dev, abortando.");
  }
  if (!databaseUrl.includes(HOST_DEV)) {
    throw new Error(`DATABASE_URL não aponta para o host de dev esperado (${HOST_DEV}) — abortando por segurança.`);
  }

  const [{ count }] = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
    `SELECT COUNT(*) as count FROM "ClassificacaoProduto"`
  );
  if (Number(count) !== 0) {
    throw new Error(`ClassificacaoProduto tem ${count} linha(s) em dev — esperado 0. Abortando (não é seguro rodar DDL destrutivo com dado real).`);
  }

  const colunas = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'ClassificacaoProduto'`
  );
  const nomes = new Set(colunas.map((c) => c.column_name));
  if (nomes.has("cor") && nomes.has("produtoCor") && !nomes.has("cod")) {
    console.log("ClassificacaoProduto já está no formato correto (cor/produtoCor, sem cod) — nada a fazer.");
    return;
  }
  if (!nomes.has("cod")) {
    throw new Error(`Estado inesperado: tabela não tem "cod" nem o formato esperado (cor/produtoCor). Colunas atuais: ${[...nomes].join(", ")}. Abortando.`);
  }

  console.log("Aplicando o mesmo DDL da migration 20261123160000_raise_grao_classificacao_produto_cor...");
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`DROP INDEX "ClassificacaoProduto_cod_key"`),
    prisma.$executeRawUnsafe(`ALTER TABLE "ClassificacaoProduto" DROP COLUMN "cod", ADD COLUMN "cor" TEXT NOT NULL, ADD COLUMN "produtoCor" TEXT NOT NULL`),
    prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX "ClassificacaoProduto_produtoCor_key" ON "ClassificacaoProduto"("produtoCor")`),
    prisma.$executeRawUnsafe(`CREATE INDEX "ClassificacaoProduto_produto_idx" ON "ClassificacaoProduto"("produto")`),
  ]);

  const colunasFinal = await prisma.$queryRawUnsafe<{ column_name: string }[]>(
    `SELECT column_name FROM information_schema.columns WHERE table_name = 'ClassificacaoProduto' ORDER BY column_name`
  );
  console.log("Colunas finais:", colunasFinal.map((c) => c.column_name).join(", "));
  console.log("OK — dev agora bate com schema.prisma (e com produção).");
}

main()
  .catch((e) => {
    console.error("ERRO:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

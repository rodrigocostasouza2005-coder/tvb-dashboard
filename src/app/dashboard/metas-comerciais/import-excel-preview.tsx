"use client";

import { useActionState, useState, useTransition } from "react";
import { previsualizarImportMetasAction, importarMetasComerciaisAction, type PreviewMetasState, type ImportMetasState } from "./actions";

const previewInicial: PreviewMetasState = { status: "idle" };
const importInicial: ImportMetasState = { status: "idle" };

const MES_NOMES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

// Fluxo em 2 passos (pedido do Rodrigo, 2026-12-11): analisar o arquivo mostra uma prévia real
// (linhas válidas destacadas, erro por linha com o motivo exato) ANTES de confirmar — nunca um
// upload direto que já grava. Confirmação fica DESABILITADA enquanto houver qualquer linha
// inválida (decisão confirmada: bloqueia tudo, nunca importa parcial) — corrigir e reenviar o
// arquivo é o único caminho.
//
// O parsing do .xlsx roda só no servidor (ExcelJS, nunca no browser) — ver actions.ts pro porquê
// (não existe build de "xlsx"/SheetJS seguro pra isso). Por isso são 2 Server Actions distintas: o
// mesmo arquivo é reenviado ao servidor 2 vezes (preview, depois confirmação) — nunca confia no
// resultado do passo 1 como prova de nada no passo 2.
//
// Achado real na validação (2026-12-11): 2 botões de submit com `formAction` apontando pra 2
// dispatchers DIFERENTES de useActionState, dentro do MESMO <form>, não funciona — só o 1º botão
// chegava a disparar uma requisição de verdade (confirmado via log do servidor: 0 chamadas a
// importarMetasComerciaisAction mesmo com o botão habilitado e clicado). Corrigido: o botão de
// "Confirmar" é type="button" com onClick que chama o dispatch de useActionState DIRETO (uso
// documentado — useActionState devolve uma função comum, chamável fora de um <form>), reconstruindo
// o FormData a partir do File já guardado em state. Só o 1º passo ("Analisar arquivo") continua
// sendo um <form action={previewAction}> de verdade.
export function ImportExcelPreview() {
  const [preview, previewAction, previewPending] = useActionState<PreviewMetasState, FormData>(
    (_s, fd) => previsualizarImportMetasAction(_s, fd),
    previewInicial
  );
  const [resultado, importAction] = useActionState<ImportMetasState, FormData>(
    (_s, fd) => importarMetasComerciaisAction(_s, fd),
    importInicial
  );
  const [arquivoSelecionado, setArquivoSelecionado] = useState<File | null>(null);
  const [importPending, startImportTransition] = useTransition();

  const temErro = (preview.erros?.length ?? 0) > 0;
  const prontoPraConfirmar = preview.status === "pronto" && !temErro && resultado.status !== "sucesso";

  function handleConfirmar() {
    if (!arquivoSelecionado) return;
    const fd = new FormData();
    fd.set("arquivo", arquivoSelecionado);
    startImportTransition(() => {
      importAction(fd);
    });
  }

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-[var(--border)] bg-[var(--surface-1)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-[var(--text-secondary)]">Importar Metas (Excel)</h2>
        <a
          href="/dashboard/metas-comerciais/modelo"
          className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--page-plane)]"
        >
          Baixar modelo (.xlsx)
        </a>
      </div>

      <form action={previewAction} className="flex flex-wrap items-center gap-3">
        <input
          required
          type="file"
          name="arquivo"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => setArquivoSelecionado(e.target.files?.[0] ?? null)}
          className="max-w-full text-xs text-[var(--text-secondary)]"
        />
        <button
          type="submit"
          disabled={!arquivoSelecionado || previewPending}
          className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--page-plane)] disabled:opacity-50"
        >
          {previewPending ? "Analisando..." : "Analisar arquivo"}
        </button>
      </form>

      {preview.status === "erro" && (
        <p role="alert" className="text-xs" style={{ color: "var(--status-critical)" }}>
          {preview.mensagemErro}
        </p>
      )}

      {preview.status === "pronto" && (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-[var(--text-secondary)]">
            {preview.nomeArquivo} · {preview.totalLinhas} linha(s) · {preview.validas?.length ?? 0} válida(s)
            {temErro && <span style={{ color: "var(--status-critical)" }}> · {preview.erros?.length} com erro</span>}
          </p>

          {temErro && (
            <div className="rounded-md border border-[color-mix(in_srgb,var(--status-critical)_30%,var(--border))] bg-[color-mix(in_srgb,var(--status-critical)_6%,transparent)] p-3">
              <p className="mb-1.5 text-xs font-semibold" style={{ color: "var(--status-critical)" }}>
                Corrija o arquivo e reenvie — a confirmação fica bloqueada enquanto houver qualquer linha inválida.
              </p>
              <ul className="list-disc space-y-0.5 pl-4 text-xs text-[var(--text-secondary)]">
                {preview.erros?.map((e, i) => <li key={i}>{e.mensagem}</li>)}
              </ul>
            </div>
          )}

          <div className="overflow-x-auto rounded-md border border-[var(--border)]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--gridline)] bg-[var(--page-plane)]">
                  <th className="px-3 py-1.5 font-medium">Linha</th>
                  <th className="px-3 py-1.5 font-medium">Ano</th>
                  <th className="px-3 py-1.5 font-medium">Mês</th>
                  <th className="px-3 py-1.5 font-medium">Canal</th>
                  <th className="px-3 py-1.5 text-right font-medium">Meta (R$)</th>
                </tr>
              </thead>
              <tbody>
                {preview.validas?.map((v) => (
                  <tr key={v.linha} className="border-b border-[var(--gridline)] last:border-0">
                    <td className="px-3 py-1.5 text-[var(--text-muted)]">{v.linha}</td>
                    <td className="px-3 py-1.5">{v.ano}</td>
                    <td className="px-3 py-1.5">{MES_NOMES[v.mes - 1]}</td>
                    <td className="px-3 py-1.5">{v.canalCode}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{v.valorMeta.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <button
            type="button"
            onClick={handleConfirmar}
            disabled={!prontoPraConfirmar || importPending}
            className="w-fit rounded-md bg-[var(--series-1)] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {importPending ? "Importando..." : `Confirmar importação (${preview.validas?.length ?? 0} meta(s))`}
          </button>
        </div>
      )}

      {resultado.status === "sucesso" && (
        <p className="text-xs font-medium" style={{ color: "var(--status-good)" }}>
          {resultado.importadas} meta(s) importada(s) com sucesso.
        </p>
      )}
      {resultado.status === "erro" && (
        <p role="alert" className="text-xs" style={{ color: "var(--status-critical)" }}>
          {resultado.mensagem}
        </p>
      )}
    </div>
  );
}

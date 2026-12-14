import { getSessionUser } from "@/lib/auth";
import { requireTabAccess } from "@/lib/tabs";
import { getMetasComerciais, getCanaisComerciais, getDesempenhoComercialMes, getEvolucaoDiariaMes } from "@/lib/metrics";
import { todayBrasiliaStr } from "@/lib/filters";
import type { RawSearchParams } from "@/lib/filters";
import { GetForm } from "../get-form";
import { TabsNavMetas } from "./tabs-nav-metas";
import { TabelaMetas, type LinhaTabelaMetas } from "./tabela-metas";
import { ImportExcelPreview } from "./import-excel-preview";
import { HistoricoMetaModal } from "./historico-meta-modal";
import { DesempenhoView } from "./desempenho-view";

const BASE_PATH = "/dashboard/metas-comerciais";
const MES_NOMES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

export default async function MetasComerciaisPage({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const user = await getSessionUser();
  if (!user) return null;
  requireTabAccess(user, user.role, "metas-comerciais");
  const canEdit = user.role === "ADMIN" || user.role === "GESTAO";

  const rawParams = await searchParams;
  const aba = rawParams.aba === "desempenho" ? "desempenho" : "metas";
  // Padrão: mês/ano ATUAL em horário de Brasília (mesma convenção de todayBrasiliaStr já usada no
  // resto do app, ver filters.ts) — nunca UTC, que pode estar num dia/mês diferente perto da
  // virada. Usuário pode trocar via o seletor abaixo (?ano=&mes=).
  const [anoHojeStr, mesHojeStr] = todayBrasiliaStr(new Date()).split("-");
  const ano = Number(rawParams.ano) || Number(anoHojeStr);
  const mes = Number(rawParams.mes) || Number(mesHojeStr);
  const historicoStoreId = typeof rawParams.historico === "string" ? rawParams.historico : null;

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">Metas Comerciais</h1>
        <p className="text-sm text-[var(--text-secondary)]">Meta de faturamento por canal, import por Excel, histórico de alterações e desempenho.</p>
      </div>

      <TabsNavMetas basePath={BASE_PATH} abaAtiva={aba} />

      <GetForm action={BASE_PATH} className="flex items-center gap-2">
        <input type="hidden" name="aba" value={aba} />
        <select name="mes" defaultValue={mes} className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-xs">
          {MES_NOMES.map((label, i) => (
            <option key={i} value={i + 1}>
              {label}
            </option>
          ))}
        </select>
        <input type="number" name="ano" defaultValue={ano} min={2000} max={2100} className="w-20 rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-xs" />
        <button type="submit" className="rounded-md border border-[var(--border)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--page-plane)]">
          Ver
        </button>
      </GetForm>

      {aba === "desempenho" ? (
        <DesempenhoAba ano={ano} mes={mes} />
      ) : (
        <MetasAba ano={ano} mes={mes} canEdit={canEdit} historicoStoreId={historicoStoreId} />
      )}
    </div>
  );
}

async function DesempenhoAba({ ano, mes }: { ano: number; mes: number }) {
  const [desempenho, evolucaoDiaria] = await Promise.all([getDesempenhoComercialMes(ano, mes), getEvolucaoDiariaMes(ano, mes)]);
  return <DesempenhoView desempenho={desempenho} evolucaoDiaria={evolucaoDiaria} />;
}

async function MetasAba({ ano, mes, canEdit, historicoStoreId }: { ano: number; mes: number; canEdit: boolean; historicoStoreId: string | null }) {
  const [canais, metas] = await Promise.all([getCanaisComerciais(), getMetasComerciais(ano, mes)]);
  // Mescla os 5 canais reais com as metas já cadastradas — canal SEM meta neste mês aparece com
  // valorMeta=null (nunca 0 fake), nunca fica faltando da lista (getMetasComerciais só devolve o
  // que já existe no banco).
  const metaPorStoreId = new Map(metas.map((m) => [m.storeId, m]));
  const linhas: LinhaTabelaMetas[] = canais.map((c) => ({
    storeId: c.id,
    code: c.code,
    nome: metaPorStoreId.get(c.id)?.nome ?? c.name,
    valorMeta: metaPorStoreId.get(c.id)?.valorMeta ?? null,
  }));

  function historicoHrefFor(storeId: string) {
    const params = new URLSearchParams({ ano: String(ano), mes: String(mes), historico: storeId });
    return `${BASE_PATH}?${params.toString()}`;
  }
  const fecharHistoricoHref = `${BASE_PATH}?${new URLSearchParams({ ano: String(ano), mes: String(mes) }).toString()}`;
  const canalSelecionado = historicoStoreId ? linhas.find((l) => l.storeId === historicoStoreId) : null;

  return (
    <>
      <TabelaMetas linhas={linhas} ano={ano} mes={mes} canEdit={canEdit} historicoHrefFor={historicoHrefFor} />

      {canEdit && <ImportExcelPreview />}

      {canalSelecionado && (
        <HistoricoMetaModal storeId={canalSelecionado.storeId} nomeCanal={canalSelecionado.nome} ano={ano} mes={mes} fecharHref={fecharHistoricoHref} />
      )}
    </>
  );
}

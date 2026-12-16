import Link from "next/link";
import { getI18n } from "@/lib/i18n/server";
import { fill, fmtNumber } from "@/lib/dashboard/format";
import { Card, DashboardSection, EmptyState } from "@/components/dashboard/ui";
import { ErrorState } from "@/components/dashboard/states";
import { AddPage } from "@/components/ai-center/add-page";
import { AgentSwitch, PageSwitch } from "@/components/ai-center/controls";
import { PageInstructions } from "@/components/ai-center/page-instructions";
import { AgentStateTag, AiPageHead, Icon, When, listSep } from "@/components/ai-center/ui";
import { aiText } from "@/lib/ai-center-i18n";
import type { Locale } from "@/lib/i18n/config";
import { lastAgentReplyAt, pageIssues, pageReplying, parseSettings, threadsPerPage, type AgentState, type PageRow } from "@/lib/ai-center";
import {
  SUMMARY_LIMIT, canManageAgent, canSwitchAgent, getActiveEmployees, getActiveProjects, getAgent, getEmployeeNames, getPageIntegrations, getPages, getProjectNames,
  getRecentThreads, getSettings,
} from "@/lib/ai-center-server";

// حالة الوكيل والصفحات المعرّفة — كما هي في القاعدة الآن. يُغيَّر منها هنا،
// لمن تسمح له القاعدة: التشغيل ووضع الردّ، وتعليمات كل صفحة، وإضافتها وتفعيلها.
export default async function AiAgentsPage() {
  const { locale } = getI18n();
  const x = aiText(locale);
  const a = x.agent;
  const now = new Date();
  const [settings, pages, threads, agent, canSwitch, canMode] = await Promise.all([
    getSettings(), getPages(), getRecentThreads(), getAgent(), canSwitchAgent(), canManageAgent(),
  ]);
  const config = parseSettings(settings.data);
  const registered = new Set(pages.data.map((p) => p.page_id));
  const [projects, employees, integrations, activeProjects, people] = await Promise.all([
    getProjectNames(pages.data.flatMap((p) => [...(p.project_ids ?? []), p.default_project_id])),
    getEmployeeNames([config.handoffEmployeeId, ...pages.data.map((p) => p.assign_to)]),
    canSwitch ? getPageIntegrations() : [], canSwitch ? getActiveProjects() : [], canSwitch ? getActiveEmployees() : [],
  ]);
  const lastReply = lastAgentReplyAt(threads.data);
  const perPage = threadsPerPage(threads.data);
  const free = integrations.filter((i) => !registered.has(i.pageId));
  const [heading, hint] = {
    on: config.review ? [a.stateReview, a.stateReviewHint] : [a.stateOn, a.stateOnHint], off: [a.stateOff, a.stateOffHint], unknown: [a.stateUnknown, a.stateUnknownHint],
  }[config.state];

  return (
    <>
      <AiPageHead title={a.title} sub={a.sub} locale={locale} />

      <DashboardSection id="agent" title={a.name}>
        {settings.error ? <ErrorState detail={settings.error} /> : (
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-lg font-bold text-ink">{heading}</p>
                <p className="mt-0.5 text-[13px] text-ink-secondary">{hint}</p>
              </div>
              <AgentStateTag state={config.state} labels={a} />
            </div>
            {config.state !== "unknown" && (
              <dl className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-5">
                <Fact label={a.mode}>{(agent && a.modes[agent.mode]) ?? a.unknown}</Fact>
                <Fact label={a.model}>{config.model ? <bdi dir="ltr">{config.model}</bdi> : a.notSet}</Fact>
                <Fact label={a.history}>{config.maxHistory === null ? a.notSet : fmtNumber(config.maxHistory, locale)}</Fact>
                <Fact label={a.handoffEmployee}>{config.handoffEmployeeId ? <bdi>{employees.get(config.handoffEmployeeId) ?? a.nameHidden}</bdi> : a.notSet}</Fact>
                <Fact label={a.lastReply}>{threads.error ? "—" : lastReply ? <When iso={lastReply} locale={locale} now={now} /> : a.noReplyYet}</Fact>
              </dl>
            )}
            {config.state !== "unknown" && (
              <div className="mt-5 border-t border-line pt-4">
                {canSwitch && agent ? <AgentSwitch agentId={agent.id} running={config.state === "on"} mode={agent.mode} canMode={canMode} locale={locale} />
                  : <p className="text-[13px] text-ink-secondary">{canSwitch ? x.act.agentUnavailable : x.act.agentForbidden}</p>}
              </div>
            )}
            <div className="mt-5 border-t border-line pt-4">
              <p className="text-[13px] text-ink-secondary">{a.knowledgeHint}</p>
              <Link href="/dashboard/knowledge" prefetch={false} className="dash-focus mt-1 inline-flex items-center gap-1.5 rounded text-[13px] font-semibold text-brand-700 hover:underline">
                <Icon name="menu_book" className="text-[17px]" />{a.knowledgeLink}
              </Link>
            </div>
          </Card>
        )}
      </DashboardSection>

      <DashboardSection id="pages" title={a.pagesTitle} hint={a.pagesHint}>
        {pages.error ? <ErrorState detail={pages.error} /> : pages.data.length === 0 ? (
          <Card><EmptyState icon="web" title={a.pagesEmpty} hint={a.pagesEmptyHint} /></Card>
        ) : (
          <div className="grid gap-4 xl:grid-cols-2">
            {pages.data.map((p) => (
              <PageCard key={p.page_id} p={p} review={config.review} canSwitch={canSwitch} state={settings.error ? "unknown" : config.state} projects={projects} employees={employees}
                conversations={threads.error ? null : perPage.get(p.page_id)?.total ?? 0} locale={locale} />
            ))}
          </div>
        )}
        {canSwitch && !pages.error && (
          <div className="mt-4">
            {free.length > 0 ? <AddPage integrations={free} projects={activeProjects} people={people} locale={locale} /> : (
              <p className="text-[13px] text-ink-secondary">
                {x.addPage.noIntegration}{" "}
                <Link href="/dashboard/marketing/integrations" prefetch={false} className="dash-focus rounded font-semibold text-brand-700 hover:underline">{x.addPage.openIntegrations}</Link>
              </p>
            )}
          </div>
        )}
        {!threads.error && threads.total > threads.data.length && (
          <p className="mt-2 text-xs text-ink-muted">{fill(a.conversationsPartial, { n: fmtNumber(SUMMARY_LIMIT, locale) })}</p>
        )}
      </DashboardSection>
    </>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-semibold text-ink">{children}</dd>
    </div>
  );
}

function PageCard({ p, state, review, canSwitch, projects, employees, conversations, locale }: {
  p: PageRow; state: AgentState; review: boolean; canSwitch: boolean; projects: Map<string, string>; employees: Map<string, string>; conversations: number | null; locale: Locale;
}) {
  const x = aiText(locale);
  const a = x.agent;
  const sep = listSep(locale);
  // قائمة فارغة = كل المشاريع، كما تقرؤها الدالّة (project_ids?.length)
  const ids = p.project_ids ?? [];
  const names = ids.flatMap((id) => projects.get(id) ?? []);
  const hidden = ids.length - names.length;
  const projectText = ids.length === 0 ? a.allProjects : [...names, ...(hidden > 0 ? [fill(a.hiddenProjects, { n: hidden })] : [])].join(sep);
  const replying = pageReplying(p, state);
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 truncate text-base font-bold text-ink"><bdi>{p.brand_name}</bdi></h3>
        <AgentStateTag state={replying} labels={{ on: review ? a.pageReview : a.pageOn, off: p.is_active ? a.pageOff : a.pageDisabled, unknown: a.unknown }} />
      </div>
      {pageIssues(p).map((k) => (
        <p key={k} className={`mt-2 flex items-center gap-1.5 text-[13px] ${k === "no_integration" ? "font-semibold text-danger-700" : "text-ink-secondary"}`}>
          <Icon name={k === "no_integration" ? "error" : "info"} className="text-[16px]" />{a.issues[k]}
        </p>
      ))}
      <dl className="mt-4 grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
        <Fact label={a.channels}>{[x.platform.messenger, ...(p.ig_account_id ? [x.platform.instagram] : [])].join(sep)}</Fact>
        <Fact label={a.conversations}>{conversations === null ? "—" : fmtNumber(conversations, locale)}</Fact>
        <Fact label={a.projects}>{projectText}</Fact>
        <Fact label={a.defaultProject}>{p.default_project_id ? projects.get(p.default_project_id) ?? fill(a.hiddenProjects, { n: 1 }) : a.notSet}
          {/* مشروع واحد للصفحة = مشروع الليد تلقائياً، كما تفعل الدالّة */}
          {!p.default_project_id && ids.length !== 1 && <span className="mt-0.5 block text-xs font-normal text-ink-muted">{a.defaultProjectHint}</span>}
        </Fact>
        <Fact label={a.routing}>{p.assign_to ? <bdi>{employees.get(p.assign_to) ?? a.nameHidden}</bdi> : a.routingRules}</Fact>
      </dl>
      <PageInstructions pageId={p.page_id} saved={p.persona} replying={replying === "on"} locale={locale} />
      {canSwitch && (
        <div className="mt-4 border-t border-line pt-4">
          <PageSwitch pageId={p.page_id} active={p.is_active} agent={state !== "on" ? "off" : review ? "review" : "auto"} locale={locale} />
        </div>
      )}
    </Card>
  );
}

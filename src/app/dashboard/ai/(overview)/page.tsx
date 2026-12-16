import { getI18n } from "@/lib/i18n/server";
import { fill, fmtNumber } from "@/lib/dashboard/format";
import type { Kpi } from "@/lib/dashboard/kpi";
import { Card, DashboardSection, EmptyState, KpiGrid } from "@/components/dashboard/ui";
import { ErrorState } from "@/components/dashboard/states";
import ActivityList from "@/components/ai-center/activity-list";
import ThreadList from "@/components/ai-center/thread-list";
import { AgentStateTag, AiPageHead, When } from "@/components/ai-center/ui";
import { aiText } from "@/lib/ai-center-i18n";
import {
  REPLY_GRACE_MIN, agentStateByPage, awaitingReply, buildActivity, lastActivityAt, lastAgentReplyAt, pageReplying, parseSettings,
  summarizeThreads, threadsPerPage, type ThreadRow,
} from "@/lib/ai-center";
import { SUMMARY_LIMIT, getLastMessages, getPages, getRecentMessages, getRecentThreads, getSettings } from "@/lib/ai-center-server";

const ATTENTION_ROWS = 6;
const LATEST_ROWS = 8;
// محادثات الموظفين التي تُقرأ آخر رسالةٍ لها: ردّ الموظف لا يُعرف من أوقات المحادثة
const HUMAN_LIMIT = 80;

export default async function AiOverviewPage() {
  const { locale } = getI18n();
  const x = aiText(locale);
  const o = x.overview;
  const now = new Date();
  const [settings, pages, threads, messages] = await Promise.all([
    getSettings(), getPages(), getRecentThreads(), getRecentMessages(LATEST_ROWS),
  ]);

  const config = parseSettings(settings.data);
  const agentOf = agentStateByPage(pages.data, config.state);

  const time = (iso: string) => new Date(iso).getTime();
  const newestFirst = (a: ThreadRow, b: ThreadRow) => time(lastActivityAt(b)) - time(lastActivityAt(a));
  const human = threads.data.filter((t) => t.status === "human").sort(newestFirst);
  const unanswered = threads.data.filter((t) => t.status !== "human" && awaitingReply(t, now)).sort(newestFirst);
  const last = await getLastMessages([...human.slice(0, HUMAN_LIMIT), ...unanswered.slice(0, ATTENTION_ROWS)].map((t) => t.id));
  const withLast = (t: ThreadRow): ThreadRow => ({ ...t, last: last.data.get(t.id) ?? null });

  const s = summarizeThreads(threads.data.map(withLast), now);
  const lastReply = lastAgentReplyAt(threads.data);
  const perPage = threadsPerPage(threads.data);
  const brands = new Map(pages.data.map((p) => [p.page_id, p.brand_name]));
  const byId = new Map(threads.data.map((t) => [t.id, t]));
  const latest = buildActivity(messages.data, threads.data, LATEST_ROWS, messages.truncated);

  const attention = [...human, ...unanswered].map(withLast)
    .sort((a, b) => Number(awaitingReply(b, now)) - Number(awaitingReply(a, now)) || newestFirst(a, b))
    .slice(0, ATTENTION_ROWS);

  const kpi = (k: Pick<Kpi, "key" | "title" | "value" | "icon"> & Partial<Kpi>): Kpi => ({ unit: "count", delta: null, direction: "neutral", ...k });
  const kpis: Kpi[] = [
    kpi({ key: "total", title: o.total, value: threads.total, icon: "forum", href: "/dashboard/ai/inbox" }),
    kpi({ key: "active", title: o.active, value: s.active24h, icon: "schedule", definition: o.activeDef }),
    kpi({ key: "awaiting", title: o.awaiting, value: last.error ? null : s.awaiting, icon: "hourglass_top", definition: fill(o.awaitingDef, { n: REPLY_GRACE_MIN }), status: s.awaiting === 0 ? "neutral" : config.state === "off" ? "warning" : "danger" }),
    kpi({ key: "human", title: o.human, value: s.human, icon: "support_agent", href: "/dashboard/ai/inbox?status=human", status: s.human > 0 ? "warning" : "neutral" }),
    kpi({ key: "lead", title: o.withLead, value: s.withLead, icon: "how_to_reg", definition: o.withLeadDef }),
    kpi({ key: "pages", title: o.registered, value: pages.error ? null : pages.data.length, icon: "web", definition: o.registeredDef, href: "/dashboard/ai/agents" }),
  ];

  return (
    <>
      <AiPageHead title={o.title} sub={o.sub} locale={locale} readOnly />

      <div className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-2">
        <AgentStateTag state={config.state} labels={x.agent} />
        <p className="text-sm text-ink-secondary">
          {settings.error ? x.agent.stateErrorHint : config.state === "on" ? (config.review ? x.agent.stateReviewHint : x.agent.stateOnHint) : config.state === "off" ? x.agent.stateOffHint : x.agent.stateUnknownHint}
          {!threads.error && lastReply && <> {x.agent.lastReply}: <When iso={lastReply} locale={locale} now={now} />.</>}
        </p>
      </div>

      {threads.error ? (
        <div className="mb-8"><ErrorState detail={threads.error} /></div>
      ) : (
        <div className="mb-8">
          <KpiGrid kpis={kpis} cols={6} label={o.kpiLabel} />
          {threads.total > threads.data.length && (
            <p className="mt-2 text-xs text-ink-muted">{fill(o.partial, { n: fmtNumber(SUMMARY_LIMIT, locale) })}</p>
          )}
          {human.length > HUMAN_LIMIT && <p className="mt-2 text-xs text-ink-muted">{fill(o.humanPartial, { n: fmtNumber(HUMAN_LIMIT, locale) })}</p>}
        </div>
      )}

      <div className="grid items-start gap-x-6 xl:grid-cols-2">
        <div className="min-w-0">
        <DashboardSection id="attention" title={o.attention} hint={o.attentionHint}>
          <div className="dash-card overflow-hidden">
            {threads.error ? <ErrorState compact detail={threads.error} />
              : attention.length === 0 ? <EmptyState icon="task_alt" title={o.attentionEmpty} hint={threads.total > 0 ? o.attentionEmptyHint : undefined} compact />
              : <ThreadList threads={attention} brands={brands} agentOf={agentOf} hrefOf={(t) => `/dashboard/ai/inbox?thread=${t.id}`} locale={locale} now={now} label={o.attention} />}
          </div>
        </DashboardSection>

        <DashboardSection id="pages" title={o.pages} href="/dashboard/ai/agents" linkLabel={x.tabs.agents}>
          {pages.error ? <ErrorState compact detail={pages.error} /> : pages.data.length === 0 ? (
            <Card><EmptyState icon="web" title={x.agent.pagesEmpty} hint={x.agent.pagesEmptyHint} compact /></Card>
          ) : (
            <ul className="dash-card divide-y divide-line">
              {pages.data.map((p) => {
                const c = perPage.get(p.page_id);
                return (
                  <li key={p.page_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                    <p className="min-w-0 flex-1 truncate text-sm font-semibold text-ink"><bdi>{p.brand_name}</bdi></p>
                    {!threads.error && <span className="text-xs text-ink-secondary">{x.agent.conversations}: {fmtNumber(c?.total ?? 0, locale)}</span>}
                    <AgentStateTag state={pageReplying(p, config.state)} labels={{ on: config.review ? x.agent.pageReview : x.agent.pageOn, off: x.agent.pageOff, unknown: x.agent.unknown }} />
                  </li>
                );
              })}
            </ul>
          )}
        </DashboardSection>
        </div>

        <DashboardSection id="latest" title={o.latest} href="/dashboard/ai/activity" linkLabel={o.viewAll}>
          <div className="dash-card overflow-hidden">
            {messages.error || threads.error ? <ErrorState compact detail={messages.error ?? threads.error ?? undefined} />
              : latest.length === 0 ? <EmptyState icon="history" title={x.activity.empty} hint={x.activity.emptyHint} compact />
              : <ActivityList events={latest} threads={byId} brands={brands} locale={locale} now={now} />}
          </div>
        </DashboardSection>
      </div>
    </>
  );
}

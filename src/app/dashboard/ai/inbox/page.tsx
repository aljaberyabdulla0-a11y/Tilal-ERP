import { Suspense } from "react";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/server";
import { tValue } from "@/lib/i18n/values";
import { fill, fmtNumber } from "@/lib/dashboard/format";
import { EmptyState } from "@/components/dashboard/ui";
import { ErrorState } from "@/components/dashboard/states";
import { ThreadControls } from "@/components/ai-center/controls";
import { PendingArea, PendingForm, PendingLink } from "@/components/ai-center/pending-nav";
import Conversation from "@/components/ai-center/conversation";
import { ReplyBox } from "@/components/ai-center/reply-box";
import { ConversationSkeleton, CustomerSkeleton, INBOX_GRID, PANE_GRID, ThreadListSkeleton, ThreadPaneSkeleton } from "@/components/ai-center/skeletons";
import ScrollToLatest from "@/components/ai-center/scroll-to-latest";
import ThreadList from "@/components/ai-center/thread-list";
import { AiPageHead, AwaitingTag, FilterChip, Icon, ThreadStatusTag, fullTime, listSep, platformLabel } from "@/components/ai-center/ui";
import { replyLimit, replyWindowOpen } from "@/lib/ai-center-actions";
import { aiText } from "@/lib/ai-center-i18n";
import type { Locale } from "@/lib/i18n/config";
import {
  INBOX_PAGE_SIZE, PLATFORMS, THREAD_MESSAGES_LIMIT, THREAD_STATUSES, agentStateByPage, awaitingReply, inboxHref, parseInboxFilters, parseSettings,
  toChatMessages, type InboxFilters, type PageRow, type SearchParams,
} from "@/lib/ai-center";
import { getCurrentUser } from "@/lib/auth";
import {
  getActiveEmployees, getEmployeeNames, getInboxThreads, getLinkedCrm, getPages, getPendingDrafts, getProjectNames, getSettings, getThread, getThreadDraft,
  getThreadMessages, getThreadsByIds,
} from "@/lib/ai-center-server";

// ============================================================
// صندوق المحادثات — قراءةٌ، وإجراءات المحادثة المفتوحة (ThreadControls)،
// والردّ على الزبون: مسودّة الوكيل أو ردّ الموظف (ReplyBox). الحالة كلّها في الرابط: المرشّحات والصفحة
// والمحادثة المفتوحة. على الجوال تظهر القائمة أو المحادثة، لا الاثنتان.
//
// الصفحة نفسها لا تنتظر شيئاً: القائمة والمحادثة وبطاقة العميل تبدأ معاً
// وتُبثّ كلٌّ حين تجهز (كانت المحادثة تنتظر القائمة). ومفتاح Suspense
// للقائمة بلا المحادثة: فتح محادثة لا يمحو القائمة.
// ============================================================
export default function AiInboxPage({ searchParams }: { searchParams: SearchParams }) {
  const { locale } = getI18n();
  const x = aiText(locale);
  const i = x.inbox;
  const now = new Date();
  const f = parseInboxFilters(searchParams);
  const listKey = inboxHref(f, { threadId: null });
  // على الجوال: القائمة تختفي لحظة فتح المحادثة، وتعود لحظة الرجوع
  const listSide = { className: f.threadId ? "hidden lg:block" : "", classes: { thread: "hidden lg:block", back: "block" } };
  const list = <ThreadListSkeleton label={x.loading} />;
  const pane = <ThreadPaneSkeleton label={x.loading} />;

  return (
    <>
      {/* الجوال: عنوان الشاشة يترك مكانه للمحادثة المفتوحة، ويبقى لقارئ الشاشة */}
      <PendingArea className={f.threadId ? HEAD_ASIDE : ""} classes={{ thread: HEAD_ASIDE, back: "block" }}>
        <AiPageHead title={i.title} sub={i.sub} locale={locale} />
      </PendingArea>

      <PendingArea {...listSide}>
        <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-3">
          <nav aria-label={i.filters} className="flex flex-wrap gap-1.5">
            <FilterChip href={inboxHref(f, { status: null, threadId: null, page: 1 })} active={!f.status}>{i.allStatuses}</FilterChip>
            {THREAD_STATUSES.map((s) => (
              <FilterChip key={s} href={inboxHref(f, { status: s, threadId: null, page: 1 })} active={f.status === s}>{s === "bot" ? i.botFilter : x.status[s]}</FilterChip>
            ))}
          </nav>
          <Suspense fallback={<div className="skeleton h-9 w-72 max-w-full" />}>
            <FilterForm f={f} locale={locale} />
          </Suspense>
        </div>
      </PendingArea>

      <PendingArea {...listSide}>
        <Suspense fallback={null}><PendingDrafts f={f} locale={locale} /></Suspense>
      </PendingArea>

      <div className={INBOX_GRID}>
        <PendingArea {...listSide} fallbacks={{ filter: list, query: list }}>
          <Suspense key={listKey} fallback={list}>
            <ThreadsSection f={f} locale={locale} now={now} />
          </Suspense>
        </PendingArea>

        <PendingArea className="min-w-0" classes={{ back: "hidden lg:block" }} fallbacks={{ thread: pane }}>
          {f.threadId ? (
            <>
              {/* الجوال: ثابتٌ تحت ترويسة النظام، فالمحادثة تُفتح من آخرها */}
              <div className="sticky top-14 z-20 -mx-4 -mt-4 mb-3 flex items-center justify-between gap-3 border-b border-line bg-surface px-4 py-2 sm:-mx-6 sm:-mt-6 sm:px-6 lg:hidden">
                <PendingLink href={inboxHref(f, { threadId: null })} kind="back" className="dash-focus inline-flex items-center gap-1 rounded py-1 text-sm font-semibold text-brand-700">
                  <Icon name="arrow_back" className="text-[18px] rtl:-scale-x-100" />{i.back}
                </PendingLink>
              </div>
              <div className={PANE_GRID}>
                <Suspense key={`c:${f.threadId}`} fallback={<ConversationSkeleton label={x.loading} />}>
                  <ConversationPane id={f.threadId} locale={locale} now={now} />
                </Suspense>
                <Suspense key={`p:${f.threadId}`} fallback={<CustomerSkeleton label={x.loading} />}>
                  <CustomerPanel id={f.threadId} locale={locale} />
                </Suspense>
              </div>
            </>
          ) : (
            <div className="dash-card hidden lg:block"><EmptyState icon="chat" title={i.pick} hint={i.pickHint} /></div>
          )}
        </PendingArea>
      </div>
    </>
  );
}

const DRAFT_LINKS = 8;

/** الأقدم انتظاراً أولاً: الزبون ينتظر، ونافذة Meta تنتهي */
async function PendingDrafts({ f, locale }: { f: InboxFilters; locale: Locale }) {
  const x = aiText(locale);
  const drafts = await getPendingDrafts(DRAFT_LINKS + 1);
  if (drafts.length === 0) return null;
  const threads = new Map((await getThreadsByIds(drafts.map((d) => d.thread_id))).data.map((t) => [t.id, t]));
  return (
    <nav aria-label={x.reply.pending} className="mb-4 flex flex-wrap items-center gap-2 rounded-md bg-warning-50 px-4 py-3 text-[13px]">
      <span className="flex items-center gap-1.5 font-semibold text-warning-700"><Icon name="approval" className="text-[17px]" />{x.reply.pending}</span>
      {drafts.slice(0, DRAFT_LINKS).map((d) => (
        <PendingLink key={d.id} href={inboxHref(f, { threadId: d.thread_id })} kind="thread" className="dash-focus rounded-full bg-surface px-3 py-1 font-semibold text-ink hover:underline">
          <bdi>{threads.get(d.thread_id)?.user_name || x.inbox.unnamed}</bdi>
        </PendingLink>
      ))}
      {drafts.length > DRAFT_LINKS && <span className="text-ink-secondary">+</span>}
    </nav>
  );
}

async function FilterForm({ f, locale }: { f: InboxFilters; locale: Locale }) {
  const i = aiText(locale).inbox;
  const pages = await getPages();
  const filtered = !!(f.status || f.platform || f.pageId || f.q);
  return (
    // المفتاح: الحقول غير محكومة، فتُعاد إلى قيم العنوان كلما تغيّرت المرشّحات
    <PendingForm key={inboxHref(f, { threadId: null, page: 1 })} action="/dashboard/ai/inbox" className="flex flex-wrap items-center gap-2">
      {f.status && <input type="hidden" name="status" value={f.status} />}
      <select name="platform" defaultValue={f.platform ?? ""} aria-label={i.channel} className={FIELD}>
        <option value="">{i.allChannels}</option>
        {PLATFORMS.map((p) => <option key={p} value={p}>{platformLabel(p, locale)}</option>)}
      </select>
      {pages.data.length > 1 && (
        <select name="source" defaultValue={f.pageId ?? ""} aria-label={i.page} className={FIELD}>
          <option value="">{i.allPages}</option>
          {pages.data.map((p) => <option key={p.page_id} value={p.page_id}>{p.brand_name}</option>)}
        </select>
      )}
      <input type="search" name="q" defaultValue={f.q} maxLength={60} placeholder={i.search} aria-label={i.search} className={`${FIELD} w-48`} />
      <button type="submit" className="dash-focus h-9 rounded-md border border-line-strong bg-surface px-3 text-[13px] font-semibold text-ink transition hover:bg-surface-subtle">{i.apply}</button>
      {filtered && <PendingLink href="/dashboard/ai/inbox" kind="query" className="dash-focus rounded text-[13px] font-semibold text-brand-700 hover:underline">{i.clear}</PendingLink>}
    </PendingForm>
  );
}

async function ThreadsSection({ f, locale, now }: { f: InboxFilters; locale: Locale; now: Date }) {
  const i = aiText(locale).inbox;
  const [threads, pages, settings] = await Promise.all([getInboxThreads(f), getPages(), getSettings()]);
  const filtered = !!(f.status || f.platform || f.pageId || f.q);
  return (
    <section aria-label={i.list} className="dash-card overflow-hidden">
      {threads.error ? <ErrorState compact detail={threads.error} /> : threads.data.length === 0 ? (
        <div className="px-4 pb-2">
          <EmptyState icon="forum" title={f.page > 1 ? i.emptyPage : filtered ? i.noMatch : i.empty} hint={filtered || f.page > 1 ? undefined : i.emptyHint} />
          {f.page > 1 && <p className="pb-4 text-center"><PendingLink href={inboxHref(f, { page: 1, threadId: null })} kind="query" className="dash-focus rounded text-sm font-semibold text-brand-700 hover:underline">{i.firstPage}</PendingLink></p>}
        </div>
      ) : (
        <>
          <div className="lg:max-h-[calc(100vh-19rem)] lg:min-h-[320px] lg:overflow-y-auto">
            <ThreadList threads={threads.data} brands={brandNames(pages.data)} selectedId={f.threadId}
              agentOf={agentStateByPage(pages.data, parseSettings(settings.data).state)}
              hrefOf={(t) => inboxHref(f, { threadId: t.id })} locale={locale} now={now} label={i.list} />
          </div>
          <InboxPager f={f} total={threads.total} shown={threads.data.length} locale={locale} />
        </>
      )}
    </section>
  );
}

const brandNames = (pages: PageRow[]) => new Map(pages.map((p) => [p.page_id, p.brand_name]));

const HEAD_ASIDE = "sr-only lg:not-sr-only";

// صندوق الرسائل على الشاشة الكبيرة وحدها: آخر رسالة فوق الزرّ العائم. على
// الجوال لا حدّ للارتفاع، والصفحة هي التي تتمرّر (ScrollToLatest).
const CHAT_HEIGHT = "lg:min-h-[280px] lg:max-h-[calc(100vh-33rem)]";

const FIELD = "dash-focus h-9 rounded-md border border-line-strong bg-surface px-2.5 text-[13px] text-ink placeholder:text-ink-muted";

function InboxPager({ f, total, shown, locale }: { f: InboxFilters; total: number; shown: number; locale: Locale }) {
  const i = aiText(locale).inbox;
  const from = (f.page - 1) * INBOX_PAGE_SIZE + 1;
  const to = from + shown - 1;
  const link = "dash-focus rounded font-semibold text-brand-700 hover:underline";
  return (
    <nav aria-label={i.pager} className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-xs text-ink-secondary">
      <span>{fill(i.count, { from: fmtNumber(from, locale), to: fmtNumber(to, locale), total: fmtNumber(total, locale) })}</span>
      <span className="flex gap-3">
        {f.page > 1 && <PendingLink href={inboxHref(f, { page: f.page - 1, threadId: null })} kind="query" className={link}>{i.prev}</PendingLink>}
        {to < total && <PendingLink href={inboxHref(f, { page: f.page + 1, threadId: null })} kind="query" className={link}>{i.next}</PendingLink>}
      </span>
    </nav>
  );
}

async function ConversationPane({ id, locale, now }: { id: string; locale: Locale; now: Date }) {
  const x = aiText(locale);
  const i = x.inbox;
  const [thread, messages, pages, settings, user, people, draft] = await Promise.all([
    getThread(id), getThreadMessages(id), getPages(), getSettings(), getCurrentUser(), getActiveEmployees(), getThreadDraft(id),
  ]);
  if (thread.error) return <ErrorState detail={thread.error} />;
  if (!thread.data) return <div className="dash-card"><EmptyState icon="search_off" title={i.notFound} hint={i.notFoundHint} /></div>;

  const t = { ...thread.data, last: messages.data[0] ?? null };
  const agent = agentStateByPage(pages.data, parseSettings(settings.data).state)(t.page_id);
  const waiting = awaitingReply(t, now);
  return (
    <section aria-label={t.user_name || i.unnamed} className="dash-card overflow-hidden">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-bold text-ink"><bdi>{t.user_name || i.unnamed}</bdi></h2>
          <p className="text-xs text-ink-muted">{platformLabel(t.platform, locale)}{listSep(locale)}<bdi>{brandNames(pages.data).get(t.page_id) ?? t.page_id}</bdi></p>
        </div>
        {waiting && <AwaitingTag status={t.status} agent={agent} locale={locale} />}
        <ThreadStatusTag status={t.status} agent={agent} locale={locale} />
      </header>
      {messages.error ? <ErrorState compact detail={messages.error} />
        : messages.data.length === 0 ? <EmptyState icon="chat_bubble" title={i.noMessages} />
        : (
          <>
            {messages.truncated && <p className="border-b border-line bg-surface-subtle px-4 py-2 text-center text-xs text-ink-muted">{fill(i.truncated, { n: fmtNumber(THREAD_MESSAGES_LIMIT, locale) })}</p>}
            <Conversation messages={toChatMessages(messages.data)} locale={locale} className={CHAT_HEIGHT} />
            <ScrollToLatest />
          </>
        )}
      <div className="border-t border-line px-4 py-3">
        {t.status === "closed" && waiting && <p className="mb-3 text-[13px] font-medium text-danger-700">{i.wroteAfterClose}</p>}
        <ReplyBox key={t.id} threadId={t.id} status={t.status} draft={draft && { id: draft.id, body: draft.body, error: draft.error }}
          stale={!!draft && !!t.last_user_msg_at && new Date(t.last_user_msg_at) > new Date(draft.created_at)}
          windowOpen={replyWindowOpen(t.last_user_msg_at, now)} limit={replyLimit(t.platform)} locale={locale} />
        <ThreadControls threadId={t.id} status={t.status} mine={!!user && t.taken_over_by === user.id} assignedId={t.assigned_employee_id ?? null}
          agentStopped={agent === "off"} people={people} locale={locale} />
      </div>
    </section>
  );
}

async function CustomerPanel({ id, locale }: { id: string; locale: Locale }) {
  const i = aiText(locale).inbox;
  const { data: t } = await getThread(id);
  if (!t) return null; // الخطأ أو «غير موجودة» يقوله لوح المحادثة
  const assigned = t.assigned_employee_id ?? null;
  const [crm, projects, names, user] = await Promise.all([getLinkedCrm(t), getProjectNames([t.project_id]), getEmployeeNames([assigned]), getCurrentUser()]);
  const rows: [string, React.ReactNode][] = [];
  // تاريخٌ كامل دائماً: النسبيّ ينقلب تاريخاً بعد أسبوع فتختلف البطاقات
  const at = (iso: string) => <time dateTime={iso}>{fullTime(iso, locale)}</time>;
  if (t.status === "human" && t.taken_over_by) rows.push([i.takenBy, t.taken_over_by === user?.id ? i.you : i.otherEmployee]);
  if (assigned) rows.push([i.assignee, <bdi key="a">{names.get(assigned) ?? aiText(locale).agent.nameHidden}</bdi>]);
  if (crm.client?.stage) rows.push([i.stage, tValue(crm.client.stage, locale)]);
  if (crm.intake) rows.push([i.intake, tValue(crm.intake.status, locale)]);
  if (t.handed_off_at) rows.push([i.savedAt, at(t.handed_off_at)]);
  const project = t.project_id ? projects.get(t.project_id) : null;
  if (project) rows.push([i.project, <bdi key="p">{project}</bdi>]);
  rows.push([i.started, at(t.created_at)]);
  if (t.last_user_msg_at) rows.push([i.lastCustomer, at(t.last_user_msg_at)]);

  return (
    <aside aria-label={i.details} className="dash-card p-4">
      <h2 className="text-sm font-bold text-ink">{i.client}</h2>
      {crm.client ? (
        <p className="mt-2 text-sm">
          <span className="block font-semibold text-ink"><bdi>{crm.client.name}</bdi></span>
          <Link href={`/dashboard/clients/${crm.client.id}`} className="dash-focus mt-1 inline-block rounded text-[13px] font-semibold text-brand-700 hover:underline">{i.openClient}</Link>
        </p>
      ) : (
        <p className="mt-2 text-[13px] text-ink-secondary">{t.client_id ? i.clientHidden : t.lead_intake_id ? i.leadPending : i.noLead}</p>
      )}
      <dl className="mt-4 grid gap-x-6 gap-y-3 border-t border-line pt-4 sm:grid-cols-2 2xl:grid-cols-1">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-ink-muted">{k}</dt>
            <dd className="mt-0.5 text-[13px] font-medium text-ink">{v}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}

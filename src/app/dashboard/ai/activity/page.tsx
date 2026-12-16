import { getI18n } from "@/lib/i18n/server";
import { fill, fmtNumber } from "@/lib/dashboard/format";
import { EmptyState } from "@/components/dashboard/ui";
import { ErrorState } from "@/components/dashboard/states";
import ActivityList from "@/components/ai-center/activity-list";
import { PendingArea } from "@/components/ai-center/pending-nav";
import { ActivitySkeleton } from "@/components/ai-center/skeletons";
import { AiPageHead, FilterChip } from "@/components/ai-center/ui";
import { aiText } from "@/lib/ai-center-i18n";
import { ACTIVITY_KINDS, ACTIVITY_LIMIT, buildActivity, parseActivityKind, type SearchParams } from "@/lib/ai-center";
import { getPages, getRecentMessages, getRecentThreads, getThreadsByIds } from "@/lib/ai-center-server";

// السجل التشغيلي — مشتقّ من الرسائل والمحادثات المحفوظة. لا جدول أحداث قبل
// مرحلة الأساس (237)، والصفحة تقول ذلك بدل أن توحي بسجلٍّ كامل.
const SOURCE_LIMIT = 200;

export default async function AiActivityPage({ searchParams }: { searchParams: SearchParams }) {
  const { locale } = getI18n();
  const x = aiText(locale);
  const a = x.activity;
  const now = new Date();
  const kind = parseActivityKind(searchParams.kind);
  const [messages, threads, pages] = await Promise.all([getRecentMessages(SOURCE_LIMIT), getRecentThreads(), getPages()]);
  const error = messages.error ?? threads.error;

  const all = buildActivity(messages.data, threads.data, Infinity, messages.truncated);
  const events = all.filter((e) => !kind || e.kind === kind).slice(0, ACTIVITY_LIMIT);

  // رسالةٌ حديثة في محادثةٍ قديمة: اسم زبونها خارج نافذة المحادثات فيُجلب
  const byId = new Map(threads.data.map((t) => [t.id, t]));
  const missing = Array.from(new Set(events.map((e) => e.threadId).filter((id) => !byId.has(id))));
  for (const t of (await getThreadsByIds(missing)).data) byId.set(t.id, t);

  return (
    <>
      <AiPageHead title={a.title} sub={a.sub} locale={locale} readOnly />
      {error ? <ErrorState detail={error} /> : all.length === 0 ? (
        <div className="dash-card"><EmptyState icon="history" title={a.empty} hint={a.emptyHint} /></div>
      ) : (
        <>
          <nav aria-label={a.filters} className="mb-4 flex flex-wrap gap-1.5">
            <FilterChip href="/dashboard/ai/activity" active={!kind}>{a.all}</FilterChip>
            {ACTIVITY_KINDS.map((k) => (
              <FilterChip key={k} href={`/dashboard/ai/activity?kind=${k}`} active={kind === k}>{a.kinds[k]}</FilterChip>
            ))}
          </nav>
          <PendingArea fallbacks={{ filter: <ActivitySkeleton label={x.loading} /> }}>
            <div className="dash-card max-w-4xl overflow-hidden">
              {events.length === 0 ? <EmptyState icon="filter_alt_off" title={a.noMatch} compact />
                : <ActivityList events={events} threads={byId} brands={new Map(pages.data.map((p) => [p.page_id, p.brand_name]))} locale={locale} now={now} />}
            </div>
          </PendingArea>
          <p className="mt-3 max-w-3xl text-xs text-ink-muted">{fill(a.scope, { n: fmtNumber(ACTIVITY_LIMIT, locale) })}</p>
        </>
      )}
    </>
  );
}

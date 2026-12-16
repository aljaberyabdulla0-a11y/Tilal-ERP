import type { Locale } from "@/lib/i18n/config";
import { aiText } from "@/lib/ai-center-i18n";
import { awaitingReply, lastActivityAt, messagePreview, type AgentState, type LastMessage, type ThreadRow } from "@/lib/ai-center";
import { PendingLink } from "./pending-nav";
import { AwaitingTag, Icon, Tag, ThreadStatusTag, When, listSep, platformLabel } from "./ui";

// قائمة المحادثات — في الصندوق وفي «تحتاج نظرة». الرابط يبنيه المستدعي.
export default function ThreadList({ threads, brands, agentOf, hrefOf, selectedId = null, locale, now, label }: {
  threads: ThreadRow[];
  brands: Map<string, string>;
  agentOf: (pageId: string) => AgentState;
  hrefOf: (t: ThreadRow) => string;
  selectedId?: string | null;
  locale: Locale;
  now: Date;
  label: string;
}) {
  const x = aiText(locale);
  return (
    <ul aria-label={label} className="divide-y divide-line">
      {threads.map((t) => (
        <li key={t.id}>
          <PendingLink
            href={hrefOf(t)}
            kind="thread"
            active={t.id === selectedId}
            className="block px-4 py-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
            activeClassName="bg-brand-50"
            idleClassName="hover:bg-surface-subtle"
          >
            <div className="flex items-baseline justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-semibold text-ink"><bdi>{t.user_name || x.inbox.unnamed}</bdi></p>
              <span className="shrink-0 text-xs text-ink-muted"><When iso={lastActivityAt(t)} locale={locale} now={now} /></span>
            </div>
            <p className="mt-0.5 truncate text-xs text-ink-muted">
              {platformLabel(t.platform, locale)}{listSep(locale)}<bdi>{brands.get(t.page_id) ?? t.page_id}</bdi>
            </p>
            {t.last && <LastLine m={t.last} locale={locale} />}
            <div className="mt-2 flex flex-wrap gap-1.5">
              <ThreadStatusTag status={t.status} agent={agentOf(t.page_id)} locale={locale} />
              {awaitingReply(t, now) && <AwaitingTag status={t.status} agent={agentOf(t.page_id)} locale={locale} />}
              {t.lead_intake_id && <Tag tone="muted" icon="how_to_reg">{x.inbox.leadSaved}</Tag>}
            </div>
          </PendingLink>
        </li>
      ))}
    </ul>
  );
}

// مقطع آخر رسالة: من كتبها ثم نصّها — يميّز المحادثات التي لم يصلنا اسمها
function LastLine({ m, locale }: { m: LastMessage; locale: Locale }) {
  const x = aiText(locale);
  const p = messagePreview(m);
  return (
    <p className="mt-1.5 flex min-w-0 items-center gap-1 text-[13px] text-ink-secondary">
      <span className="shrink-0 text-ink-muted">{x.speaker[p.speaker]}:</span>
      {p.attachments ? (
        <span className="flex min-w-0 items-center gap-1 truncate">
          <Icon name="attach_file" className="text-[15px]" />
          {p.attachments.map((k) => x.attachmentKinds[k] ?? k).join(listSep(locale))}
        </span>
      ) : <bdi className="min-w-0 truncate">{p.text}</bdi>}
    </p>
  );
}

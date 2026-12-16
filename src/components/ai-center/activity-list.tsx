import Link from "next/link";
import type { Locale } from "@/lib/i18n/config";
import { fill, fmtNumber } from "@/lib/dashboard/format";
import { aiText } from "@/lib/ai-center-i18n";
import type { ActivityEvent, ActivityKind, ThreadRow } from "@/lib/ai-center";
import { Icon, When, listSep, platformLabel } from "./ui";

const LOOK: Record<ActivityKind, { icon: string; cls: string }> = {
  started: { icon: "forum", cls: "bg-surface-sunken text-ink-secondary" },
  customer_message: { icon: "person", cls: "bg-surface-sunken text-ink-secondary" },
  agent_reply: { icon: "smart_toy", cls: "bg-brand-50 text-brand-700" },
  staff_reply: { icon: "support_agent", cls: "bg-warning-50 text-warning-700" },
  handoff: { icon: "swap_horiz", cls: "bg-warning-50 text-warning-700" },
  lead_saved: { icon: "how_to_reg", cls: "bg-success-50 text-success-700" },
  tool_failed: { icon: "error", cls: "bg-danger-50 text-danger-700" },
};

// أحداث السجل: ماذا جرى، ولمن، ومتى. لا نصّ رسالة ولا رقم هاتف.
export default function ActivityList({ events, threads, brands, locale, now }: {
  events: ActivityEvent[];
  threads: Map<string, ThreadRow>;
  brands: Map<string, string>;
  locale: Locale;
  now: Date;
}) {
  const x = aiText(locale);
  return (
    <ol className="divide-y divide-line">
      {events.map((e) => {
        const t = threads.get(e.threadId);
        const look = LOOK[e.kind];
        const facts = [
          e.tool && (x.tools[e.tool] ?? e.tool),
          e.chars !== null && fill(x.activity.chars, { n: fmtNumber(e.chars, locale) }),
          e.tokens !== null && fill(x.activity.tokens, { n: fmtNumber(e.tokens, locale) }),
        ].filter(Boolean).join(listSep(locale));
        return (
          <li key={e.key} className="flex items-start gap-3 px-4 py-3">
            <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ${look.cls}`}>
              <Icon name={look.icon} className="text-[17px]" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink">{x.activity.kinds[e.kind]}</p>
              <p className="mt-0.5 text-xs text-ink-secondary">
                <Link href={`/dashboard/ai/inbox?thread=${e.threadId}`} prefetch={false} title={x.activity.open} className="dash-focus rounded font-medium text-brand-700 hover:underline">
                  <bdi>{t?.user_name || x.inbox.unnamed}</bdi>
                </Link>
                {t && <>{listSep(locale)}{platformLabel(t.platform, locale)} (<bdi>{brands.get(t.page_id) ?? t.page_id}</bdi>)</>}
              </p>
              {(facts || e.model) && (
                <p className="mt-0.5 text-xs text-ink-muted">
                  {facts}{facts && e.model ? listSep(locale) : ""}{e.model && <bdi dir="ltr">{e.model}</bdi>}
                </p>
              )}
            </div>
            <span className="shrink-0 text-xs text-ink-muted"><When iso={e.at} locale={locale} now={now} /></span>
          </li>
        );
      })}
    </ol>
  );
}

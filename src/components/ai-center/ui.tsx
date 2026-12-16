import type { Locale } from "@/lib/i18n/config";
import { BAGHDAD_TZ } from "@/lib/time";
import { fmtRelative } from "@/lib/dashboard/format";
import { aiText } from "@/lib/ai-center-i18n";
import { threadStatus, type AgentState } from "@/lib/ai-center";
import { PendingLink } from "./pending-nav";

// ============================================================
// عناصر مركز الذكاء المشتركة — عرضٌ فقط، بلا حالة ولا شبكة.
// اللغة تُمرَّر إليها (locale) ولا تُقرأ من الكوكي، فتُختبر بلا خادم.
// ============================================================

export function Icon({ name, className = "" }: { name: string; className?: string }) {
  return <span aria-hidden="true" className={`material-symbols-outlined ${className}`}>{name}</span>;
}

export function ReadOnlyBadge({ locale, className = "" }: { locale: Locale; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-surface-sunken px-2.5 py-1 text-xs font-semibold text-ink-secondary ${className}`}>
      <Icon name="visibility" className="text-[16px]" />
      {aiText(locale).readOnly}
    </span>
  );
}

/** readOnly: شاشةٌ بلا إجراءات. الشارة هنا للجوال؛ وعلى الأوسع مكانها شريط التنقّل */
export function AiPageHead({ title, sub, locale, readOnly = false }: { title: string; sub: string; locale: Locale; readOnly?: boolean }) {
  return (
    <header className="mb-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">{title}</h1>
        {readOnly && <ReadOnlyBadge locale={locale} className="sm:hidden" />}
      </div>
      <p className="mt-1 max-w-3xl text-sm text-ink-secondary">{sub}</p>
    </header>
  );
}

/** فاصل القوائم داخل السطر */
export const listSep = (locale: Locale) => (locale === "ar" ? "، " : ", ");

/** الوقت نسبياً، والتاريخ الكامل بتوقيت بغداد تلميحاً */
export function When({ iso, locale, now }: { iso: string | null; locale: Locale; now: Date }) {
  if (!iso) return <span>—</span>;
  return (
    <time dateTime={iso} title={fullTime(iso, locale)} className="whitespace-nowrap">
      {fmtRelative(iso, locale, now)}
    </time>
  );
}

export function fullTime(iso: string, locale: Locale): string {
  return new Date(iso).toLocaleString(locale === "ar" ? "ar-u-nu-latn" : "en-GB", {
    timeZone: BAGHDAD_TZ, dateStyle: "medium", timeStyle: "short",
  });
}

const TONE = {
  brand: "bg-brand-50 text-brand-700",
  warning: "bg-warning-50 text-warning-700",
  danger: "bg-danger-50 text-danger-700",
  muted: "bg-surface-sunken text-ink-secondary",
} as const;

export function Tag({ tone, icon, children }: { tone: keyof typeof TONE; icon?: string; children: React.ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${TONE[tone]}`}>
      {icon && <Icon name={icon} className="text-[14px]" />}
      {children}
    </span>
  );
}

/** «بيد الوكيل» تُقال حين يردّ الوكيل فعلاً؛ وهو متوقّف فلا أحد يردّ. */
export function ThreadStatusTag({ status, agent, locale }: { status: string; agent: AgentState; locale: Locale }) {
  const s = threadStatus(status);
  if (s === "unknown") return <Tag tone="muted">{status}</Tag>;
  if (s === "bot" && agent === "off") return <Tag tone="muted" icon="stop_circle">{aiText(locale).inbox.agentStopped}</Tag>;
  const { tone, icon } = {
    bot: { tone: "brand", icon: "smart_toy" },
    human: { tone: "warning", icon: "support_agent" },
    closed: { tone: "muted", icon: "done_all" },
  }[s] as { tone: keyof typeof TONE; icon: string };
  return <Tag tone={tone} icon={icon}>{aiText(locale).status[s]}</Tag>;
}

/** أحمر حين كان يجب أن يردّ أحد؛ وأصفر حين يكون الوكيل موقوفاً عمداً */
export function AwaitingTag({ status, agent, locale }: { status: string; agent: AgentState; locale: Locale }) {
  return <Tag tone={status === "bot" && agent === "off" ? "warning" : "danger"} icon="hourglass_top">{aiText(locale).inbox.awaiting}</Tag>;
}

export function AgentStateTag({ state, labels }: { state: AgentState; labels: { on: string; off: string; unknown: string } }) {
  const tone = state === "on" ? "brand" : state === "off" ? "danger" : "muted";
  const icon = state === "on" ? "play_circle" : state === "off" ? "stop_circle" : "help";
  return <Tag tone={tone} icon={icon}>{labels[state]}</Tag>;
}

export function platformLabel(platform: string, locale: Locale): string {
  return aiText(locale).platform[platform] ?? platform;
}

/**
 * تحكّم مستقبلي: أزرار معطّلة حقيقةً (disabled) بلا معالج ولا رابط ولا نموذج،
 * فلا طلب شبكة يخرج منها مهما نُقرت.
 */
export function ComingSoon({ label, items, locale, className = "" }: {
  label: string; items: { icon: string; label: string }[]; locale: Locale; className?: string;
}) {
  const soon = aiText(locale).soon;
  return (
    <div role="group" aria-label={label} className={className}>
      {/* pe-12 على الجوال: عمود الزرّ العائم يبقى خالياً بجانب النصّ والأزرار */}
      <p className="mb-2 flex items-center gap-1.5 pe-12 text-xs font-semibold text-ink-secondary lg:pe-0">
        <Icon name="lock_clock" className="text-[16px]" />
        {soon}
      </p>
      <div className="flex flex-wrap gap-2 pe-12 lg:pe-0">
        {items.map((i) => (
          <button
            key={i.label}
            type="button"
            disabled
            aria-label={`${i.label} (${soon})`}
            className="inline-flex h-9 cursor-not-allowed items-center gap-1.5 rounded-md border border-dashed border-line-strong bg-surface-subtle px-3 text-[13px] font-medium text-ink-muted"
          >
            <Icon name={i.icon} className="text-[17px]" />
            {i.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** حبّة تصفية — رابطٌ لا زرّ: الحالة كلّها في العنوان، فيُشارَك ويُرجَع إليه */
export function FilterChip({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <PendingLink
      href={href}
      kind="filter"
      active={active}
      className="dash-focus inline-flex h-8 items-center whitespace-nowrap rounded-full px-3 text-[13px] transition"
      activeClassName="bg-brand-600 font-semibold text-white"
      idleClassName="border border-line bg-surface text-ink-secondary hover:border-line-strong hover:text-ink"
    >
      {children}
    </PendingLink>
  );
}

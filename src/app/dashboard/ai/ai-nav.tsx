"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "@/lib/i18n/client";
import { PendingBar } from "@/components/ai-center/pending-nav";
import { ReadOnlyBadge } from "@/components/ai-center/ui";
import { aiText } from "@/lib/ai-center-i18n";

// تنقّل مركز الذكاء — نفس شكل شريط التسويق (mkt-nav)، بطبقة واحدة: أربع
// شاشات لا تحتاج مجموعات. على الجوال الأربع ظاهرة معاً بلا سحب.
const B = "/dashboard/ai";

export default function AiNav() {
  const pathname = usePathname();
  const { locale } = useI18n();
  const x = aiText(locale);
  const tabs = [
    { href: B, label: x.tabs.overview, icon: "dashboard" },
    { href: `${B}/inbox`, label: x.tabs.inbox, icon: "forum" },
    { href: `${B}/agents`, label: x.tabs.agents, icon: "smart_toy" },
    { href: `${B}/activity`, label: x.tabs.activity, icon: "history" },
  ];
  return (
    <div className="relative flex items-center gap-3 border-b border-line bg-surface sm:pe-6 print:hidden">
      <nav aria-label={x.navLabel} className="grid min-w-0 flex-1 grid-cols-4 sm:flex sm:gap-1 sm:ps-6">
        {tabs.map((t) => {
          const on = t.href === B ? pathname === B : pathname.startsWith(t.href);
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={on ? "page" : undefined}
              className={`flex min-w-0 flex-col items-center gap-0.5 border-b-2 px-1 py-2 text-center text-xs leading-tight sm:flex-row sm:gap-1 sm:whitespace-nowrap sm:px-3 sm:py-3 sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${
                on ? "border-brand-600 font-semibold text-brand-600" : "border-transparent text-gray-500 hover:text-brand-600"
              }`}
            >
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]">{t.icon}</span>
              {t.label}
            </Link>
          );
        })}
      </nav>
      {(pathname === B || pathname.startsWith(`${B}/activity`)) && <ReadOnlyBadge locale={locale} className="hidden sm:inline-flex" />}
      <PendingBar label={x.loading} />
    </div>
  );
}

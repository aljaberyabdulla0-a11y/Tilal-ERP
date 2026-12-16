"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n } from "@/lib/i18n/client";
import { PendingBar } from "@/components/ai-center/pending-nav";
import { aiText } from "@/lib/ai-center-i18n";

// تنقّل مركز الذكاء — نفس شكل شريط التسويق (mkt-nav)، بطبقة واحدة: أربع
// شاشات لا تحتاج مجموعات.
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
    <div className="relative flex items-center gap-3 border-b border-line bg-surface pe-4 sm:pe-6 print:hidden">
      <nav aria-label={x.navLabel} className="scrollbar-hide flex min-w-0 flex-1 gap-1 overflow-x-auto ps-4 sm:ps-6">
        {tabs.map((t) => {
          const on = t.href === B ? pathname === B : pathname.startsWith(t.href);
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={on ? "page" : undefined}
              className={`flex items-center gap-1 whitespace-nowrap border-b-2 px-3 py-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${
                on ? "border-brand-600 font-semibold text-brand-600" : "border-transparent text-gray-500 hover:text-brand-600"
              }`}
            >
              <span aria-hidden="true" className="material-symbols-outlined text-[18px]">{t.icon}</span>
              {t.label}
            </Link>
          );
        })}
      </nav>
      <span className="hidden shrink-0 items-center gap-1 rounded-full bg-surface-sunken px-2.5 py-1 text-xs font-semibold text-ink-secondary sm:inline-flex">
        <span aria-hidden="true" className="material-symbols-outlined text-[15px]">visibility</span>
        {x.readOnly}
      </span>
      <PendingBar label={x.loading} />
    </div>
  );
}

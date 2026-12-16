"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useMemo, useState, useTransition } from "react";

// ============================================================
// تنقّلٌ يُرى فوراً — لمرشّحات مركز الذكاء وفتح المحادثة.
//
// loading.tsx لا يظهر حين يتغيّر ما بعد «؟» في العنوان وحده، فكان النقر
// يمرّ بلا أثرٍ حتى يردّ الخادم. هنا يُعرف الهدف لحظة النقر، فيظهر هيكل
// التحميل في مكانه قبل أي ردّ. القراءة نفسها تبقى على الخادم.
//
// ⚠️ prefetch={false} مقصودة: الجلب المسبق يشغّل الصفحة كاملةً لكل رابطٍ
//    ظاهر (٢٥ محادثة = عشرات الاستعلامات بلا نقرة واحدة).
//
// بلا JavaScript أو بلا <PendingNav> فوقها تبقى روابط ونموذج GET عاديّة.
// ============================================================

/** filter: حبّة تصفية · query: نموذج أو ترقيم · thread: فتح محادثة · back: العودة إلى القائمة */
export type PendingKind = "filter" | "query" | "thread" | "back";

type Nav = { kind: PendingKind | null; href: string | null; go: (href: string, kind: PendingKind) => void };
/** يُصدَّر للاختبار؛ الصفحات تستعمل <PendingNav> */
export const PendingContext = createContext<Nav | null>(null);

export function PendingNav({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [target, setTarget] = useState<{ href: string; kind: PendingKind } | null>(null);
  const go = useCallback((href: string, kind: PendingKind) => {
    setTarget({ href, kind });
    start(() => router.push(href));
  }, [router]);
  const value = useMemo<Nav>(
    () => ({ kind: pending ? target?.kind ?? null : null, href: pending ? target?.href ?? null : null, go }),
    [pending, target, go],
  );
  return <PendingContext.Provider value={value}>{children}</PendingContext.Provider>;
}

/** خطّ التقدّم أعلى القسم — لأي تنقّلٍ جارٍ */
export function PendingBar({ label }: { label: string }) {
  const nav = useContext(PendingContext);
  return (
    <div role="status" className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden">
      {nav?.kind && (
        <>
          <span className="sr-only">{label}</span>
          <span aria-hidden="true" className="block h-full w-full animate-pulse bg-brand-500" />
        </>
      )}
    </div>
  );
}

export function PendingLink({ href, kind, active = false, current = "true", className = "", activeClassName = "", idleClassName = "", children }: {
  href: string;
  kind: PendingKind;
  /** المحدَّد الآن؛ وأثناء تنقّلٍ من نوعه يصير المحدَّد هو ما نُقر */
  active?: boolean;
  current?: "true" | "page";
  className?: string;
  activeClassName?: string;
  idleClassName?: string;
  children?: React.ReactNode;
}) {
  const nav = useContext(PendingContext);
  const on = nav?.kind === kind ? nav.href === href : active;
  return (
    <Link
      href={href}
      prefetch={false}
      aria-current={on ? current : undefined}
      className={`${className} ${on ? activeClassName : idleClassName}`}
      onClick={(e) => {
        // فتحٌ في لسان جديد يبقى للمتصفح
        if (!nav || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        nav.go(href, kind);
      }}
    >
      {children}
    </Link>
  );
}

/** نموذج GET: ينتقل داخل التطبيق بدل إعادة تحميل الصفحة كلّها، والحقل الفارغ لا يدخل العنوان */
export function PendingForm({ action, className, children }: { action: string; className?: string; children?: React.ReactNode }) {
  const nav = useContext(PendingContext);
  return (
    <form
      method="get"
      action={action}
      className={className}
      onSubmit={(e) => {
        if (!nav) return;
        e.preventDefault();
        const q = new URLSearchParams();
        new FormData(e.currentTarget).forEach((v, k) => {
          if (typeof v === "string" && v.trim()) q.set(k, v.trim());
        });
        const s = q.toString();
        nav.go(`${action}${s ? `?${s}` : ""}`, "query");
      }}
    >
      {children}
    </form>
  );
}

/** منطقةٌ يحلّ محلّها هيكلُ تحميلٍ، أو يتغيّر ظهورها، حسب نوع التنقّل الجاري */
export function PendingArea({ fallbacks = {}, classes = {}, className = "", children }: {
  fallbacks?: Partial<Record<PendingKind, React.ReactNode>>;
  classes?: Partial<Record<PendingKind, string>>;
  className?: string;
  children?: React.ReactNode;
}) {
  const kind = useContext(PendingContext)?.kind ?? null;
  return <div className={(kind && classes[kind]) ?? className}>{(kind && fallbacks[kind]) ?? children}</div>;
}

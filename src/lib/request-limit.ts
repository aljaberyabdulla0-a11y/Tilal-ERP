import { cache } from "react";

// ============================================================
// حدّ تزامن طلبات القاعدة داخل تحميل صفحةٍ واحد (F1 — 2026-12-15).
//
// لماذا: اللوحة التنفيذية كانت تطلق ~٤٧ طلباً معاً (كل قسمٍ بـ Promise.all
// والأقسام معاً)، وPostgREST على Micro يتّسع لنحو ١٠ اتصالات. فيصطفّ
// الباقي، ويتجاوز بعضه المهلة (57014) أو لا يجد اتصالاً (PGRST003).
// انظر docs/DASHBOARD_CONCURRENCY_AUDIT_2026-12-15.md.
//
// كيف:
//   • getRequestLimitScope: نطاقٌ واحد لكل طلب خادم (React cache) — لا
//     يشترك مستخدمٌ في نطاق غيره.
//   • createClient (lib/supabase/server.ts) يمرّر كل fetch لعميله عبر النطاق.
//     بلا محدِّد في النطاق (الافتراضي لكل الصفحات) يخرج الطلب كما كان تماماً.
//   • limitDbConcurrency(n): صفحةٌ تريد الحدّ تستدعيها أول عرضها (اللوحة
//     وحدها الآن). بعدها كل طلبٍ لهذا التحميل يأخذ خانةً طوال fetch فقط.
//
// الضمانات:
//   • الطلبات ونتائجها لا تتغيّر: نفس fetch بنفس المعاملات؛ يتغيّر وقت البدء فقط.
//   • لا انسداد: الخانة لـ fetch واحد، ولا شيء ينتظر طلباً آخر وهو يحملها.
//   • لا وعد معلّق: الخانة تُحرَّر في finally عند النجاح والفشل والاستثناء
//     المتزامن سواءً، والخطأ يصل إلى مستدعيه كما هو (معالجة الأخطاء القائمة تبقى).
//   • ترتيب الطابور: من جاء أولاً — بترتيب طلب الصفحة (رأسها أولاً).
// ============================================================

export type Limiter = {
  run<T>(task: () => Promise<T>): Promise<T>;
  readonly max: number;
  readonly active: number;
  readonly queued: number;
  readonly peak: number;
};

export function createLimiter(max: number): Limiter {
  if (!Number.isInteger(max) || max < 1) throw new Error(`createLimiter: max must be a positive integer (${max})`);
  let active = 0;
  let peak = 0;
  const queue: (() => void)[] = [];

  const pump = () => {
    while (active < max && queue.length > 0) {
      active++;
      if (active > peak) peak = active;
      queue.shift()!();
    }
  };

  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        queue.push(() => {
          // Promise.resolve().then: استثناءٌ متزامن من task يصير رفضاً ولا يُضيع الخانة
          Promise.resolve()
            .then(task)
            .then(resolve, reject)
            .finally(() => {
              active--;
              pump();
            });
        });
        pump();
      });
    },
    get max() { return max; },
    get active() { return active; },
    get queued() { return queue.length; },
    get peak() { return peak; },
  };
}

export type RequestLimitScope = { limiter: Limiter | null };

// نطاقٌ لكل طلب خادم. خارج العرض (route handlers والإجراءات) لا تُخزّن cache()،
// فكل استدعاءٍ نطاقٌ جديد بلا محدِّد — لا يتأثّر ذلك المسار.
export const getRequestLimitScope = cache((): RequestLimitScope => ({ limiter: null }));

// حدّ هذا التحميل. أول استدعاءٍ يفوز (لا يغيّر استدعاءٌ لاحقٌ الحدّ ولا يُنشئ محدِّداً ثانياً).
export function limitDbConcurrency(max: number): Limiter {
  const scope = getRequestLimitScope();
  if (!scope.limiter) scope.limiter = createLimiter(max);
  return scope.limiter;
}

// fetch عميل Supabase للخادم: عبر المحدِّد إن كان لهذا التحميل واحد، وإلا كما هو.
// globalThis.fetch يُقرأ لحظة الطلب — كما يفعل supabase-js حين لا يُعطى fetch —
// فيبقى fetch الذي يستعمله Next (وسلوكه) هو نفسه.
export function scopedFetch(scope: RequestLimitScope): typeof fetch {
  return (input, init) => {
    const limiter = scope.limiter;
    return limiter ? limiter.run(() => globalThis.fetch(input, init)) : globalThis.fetch(input, init);
  };
}

// حدّ اللوحة (F1): ≤ ٤ طلبات متزامنة لكل تحميل
export const DASHBOARD_DB_CONCURRENCY = 4;

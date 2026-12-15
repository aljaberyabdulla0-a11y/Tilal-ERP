// ============================================================
// استطلاعٌ دوريّ يتوقّف والصفحة مخفيّة (F4 — 2026-12-15).
//
// كان الجرس وعدّاد المحادثات ونافذتها تستطلع كل 20–30 ثانية حتى والتبويب
// في الخلفية — كل تبويب منسيّ يضرب القاعدة بلا قارئ. الآن:
//   • مخفيّة → لا مؤقّت إطلاقاً (البثّ اللحظي Realtime يبقى كما هو).
//   • عادت ظاهرة → إن مرّت دورةٌ كاملة منذ آخر نداء: نداءٌ واحد فوراً
//     (يلتقط ما فات لو انقطع البثّ في الخلفية)، وإلا ننتظر بقية الدورة.
//     لا تراكم: مهما طال الغياب = نداءٌ واحد على الأكثر عند العودة.
//   • كل تبويب يتبع ظهوره هو — تبويبٌ ظاهر يبقى يستطلع وإن خفي غيره.
//
// منطقٌ نقيّ بلا DOM: البيئة تُمرَّر (browserPollerEnv في المتصفح، ووهميةٌ
// في الاختبارات).
// ============================================================

type TimerId = ReturnType<typeof setTimeout>;

export type PollerEnv = {
  isHidden(): boolean;
  now(): number;
  setInterval(fn: () => void, ms: number): TimerId;
  clearInterval(id: TimerId): void;
  setTimeout(fn: () => void, ms: number): TimerId;
  clearTimeout(id: TimerId): void;
  /** يشترك في تغيّر الظهور ويعيد دالة إلغاء الاشتراك */
  onVisibilityChange(cb: () => void): () => void;
};

/**
 * يبدأ الاستطلاع ويعيد دالة الإيقاف (للتنظيف في useEffect).
 * لا ينادي fn عند البدء — النداء الأول يبقى على عاتق المكوّن كما كان.
 */
export function startVisibilityPoller(fn: () => void, ms: number, env: PollerEnv): () => void {
  if (!(ms > 0)) throw new Error(`startVisibilityPoller: ms must be > 0 (${ms})`);

  let lastRun = env.now(); // المكوّن نادى load() للتوّ
  let interval: TimerId | null = null;
  let timeout: TimerId | null = null;
  let stopped = false;

  const tick = () => {
    lastRun = env.now();
    fn();
  };
  const clearTimers = () => {
    if (interval !== null) env.clearInterval(interval);
    if (timeout !== null) env.clearTimeout(timeout);
    interval = timeout = null;
  };
  const resume = () => {
    clearTimers();
    const elapsed = env.now() - lastRun;
    if (elapsed >= ms) {
      tick();
      interval = env.setInterval(tick, ms);
    } else {
      timeout = env.setTimeout(() => {
        timeout = null;
        if (stopped) return;
        tick();
        interval = env.setInterval(tick, ms);
      }, ms - elapsed);
    }
  };
  const onChange = () => {
    if (stopped) return;
    if (env.isHidden()) clearTimers();
    else if (interval === null && timeout === null) resume();
  };

  const unsubscribe = env.onVisibilityChange(onChange);
  if (!env.isHidden()) interval = env.setInterval(tick, ms);

  return () => {
    stopped = true;
    clearTimers();
    unsubscribe();
  };
}

/** بيئة المتصفح الحقيقية — تُستدعى داخل useEffect فقط (لا document على الخادم) */
export function browserPollerEnv(): PollerEnv {
  return {
    isHidden: () => document.visibilityState === "hidden",
    now: () => Date.now(),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    onVisibilityChange: (cb) => {
      document.addEventListener("visibilitychange", cb);
      return () => document.removeEventListener("visibilitychange", cb);
    },
  };
}

import { describe, expect, it } from "vitest";
import { startVisibilityPoller, type PollerEnv } from "./visibility-poller";

// بيئة وهمية: ساعة يدوية، مؤقّتات، وظهور تبويب
function fakeTab(hidden = false) {
  let now = 0, nextId = 1;
  const timers = new Map<number, { at: number; every: number | null; fn: () => void }>();
  const listeners = new Set<() => void>();
  const env: PollerEnv = {
    isHidden: () => hidden,
    now: () => now,
    setInterval: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, every: ms, fn }); return id as never; },
    clearInterval: (id) => { timers.delete(id as unknown as number); },
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: now + ms, every: null, fn }); return id as never; },
    clearTimeout: (id) => { timers.delete(id as unknown as number); },
    onVisibilityChange: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
  };
  return {
    env,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        let next: [number, { at: number; every: number | null; fn: () => void }] | null = null;
        for (const e of Array.from(timers)) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
        if (!next) break;
        const [id, t] = next;
        now = t.at;
        if (t.every) t.at += t.every; else timers.delete(id);
        t.fn();
      }
      now = end;
    },
    setHidden(h: boolean) { hidden = h; listeners.forEach((l) => l()); },
    timers: () => timers.size,
    listeners: () => listeners.size,
  };
}

describe("startVisibilityPoller (F4)", () => {
  it("ظاهرة: كل دورة نداء، ولا نداء عند البدء (المكوّن ينادي أولاً)", () => {
    const tab = fakeTab();
    let n = 0;
    startVisibilityPoller(() => n++, 30_000, tab.env);
    expect(n).toBe(0);
    tab.advance(90_000);
    expect(n).toBe(3);
  });

  it("مخفيّة: لا مؤقّت ولا نداء مهما طالت", () => {
    const tab = fakeTab();
    let n = 0;
    startVisibilityPoller(() => n++, 30_000, tab.env);
    tab.advance(10_000);
    tab.setHidden(true);
    expect(tab.timers()).toBe(0);
    tab.advance(60 * 60_000); // ساعة في الخلفية
    expect(n).toBe(0);
  });

  it("عودة بعد غيابٍ طويل: نداءٌ واحد فوراً لا تراكم، ثم الإيقاع المعتاد", () => {
    const tab = fakeTab();
    let n = 0;
    startVisibilityPoller(() => n++, 30_000, tab.env);
    tab.setHidden(true);
    tab.advance(10 * 60_000); // ٢٠ دورة فائتة
    tab.setHidden(false);
    expect(n).toBe(1);
    tab.advance(29_999);
    expect(n).toBe(1);
    tab.advance(1);
    expect(n).toBe(2);
  });

  it("عودة بعد غيابٍ قصير: لا نداء فوري، بل بقية الدورة", () => {
    const tab = fakeTab();
    let n = 0;
    startVisibilityPoller(() => n++, 30_000, tab.env);
    tab.advance(5_000);
    tab.setHidden(true);
    tab.advance(10_000);
    tab.setHidden(false); // مرّت ١٥ ثانية منذ آخر نداء
    expect(n).toBe(0);
    tab.advance(14_999);
    expect(n).toBe(0);
    tab.advance(1);
    expect(n).toBe(1);
    tab.advance(30_000);
    expect(n).toBe(2);
  });

  it("تبديلٌ سريع متكرّر لا يراكم مؤقّتات ولا نداءات", () => {
    const tab = fakeTab();
    let n = 0;
    startVisibilityPoller(() => n++, 30_000, tab.env);
    for (let i = 0; i < 50; i++) { tab.setHidden(true); tab.advance(100); tab.setHidden(false); tab.advance(100); }
    expect(tab.timers()).toBe(1);
    expect(n).toBe(0); // ١٠ ثوانٍ فقط مضت
    tab.setHidden(false); // حدث ظهور مكرّر وهي ظاهرة
    expect(tab.timers()).toBe(1);
  });

  it("تبدأ مخفيّة: لا شيء حتى تظهر", () => {
    const tab = fakeTab(true);
    let n = 0;
    startVisibilityPoller(() => n++, 20_000, tab.env);
    expect(tab.timers()).toBe(0);
    tab.advance(100_000);
    expect(n).toBe(0);
    tab.setHidden(false);
    expect(n).toBe(1); // مرّت أكثر من دورة منذ نداء المكوّن الأول
  });

  it("الإيقاف ينظّف كل شيء: لا مؤقّت ولا مستمع ولا نداء بعده", () => {
    const tab = fakeTab();
    let n = 0;
    const stop = startVisibilityPoller(() => n++, 30_000, tab.env);
    tab.advance(5_000);
    tab.setHidden(true);
    tab.setHidden(false); // مؤقّت بقية الدورة قائم
    stop();
    expect(tab.timers()).toBe(0);
    expect(tab.listeners()).toBe(0);
    tab.advance(120_000);
    tab.setHidden(false);
    expect(n).toBe(0);
  });

  it("تبويبان: كلٌّ يتبع ظهوره هو", () => {
    const a = fakeTab(), b = fakeTab();
    let na = 0, nb = 0;
    startVisibilityPoller(() => na++, 30_000, a.env);
    startVisibilityPoller(() => nb++, 30_000, b.env);
    b.setHidden(true);
    a.advance(120_000);
    b.advance(120_000);
    expect(na).toBe(4);
    expect(nb).toBe(0);
  });

  it("يرفض دورةً غير موجبة", () => {
    expect(() => startVisibilityPoller(() => {}, 0, fakeTab().env)).toThrow();
  });
});

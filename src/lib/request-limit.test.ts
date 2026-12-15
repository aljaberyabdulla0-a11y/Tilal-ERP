import { describe, expect, it, vi } from "vitest";

// React 18.3 خارج Next لا يصدّر cache — بديلٌ بلا تذكّر يكفي هنا
vi.mock("react", () => ({ cache: <T,>(fn: T) => fn }));

import { createLimiter, scopedFetch, type RequestLimitScope } from "./request-limit";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("createLimiter (F1)", () => {
  it("يرفض حدّاً غير صحيح", () => {
    for (const bad of [0, -1, 1.5, NaN]) expect(() => createLimiter(bad)).toThrow();
  });

  it("لا يتجاوز الحدّ، ويحفظ النتائج وترتيبها", async () => {
    const lim = createLimiter(4);
    let active = 0, peak = 0;
    const tasks = Array.from({ length: 50 }, (_, i) => async () => {
      active++; peak = Math.max(peak, active);
      await sleep(1 + ((i * 7) % 5));
      active--;
      return i * 2;
    });
    const out = await Promise.all(tasks.map((t) => lim.run(t)));
    expect(out).toEqual(Array.from({ length: 50 }, (_, i) => i * 2));
    expect(peak).toBe(4);
    expect(lim.peak).toBe(4);
    expect(lim.active).toBe(0);
    expect(lim.queued).toBe(0);
  });

  it("يبدأ بترتيب الوصول (FIFO)", async () => {
    const lim = createLimiter(2);
    const started: number[] = [];
    await Promise.all(Array.from({ length: 8 }, (_, i) => lim.run(async () => { started.push(i); await sleep(2); })));
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("الرفض يُمرَّر كما هو ويحرّر الخانة", async () => {
    const lim = createLimiter(1);
    const err = new Error("boom");
    await expect(lim.run(async () => { throw err; })).rejects.toBe(err);
    await expect(lim.run(async () => "after")).resolves.toBe("after");
    expect(lim.active).toBe(0);
  });

  it("رميٌ متزامن داخل المهمة = رفض، لا تعليق", async () => {
    const lim = createLimiter(1);
    await expect(lim.run((() => { throw new Error("sync"); }) as () => Promise<never>)).rejects.toThrow("sync");
    await expect(lim.run(async () => 1)).resolves.toBe(1);
  });

  it("مهمّة معلّقة لا تعلّق الخانات الأخرى", async () => {
    const lim = createLimiter(2);
    lim.run(() => new Promise(() => {})); // لا تنتهي أبداً
    const out = await Promise.all([1, 2, 3].map((i) => lim.run(async () => i)));
    expect(out).toEqual([1, 2, 3]);
  });

  it("حدّان مستقلّان لا يتشاركان خانات (لا قفل عام)", async () => {
    const a = createLimiter(1), b = createLimiter(1);
    let release!: () => void;
    const hold = a.run(() => new Promise<void>((r) => (release = r)));
    await expect(b.run(async () => "b free")).resolves.toBe("b free");
    release();
    await hold;
  });
});

describe("scopedFetch (F1)", () => {
  it("بلا حدّ مفعّل: fetch كما هو، بنفس المُعطيات", async () => {
    const spy = vi.fn(async () => new Response("ok"));
    vi.stubGlobal("fetch", spy);
    const scope: RequestLimitScope = { limiter: null };
    const init = { method: "POST", body: "x" };
    await scopedFetch(scope)("http://a/b", init);
    expect(spy).toHaveBeenCalledWith("http://a/b", init);
    vi.unstubAllGlobals();
  });

  it("الحدّ يُقرأ عند كل طلب: تفعيله بعد إنشاء العميل يسري على ما يليه", async () => {
    let active = 0, peak = 0;
    vi.stubGlobal("fetch", async () => { active++; peak = Math.max(peak, active); await sleep(3); active--; return new Response("ok"); });
    const scope: RequestLimitScope = { limiter: null };
    const f = scopedFetch(scope); // العميل أُنشئ قبل التفعيل
    scope.limiter = createLimiter(3);
    await Promise.all(Array.from({ length: 20 }, () => f("http://a")));
    expect(peak).toBe(3);
    vi.unstubAllGlobals();
  });

  it("خطأ الشبكة يُمرَّر ويحرّر الخانة", async () => {
    vi.stubGlobal("fetch", async () => { throw new TypeError("fetch failed"); });
    const scope: RequestLimitScope = { limiter: createLimiter(1) };
    const f = scopedFetch(scope);
    await expect(f("http://a")).rejects.toThrow("fetch failed");
    await expect(f("http://a")).rejects.toThrow("fetch failed");
    expect(scope.limiter!.active).toBe(0);
    vi.unstubAllGlobals();
  });
});

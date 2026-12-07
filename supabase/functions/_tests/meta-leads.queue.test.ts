// ============================================================
// meta-leads — الطابور الدائم (crm_lead_intake): جدول إعادة المحاولة، الاستنفاد، الأخطاء الدائمة،
// وتزامن أكثر من Worker على الليد نفسه (ويبهوك + نسخة موجَّهة + المجدول + الكنس).
// بلا شبكة: Graph محاكى، والقاعدة وهمية بقيودها الفريدة الحقيقية؛ كل عملية فيها ذرّية كما في Postgres.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV, GRAPH, MetaState, freshDb, cronRequest, signed, leadgenEvent, lead, intake } from "./meta-graph-mock";
import type { FakeDb, Row } from "./fake-supabase";

type Handler = (req: Request) => Promise<Response>;
const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
let handler: Handler;
let db: FakeDb;
let conversions: () => number;
let meta: MetaState;

function install(opts?: Parameters<typeof freshDb>[0]) {
  ({ db, conversions } = freshDb(opts));
  g.__fakeSupabase = db;
}
const cron = async () => (await (await handler(cronRequest())).json()) as { retried: number; swept: number; errors: string[] };
const row = (): Row => intake(db)[0];
const leadFetches = (id: string) => meta.calls.filter((u) => u.startsWith(`${GRAPH}/${id}?`));
const minutesUntil = (iso: unknown) => Math.round((new Date(String(iso)).getTime() - Date.now()) / 60_000);
const makeDue = () => { row().next_retry_at = new Date(Date.now() - 1000).toISOString(); };

/** صفّ في الطابور كما يكتبه social-agent قبل أن يردّ على Meta */
const queued = (id: string, extra: Row = {}) => db.insertRow("crm_lead_intake", {
  provider: "meta", external_id: id, status: "بانتظار الجلب", attempts: 0, next_retry_at: null,
  raw: { webhook: { leadgen_id: id, page_id: "1000000001", form_id: "F1" }, routed_by: "social-agent" }, ...extra,
}).row!;

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  await import("../meta-leads/index.ts");
});
beforeEach(() => {
  install();
  meta = new MetaState();
  meta.forms = [];                                  // الكنس يُختبر صراحةً حيث يلزم
  vi.stubGlobal("fetch", vi.fn(meta.fetch));
});
afterEach(() => vi.unstubAllGlobals());

// ============================================================
describe("جدول إعادة المحاولة", () => {
  it("بالإعداد 9: التأجيلات 1، 5، 15، 30، 60، 120، 240، 480 دقيقة، ثم حالة توقّف واضحة دون حذف البيانات", async () => {
    install({ settings: { lead_intake_max_attempts: 9 } });
    meta.leadForbidden = true;
    await handler(signed(leadgenEvent("Q1")));
    const delays = [minutesUntil(row().next_retry_at)];
    for (let i = 0; i < 8; i++) {                                  // المحاولات 2…9
      makeDue();
      await cron();
      if (row().next_retry_at) delays.push(minutesUntil(row().next_retry_at));
    }
    expect(delays).toEqual([1, 5, 15, 30, 60, 120, 240, 480]);
    expect(row()).toMatchObject({ status: "خطأ", attempts: 9, next_retry_at: null, phone: null });
    expect(String(row().last_error)).toMatch(/^توقّفت إعادة المحاولة \(9\/9 محاولات\): Meta 403/);
    expect(row().raw).toMatchObject({ webhook: { leadgen_id: "Q1", form_id: "F1" } });   // البيانات باقية
    expect(leadFetches("Q1")).toHaveLength(9);

    // متوقّف: لا المجدول ولا إعادة Meta للحدث تعيده
    await cron();
    await handler(signed(leadgenEvent("Q1")));
    expect(leadFetches("Q1")).toHaveLength(9);
    expect(intake(db)).toHaveLength(1);
  });

  it("بإعداد الإنتاج الحالي (6): 1، 5، 15، 30، 60 ثم توقّف عند المحاولة السادسة", async () => {
    meta.leadForbidden = true;
    await handler(signed(leadgenEvent("Q2")));
    const delays = [minutesUntil(row().next_retry_at)];
    for (let i = 0; i < 5; i++) {                                  // المحاولات 2…6
      makeDue();
      await cron();
      if (row().next_retry_at) delays.push(minutesUntil(row().next_retry_at));
    }
    expect(delays).toEqual([1, 5, 15, 30, 60]);
    expect(row()).toMatchObject({ attempts: 6, next_retry_at: null });
    expect(String(row().last_error)).toContain("(6/6 محاولات)");
  });

  it("خطأ دائم (ليد غير موجود، code 100) ⇒ توقّف فوري بلا تكرار", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      meta.calls.push(String(u));
      return new Response(JSON.stringify({ error: { message: "Unsupported get request. Object with ID 'Q3' does not exist", code: 100 } }), { status: 400 });
    }));
    await handler(signed(leadgenEvent("Q3")));
    expect(row()).toMatchObject({ status: "خطأ", attempts: 1, next_retry_at: null });
    expect(String(row().last_error)).toMatch(/^توقّفت إعادة المحاولة \(خطأ لا يُصلحه التكرار\): Meta 400/);
    await cron();
    expect(leadFetches("Q3")).toHaveLength(1);
  });

  it("خطأ مؤقّت (انقطاع شبكة، 500، 429) ⇒ يُعاد ثم ينجح بتحويل واحد", async () => {
    meta.leads.set("Q4", lead("Q4", "07701234567"));
    const transient = [
      () => { throw new TypeError("network down"); },
      () => new Response(JSON.stringify({ error: { message: "Service temporarily unavailable", code: 2 } }), { status: 500 }),
      () => new Response(JSON.stringify({ error: { message: "rate limit", code: 4 } }), { status: 429 }),
    ];
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      const next = String(u).startsWith(`${GRAPH}/Q4?`) ? transient.shift() : undefined;
      if (next) { meta.calls.push(String(u)); return next(); }
      return meta.fetch(u);
    }));
    await handler(signed(leadgenEvent("Q4")));
    expect(String(row().last_error)).toContain("تعذّر الاتصال (network down)");
    for (const expected of ["Meta 500", "Meta 429"]) {
      makeDue();
      await cron();
      expect(String(row().last_error)).toContain(expected);
      expect(row().next_retry_at).not.toBeNull();
    }
    makeDue();
    await cron();
    expect(row()).toMatchObject({ status: "مُحوَّل", attempts: 4, last_error: null });
    expect(conversions()).toBe(1);
  });

  it("ليد توقّف (استنفد محاولاته لأن الرمز بلا leads_retrieval) ⇒ أول كنس ناجح بعد إصلاح الرمز يحوّله دون تدخّل", async () => {
    meta.leadForbidden = true;
    meta.formsForbidden = true;
    meta.leads.set("Q6", lead("Q6", "07701234567"));
    await handler(signed(leadgenEvent("Q6")));
    Object.assign(row(), { attempts: 6, next_retry_at: null });             // متوقّف
    meta.forms = ["F1"];
    await cron();                                                            // الرمز ما زال ناقصاً: لا شيء
    expect(row().status).toBe("خطأ");
    meta.leadForbidden = false;                                              // المالك حفظ رمزاً بالصلاحيات
    meta.formsForbidden = false;
    db.rows("mkt_event_errors").forEach((e) => { e.at = new Date(Date.now() - 56 * 60_000).toISOString(); });   // مرّت ساعة
    await cron();
    expect(row()).toMatchObject({ status: "مُحوَّل", phone: "07701234567" });
    expect(conversions()).toBe(1);
  });

  it("«إعادة المعالجة» من الواجهة (attempts = 0, next_retry_at = now) تعيد تشغيل صفّ متوقّف", async () => {
    meta.leadForbidden = true;
    await handler(signed(leadgenEvent("Q5")));
    Object.assign(row(), { attempts: 6, next_retry_at: null });             // متوقّف
    meta.leadForbidden = false;
    meta.leads.set("Q5", lead("Q5", "07701234567"));
    expect((await cron()).retried).toBe(0);
    Object.assign(row(), { attempts: 0, next_retry_at: new Date().toISOString() });   // ما يفعله زرّ 218
    expect((await cron()).retried).toBe(1);
    expect(row().status).toBe("مُحوَّل");
  });
});

// ============================================================
describe("تزامن أكثر من Worker", () => {
  /** Graph بطيء قليلاً حتى تتداخل الطلبات فعلاً */
  const slowGraph = () => vi.stubGlobal("fetch", vi.fn(async (u: string) => {
    await new Promise((r) => setTimeout(r, 20));
    return meta.fetch(u);
  }));

  it("صفّ في الطابور + ويبهوك + المجدول في اللحظة نفسها ⇒ جلب واحد من Graph وتحويل واحد", async () => {
    meta.leads.set("C1", lead("C1", "07701234567"));
    queued("C1");
    slowGraph();
    await Promise.all([handler(signed(leadgenEvent("C1"))), handler(cronRequest()), handler(signed(leadgenEvent("C1")))]);
    expect(leadFetches("C1")).toHaveLength(1);
    expect(conversions()).toBe(1);
    expect(intake(db)).toHaveLength(1);
    expect(row()).toMatchObject({ status: "مُحوَّل", attempts: 1 });
  });

  it("الكنس (البيانات معه) يحوّل أثناء جلب الويبهوك ⇒ الانتقال المشروط يمنع التحويل الثاني", async () => {
    meta.forms = ["F1"];
    meta.leads.set("C2", lead("C2", "07701234567"));
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      if (String(u).startsWith(`${GRAPH}/C2?`)) await gate;                // الويبهوك حجز الصفّ وعلق عند Graph
      return meta.fetch(u);
    }));
    const webhook = handler(signed(leadgenEvent("C2")));
    await new Promise((r) => setTimeout(r, 5));
    expect(row()).toMatchObject({ status: "بانتظار الجلب", attempts: 1 });
    await handler(cronRequest());                                           // الكنس يلتقطه ويحوّله الآن
    expect(row().status).toBe("مُحوَّل");
    release();
    await webhook;                                                          // الويبهوك يكمل ببيانات Graph
    expect(conversions()).toBe(1);
    expect(db.rpcCalls.filter((c) => c.name === "intake_lead")).toHaveLength(1);
    expect(intake(db)).toHaveLength(1);
  });

  it("قراءة قديمة: Worker آخر حجز الصفّ بين قراءة المجدول وحجزه ⇒ حجز المجدول (compare-and-set على attempts) يفشل فلا جلب", async () => {
    meta.leads.set("C6", lead("C6", "07701234567"));
    queued("C6");
    let raced = false;
    db.onSelect = (table, rows) => {
      if (raced || table !== "crm_lead_intake" || !rows.some((r) => r.external_id === "C6")) return;
      raced = true;                                                        // المجدول قرأ attempts = 0 …
      Object.assign(rows.find((r) => r.external_id === "C6")!, {           // … ثم حجزه Worker آخر قبله
        attempts: 1, next_retry_at: new Date(Date.now() + 2 * 60_000).toISOString(),
      });
    };
    expect((await cron()).retried).toBe(0);
    expect(leadFetches("C6")).toHaveLength(0);
    expect(row()).toMatchObject({ status: "بانتظار الجلب", attempts: 1 });
  });

  it("صفّ محجوز لدى Worker يعمل (المهلة لم تنتهِ) ⇒ المجدول يتركه", async () => {
    meta.leads.set("C3", lead("C3", "07701234567"));
    queued("C3", { attempts: 1, next_retry_at: new Date(Date.now() + 2 * 60_000).toISOString() });
    expect((await cron()).retried).toBe(0);
    expect(leadFetches("C3")).toHaveLength(0);
  });

  it("Worker مات بعد الحجز (انتهت المهلة) ⇒ المجدول يستعيد الصفّ ويكمله", async () => {
    meta.leads.set("C4", lead("C4", "07701234567"));
    queued("C4", { attempts: 1, next_retry_at: new Date(Date.now() - 1000).toISOString() });
    expect((await cron()).retried).toBe(1);
    expect(row()).toMatchObject({ status: "مُحوَّل", attempts: 2 });
  });

  it("فشل Worker متأخّر لا يكتب فوق صفّ حوّله غيره", async () => {
    meta.leads.set("C5", lead("C5", "07701234567"));
    queued("C5");
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let first = true;
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      if (first) { first = false; await gate; throw new TypeError("timeout"); }   // الأول يعلق ثم يفشل
      return meta.fetch(u);
    }));
    const slow = handler(cronRequest());
    await new Promise((r) => setTimeout(r, 5));
    row().next_retry_at = new Date(Date.now() - 1000).toISOString();          // كأن المهلة انتهت
    await handler(signed(leadgenEvent("C5")));                                  // Worker ثانٍ يحوّله
    release();
    await slow;
    expect(row()).toMatchObject({ status: "مُحوَّل", last_error: null });
    expect(conversions()).toBe(1);
  });
});

// ============================================================
// meta-leads في المستودع (218 + تسجيل أخطاء المجدول) — المرشّحة للنشر بعد الموافقة
//
// تُشغَّل supabase/functions/meta-leads/index.ts كما هي على قاعدة وهمية بقيودها الفريدة الحقيقية
// ومحاكي Graph. intake_lead محاكى بسلوكه الحقيقي (لا يحوّل صفاً ليس «جديد») — منع التكرار في CRM نفسه
// مثبت باختبارات القاعدة 218b (T1–T14) المطبّقة على الإنتاج.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GRAPH, ENV, PAGE, INTEG, CRON_OK, MetaState, freshDb, cronRequest, signed, leadgenEvent, lead, intake } from "./meta-graph-mock";
import type { FakeDb } from "./fake-supabase";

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
const sweepErrors = () => db.rows("mkt_event_errors").filter((e) => (e.context as { stage?: string } | null)?.stage === "sweep");
const formsCalls = () => meta.calls.filter((u) => u.includes(`/${PAGE}/leadgen_forms`));

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  await import("../meta-leads/index.ts");
});
beforeEach(() => {
  install();
  meta = new MetaState();
  vi.stubGlobal("fetch", vi.fn(meta.fetch));
});
afterEach(() => vi.unstubAllGlobals());

// ============================================================
describe("البوّابة", () => {
  it("GET التحقّق من الاشتراك", async () => {
    expect((await handler(new Request("https://x/?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=7"))).status).toBe(200);
    expect((await handler(new Request("https://x/?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=7"))).status).toBe(403);
  });

  it("المجدول بسرّ صحيح ⇒ 200 (هذا ما يُصلح الـ401 على الإنتاج)", async () => {
    const res = await handler(cronRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ retried: 0, errors: [] });
  });

  it("المجدول بسرّ خاطئ ⇒ 401 forbidden، بلا أي نداء لـGraph", async () => {
    const res = await handler(cronRequest("wrong"));
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("forbidden");
    expect(meta.calls).toHaveLength(0);
  });

  it("POST من Meta بلا توقيع صحيح ⇒ 401 ولا كتابة", async () => {
    const res = await handler(new Request("https://x/", { method: "POST", body: JSON.stringify(leadgenEvent("L0")) }));
    expect(res.status).toBe(401);
    expect(intake(db)).toHaveLength(0);
  });

  it("أحداث غير leadgen أو كائن غير page ⇒ 200 بلا عمل", async () => {
    await handler(signed({ object: "page", entry: [{ id: PAGE, changes: [{ field: "feed", value: {} }] }] }));
    await handler(signed({ object: "instagram", entry: [] }));
    expect(intake(db)).toHaveLength(0);
    expect(meta.calls).toHaveLength(0);
  });
});

// ============================================================
describe("الويبهوك: احفظ أولاً، ثم اجلب، ثم حوّل", () => {
  it("ليد جديد ⇒ صفّ واحد مكتمل الحقول، تحويل واحد إلى CRM", async () => {
    meta.leads.set("L1", lead("L1", "07701234567", { platform: "ig", campaign_id: "C-META", campaign_name: "حملة cmp-0042" }));
    const res = await handler(signed(leadgenEvent("L1")));
    expect(await res.json()).toEqual({ ok: true, handled: 1 });
    const [row] = intake(db);
    expect(intake(db)).toHaveLength(1);
    expect(row).toMatchObject({
      external_id: "L1", status: "مُحوَّل", client_id: "client-1", name: "زبون L1", phone: "07701234567",
      channel: "instagram", form_ref: "F1", last_error: null,
      raw: { utm: { utm_source: "instagram", utm_medium: "paid_social", utm_campaign: "cmp-0042" },
             meta: { form_id: "F1", campaign_id: "C-META", page_id: PAGE }, extra: { city: "بغداد" },
             webhook: expect.objectContaining({ leadgen_id: "L1" }) },
    });
    expect(conversions()).toBe(1);
  });

  it("Meta يعيد الحدث نفسه ⇒ لا صفّ ثانٍ، لا جلب ثانٍ، لا تحويل ثانٍ", async () => {
    meta.leads.set("L1", lead("L1", "07701234567"));
    await handler(signed(leadgenEvent("L1")));
    await handler(signed(leadgenEvent("L1")));
    expect(intake(db)).toHaveLength(1);
    expect(meta.calls.filter((u) => u.startsWith(`${GRAPH}/L1?`))).toHaveLength(1);
    expect(conversions()).toBe(1);
  });

  it("Graph 403 (رمز الإنتاج الحالي بلا leads_retrieval) ⇒ الصفّ يبقى «خطأ» ظاهراً مع موعد إعادة، و200 لـMeta", async () => {
    meta.leads.set("L3", lead("L3", "07701234567"));
    meta.leadForbidden = true;
    const t0 = Date.now();
    const res = await handler(signed(leadgenEvent("L3")));
    expect(res.status).toBe(200);
    const [row] = intake(db);
    expect(row).toMatchObject({ status: "خطأ", attempts: 1, phone: null });
    expect(String(row.last_error)).toContain("Meta 403: (#200) Requires leads_retrieval permission");
    const retryAt = new Date(String(row.next_retry_at)).getTime();
    // تغيير مقصود (فرع fix/meta-leadgen-routing): الجدول 1، 5، 15، 30، 60، 120، 240، 480 دقيقة — كان 5، 10، 20…
    expect(retryAt - t0).toBeGreaterThanOrEqual(60_000 - 1000);
    expect(retryAt - t0).toBeLessThan(2 * 60_000);
    expect(conversions()).toBe(0);
  });

  it("بلا تكامل Meta فعّال، أو تكامل بلا رمز ⇒ «خطأ» بسبب واضح", async () => {
    install({ withIntegration: false });
    await handler(signed(leadgenEvent("L4")));
    expect(String(intake(db)[0].last_error)).toContain("لا تكامل Meta فعّال");
    install({ withToken: false });
    await handler(signed(leadgenEvent("L5")));
    expect(String(intake(db)[0].last_error)).toContain("بلا مفتاح");
  });

  it("ربط الحملة: الإعلان المعروف في mkt_ad_objects يعطي رمز حملة تلال", async () => {
    db.seed("mkt_ad_objects", [{ id: "ad-obj-1", level: "إعلان", external_id: "AD9", campaign_id: "camp-1" }]);
    db.seed("crm_campaigns", [{ id: "camp-1", code: "cmp-0007" }]);
    meta.leads.set("L6", lead("L6", "07701234567", { ad_id: "AD9" }));
    await handler(signed(leadgenEvent("L6", { ad_id: "AD9" })));
    expect(intake(db)[0]).toMatchObject({ ad_ref: "AD9", raw: { utm: { utm_campaign: "cmp-0007", utm_content: "ad-AD9" }, mkt: { ad_object_id: "ad-obj-1" } } });
  });
});

// ============================================================
describe("إعادة المحاولة (المجدول كل ١٥ دقيقة)", () => {
  beforeEach(() => { meta.forms = []; });                        // الكنس يُختبر وحده أدناه — هنا إعادة المحاولة فقط

  it("قبل موعدها لا تُعاد؛ بعده وعند نجاح Graph ⇒ تحويل واحد", async () => {
    meta.leads.set("L7", lead("L7", "07701234567"));
    meta.leadForbidden = true;
    await handler(signed(leadgenEvent("L7")));
    meta.leadForbidden = false;
    expect((await cron()).retried).toBe(0);                     // next_retry_at في المستقبل
    intake(db)[0].next_retry_at = new Date(Date.now() - 1000).toISOString();
    expect((await cron()).retried).toBe(1);
    expect(intake(db)[0]).toMatchObject({ status: "مُحوَّل", last_error: null });
    expect(conversions()).toBe(1);
  });

  it("المحاولات المستنفدة (lead_intake_max_attempts = 6) لا تُعاد", async () => {
    meta.leadForbidden = true;
    await handler(signed(leadgenEvent("L8")));
    Object.assign(intake(db)[0], { attempts: 6, next_retry_at: new Date(Date.now() - 1000).toISOString() });
    expect((await cron()).retried).toBe(0);
  });

  it("فشل غير متوقَّع في إعادة المحاولة ⇒ سطر في mkt_event_errors (stage=retry)", async () => {
    const from = db.from.bind(db);
    db.from = ((t: string) => { if (t === "crm_lead_intake") throw new Error("db unreachable"); return from(t); }) as typeof db.from;
    const r = await cron();
    db.from = from;
    expect(r.errors).toContain("db unreachable");
    expect(db.rows("mkt_event_errors")).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "meta-leads", message: "إعادة المحاولة: db unreachable", context: { stage: "retry" } }),
    ]));
  });
});

// ============================================================
describe("الكنس الساعي (ما لم يصل بالويبهوك)", () => {
  it("حالة الإنتاج اليوم — رمز بلا pages_manage_ads ⇒ الخطأ يُسجَّل، lead_sweep_at لا يتقدّم، ولا يُعاد قبل ساعة", async () => {
    meta.formsForbidden = true;
    const res1 = await handler(cronRequest());
    expect(res1.status).toBe(500);                               // الفشل ظاهر في net._http_response، لا 200 يخفيه
    const r1 = (await res1.json()) as { errors: string[] };
    expect(r1.errors.join()).toContain("Requires pages_manage_ads");
    expect(sweepErrors()).toEqual([expect.objectContaining({
      source: "meta-leads", message: expect.stringContaining("كنس النماذج: Meta 403"),
      context: { stage: "sweep", integration: INTEG, page_id: PAGE },
    })]);
    expect(db.rows("mkt_integrations")[0].lead_sweep_at).toBeNull();
    await cron();                                                // بعد ١٥ دقيقة: لا نداء جديد لـGraph
    expect(formsCalls()).toHaveLength(1);
    expect(sweepErrors()).toHaveLength(1);
    sweepErrors()[0].at = new Date(Date.now() - 56 * 60_000).toISOString();   // مرّت ساعة
    await cron();
    expect(formsCalls()).toHaveLength(2);
  });

  it("بالصلاحيات الصحيحة ⇒ يلتقط الفائت فقط، يتجاهل المحوَّل، ويقدّم lead_sweep_at", async () => {
    meta.leads.set("L10", lead("L10", "07701234567"));
    await handler(signed(leadgenEvent("L10")));                  // وصل بالويبهوك وتحوّل
    meta.leads.set("L11", lead("L11", "07801234567"));         // لم يصل بالويبهوك
    const t0 = Date.now();
    const r = await cron();
    expect(r).toMatchObject({ swept: 1, errors: [] });
    expect(intake(db).map((x) => [x.external_id, x.status])).toEqual([["L10", "مُحوَّل"], ["L11", "مُحوَّل"]]);
    expect(conversions()).toBe(2);
    expect(new Date(String(db.rows("mkt_integrations")[0].lead_sweep_at)).getTime()).toBeGreaterThanOrEqual(t0 - 5);
    // نافذة الكنس الأول: ٣ أيام إلى الوراء
    const first = decodeURIComponent(meta.calls.find((u) => u.includes("/F1/leads"))!);
    const since = Number(first.match(/"value":(\d+)/)![1]);
    expect(Math.abs(since - Math.floor((t0 - 3 * 86400_000) / 1000))).toBeLessThan(5);
  });

  it("كنس ناجح ⇒ المجدول يأخذ 200", async () => {
    meta.leads.set("L12", lead("L12", "07701234599"));
    const res = await handler(cronRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ swept: 1, errors: [] });
  });

  it("Graph لا يردّ على قائمة النماذج ⇒ مهلة: خطأ كنس مسجَّل، 500، lead_sweep_at لا يتقدّم", async () => {
    meta.formsHang = true;
    const res = await handler(cronRequest());
    expect(res.status).toBe(500);
    expect(((await res.json()) as { errors: string[] }).errors.join()).toContain("تعذّر الاتصال");
    expect(sweepErrors()).toEqual([expect.objectContaining({
      message: expect.stringContaining("كنس النماذج: Meta: تعذّر الاتصال"),
      context: { stage: "sweep", integration: INTEG, page_id: PAGE },
    })]);
    expect(db.rows("mkt_integrations")[0].lead_sweep_at).toBeNull();
  });

  it("كل نداءات Graph في الكنس تحمل مهلة (AbortSignal)", async () => {
    meta.leads.set("L13", lead("L13", "07701234598"));
    await cron();
    const sweepIdx = meta.calls.map((u, i) => [u, i] as const).filter(([u]) => u.includes("/leadgen_forms") || u.includes("/leads?"));
    expect(sweepIdx.length).toBeGreaterThanOrEqual(2);
    expect(sweepIdx.every(([, i]) => meta.signals[i])).toBe(true);
  });

  it("ليد علق «خطأ» من الويبهوك ثم التقطه الكنس ⇒ تحويل واحد؛ ثم إعادة Meta للحدث لا تحوّل ثانية", async () => {
    meta.leads.set("L12", lead("L12", "07701234567"));
    meta.leadForbidden = true;
    await handler(signed(leadgenEvent("L12")));                  // الجلب الفردي ممنوع ⇒ «خطأ»
    meta.leadForbidden = false;
    await cron();                                                // الكنس يحمل البيانات معه (prefetched)
    expect(intake(db)).toHaveLength(1);
    expect(intake(db)[0].status).toBe("مُحوَّل");
    await handler(signed(leadgenEvent("L12")));
    expect(intake(db)).toHaveLength(1);
    expect(conversions()).toBe(1);
  });

  it("رقم موجود مسبقاً في CRM: intake_lead يربطه بالعميل القائم (المنطق في القاعدة)؛ الدالّة تنادي التحويل مرة واحدة لكل ليد", async () => {
    meta.leads.set("L13", lead("L13", "07701234567"));
    meta.leads.set("L14", lead("L14", "07701234567"));         // الشخص نفسه عبر نموذجين
    await cron();
    const calls = db.rpcCalls.filter((c) => c.name === "intake_lead").map((c) => c.args.p_intake_id);
    expect(new Set(calls).size).toBe(calls.length);              // لا نداء مكرّر لصفّ واحد
    expect(intake(db)).toHaveLength(2);                          // صفّان في السجلّ — دمجهما بالهاتف مسؤولية intake_lead (218b)
  });
});

// ============================================================
// توجيه ليدات النماذج (leadgen) عبر social-agent — رابط Page الوحيد في Meta.
//
// الدالّتان تُشغَّلان كما هما على القاعدة الوهمية نفسها:
//   social-agent يحفظ الحدث في الطابور (crm_lead_intake) قبل 200 ثم يمرّر الجسم بتوقيع Meta نفسه
//   ──► meta-leads (يتحقّق من التوقيع، يجلب من Graph المحاكى، يحوّل عبر intake_lead).
// لا شبكة ولا قاعدة حقيقية؛ لا نداء لـMeta ولا لـClaude.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV as META_ENV, GRAPH, PAGE, MetaState, freshDb, signed, leadgenEvent, lead, intake, cronRequest } from "./meta-graph-mock";
import type { FakeDb, Row } from "./fake-supabase";

type Handler = (req: Request) => Promise<Response>;
const g = globalThis as unknown as {
  Deno: unknown; __fakeSupabase?: FakeDb; EdgeRuntime?: { waitUntil(p: Promise<unknown>): void };
};
const ENV: Record<string, string> = { ...META_ENV, ANTHROPIC_API_KEY: "test-anthropic-key" };
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const ROUTE = `${ENV.SUPABASE_URL}/functions/v1/meta-leads`;
const CUSTOMER = "9000000009";

let socialAgent: Handler;
let metaLeads: Handler;
let db: FakeDb;
let conversions: () => number;
let meta: MetaState;
let routeMode: "ok" | "down" | "500";
let routeGate: Promise<void> | null;
let routed: number;
let claude: number;
let sends: number;

const rows = (t: string): Row[] => db.rows(t);
const errors = (stage: string) => rows("mkt_event_errors").filter((e) => (e.context as { stage?: string } | null)?.stage === stage);
const textMsg = (mid: string, text: string) =>
  ({ sender: { id: CUSTOMER }, recipient: { id: PAGE }, timestamp: 1, message: { mid, text } });
/** دفعة واحدة من Meta: رسالة ماسنجر + ليد نموذج (Meta قد يجمع حقول الكائن نفسه) */
const mixed = (mid: string, leadId: string) => ({
  object: "page",
  entry: [
    { id: PAGE, time: 1, messaging: [textMsg(mid, "عندي سؤال عن الأسعار")] },
    { id: PAGE, time: 1, changes: [{ field: "leadgen", value: { leadgen_id: leadId, page_id: PAGE, form_id: "F1", created_time: 1765000000 } }] },
  ],
});
const toSocialAgent = (body: unknown) => signed(body, "https://fake.supabase/functions/v1/social-agent");

/** يشغّل الطلب ويدفع مؤقّتات social-agent (انتظار ٤ ث للتجميع) حتى ينتهي */
async function call(req: Request): Promise<Response> {
  let done = false;
  let res: Response | undefined;
  let err: unknown;
  socialAgent(req).then((r) => { res = r; done = true; }, (e) => { err = e; done = true; });
  for (let i = 0; i < 400 && !done; i++) {
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => setImmediate(r));
  }
  if (err) throw err;
  if (!done) throw new Error("handler did not finish");
  return res!;
}

function setup() {
  ({ db, conversions } = freshDb());
  db.seed("social_agent_pages", [{
    page_id: PAGE, ig_account_id: "2000000002", brand_name: "تلال العقارية", persona: null, project_ids: null,
    default_project_id: null, integration_id: "11111111-1111-4111-8111-111111111111", assign_to: null, is_active: true,
  }]);
  db.seed("social_agent_settings", [{ key: "enabled", value: true }, { key: "model", value: "claude-sonnet-5-5" }, { key: "max_history", value: 20 }]);
  db.seed("projects", [{ id: "p1", name: "لاماك", status: "نشط" }]);
  g.__fakeSupabase = db;
}

beforeAll(async () => {
  let target: "sa" | "ml" = "sa";
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { if (target === "sa") socialAgent = h; else metaLeads = h; } };
  await import("../social-agent/index.ts");
  target = "ml";
  await import("../meta-leads/index.ts");
  expect(typeof socialAgent).toBe("function");
  expect(typeof metaLeads).toBe("function");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  setup();
  meta = new MetaState();
  meta.forms = [];
  routeMode = "ok";
  routeGate = null;
  routed = claude = sends = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === ROUTE) {
      routed++;
      if (routeGate) await routeGate;
      if (routeMode === "down") throw new TypeError("connection reset");
      if (routeMode === "500") return new Response("boom", { status: 500 });
      return metaLeads(new Request(url, init));
    }
    if (url === ANTHROPIC) {
      claude++;
      return new Response(JSON.stringify({ content: [{ type: "text", text: "هلا بيك" }], stop_reason: "end_turn", usage: {} }), { status: 200 });
    }
    if (url === `${GRAPH}/${PAGE}/messages`) { sends++; return new Response(JSON.stringify({ message_id: "m" }), { status: 200 }); }
    if (url.startsWith(`${GRAPH}/${CUSTOMER}?`)) return new Response(JSON.stringify({ first_name: "أحمد" }), { status: 200 });
    return meta.fetch(url);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  delete g.EdgeRuntime;
});

// ============================================================
describe("استقبال Lead Event في social-agent", () => {
  it("الحدث يُخزَّن في الطابور قبل إرجاع 200، ثم يُوجَّه ويُحوَّل مرة واحدة", async () => {
    const background: Promise<unknown>[] = [];
    g.EdgeRuntime = { waitUntil: (p) => { background.push(p); } };     // كما على Supabase: العمل يكمل بعد الردّ
    let release!: () => void;
    routeGate = new Promise((r) => { release = r; });
    meta.leads.set("L1", lead("L1", "07701234567"));

    const res = await socialAgent(toSocialAgent(leadgenEvent("L1")));
    expect(res.status).toBe(200);
    // لحظة الردّ على Meta: الصفّ محفوظ، ولم يُجلب شيء من Graph بعد
    expect(intake(db)).toEqual([expect.objectContaining({
      external_id: "L1", status: "بانتظار الجلب", attempts: 0, form_ref: "F1",
      received_at: new Date(1765000000 * 1000).toISOString(),
      raw: expect.objectContaining({ routed_by: "social-agent", webhook: expect.objectContaining({ leadgen_id: "L1", page_id: PAGE }) }),
    })]);
    expect(meta.calls).toHaveLength(0);

    release();
    await Promise.all(background);
    expect(routed).toBe(1);
    expect(intake(db)[0]).toMatchObject({ status: "مُحوَّل", phone: "07701234567", client_id: "client-1" });
    expect(conversions()).toBe(1);
    // ليس رسالة ماسنجر
    expect(rows("social_agent_threads")).toHaveLength(0);
    expect(rows("social_agent_messages")).toHaveLength(0);
    expect([claude, sends]).toEqual([0, 0]);
  });

  it("فشل التخزين الدائم ⇒ 503 بلا توجيه؛ إعادة Meta للحدث بعد عودة القاعدة ⇒ يُحفظ ويُحوَّل", async () => {
    meta.leads.set("L2", lead("L2", "07701234567"));
    const from = db.from.bind(db);
    let dbDown = true;
    db.from = ((t: string) => (dbDown && t === "crm_lead_intake"
      ? { upsert: () => Promise.resolve({ data: null, error: { message: "connection refused" } }) }
      : from(t))) as unknown as typeof db.from;

    const res = await call(toSocialAgent(leadgenEvent("L2")));
    expect(res.status).toBe(503);
    expect(routed).toBe(0);
    expect(intake(db)).toHaveLength(0);
    expect(errors("leadgen_store")).toEqual([expect.objectContaining({
      source: "social-agent", message: "حفظ ليد النموذج: connection refused", context: { stage: "leadgen_store", leadgen_ids: ["L2"] },
    })]);

    dbDown = false;
    const again = await call(toSocialAgent(leadgenEvent("L2")));      // Meta يعيد ما لم يأخذ 200
    expect(again.status).toBe(200);
    expect(intake(db)).toEqual([expect.objectContaining({ external_id: "L2", status: "مُحوَّل" })]);
    expect(conversions()).toBe(1);
  });

  it.each([["down", "connection reset"], ["500", "500"]] as const)(
    "فشل التوجيه (%s) ⇒ 200 لـMeta، الصفّ باقٍ في الطابور والخطأ مسجّل، ودورة meta-leads-retry تكمله",
    async (mode, text) => {
      routeMode = mode;
      meta.leads.set("L3", lead("L3", "07701234567"));
      const res = await call(toSocialAgent(leadgenEvent("L3")));
      expect(res.status).toBe(200);
      expect(intake(db)[0]).toMatchObject({ status: "بانتظار الجلب", attempts: 0, next_retry_at: null });
      expect(errors("leadgen_route")).toEqual([expect.objectContaining({ message: expect.stringContaining(text) })]);

      vi.useRealTimers();
      await metaLeads(cronRequest());                                    // المجدول كل ١٥ دقيقة
      expect(intake(db)[0]).toMatchObject({ status: "مُحوَّل" });
      expect(conversions()).toBe(1);
    },
  );

  it("منع التكرار: الحدث مرتين عبر social-agent + مرة مباشرة إلى meta-leads ⇒ صفّ واحد، جلب واحد، تحويل واحد", async () => {
    meta.leads.set("L4", lead("L4", "07701234567"));
    await call(toSocialAgent(leadgenEvent("L4")));
    await call(toSocialAgent(leadgenEvent("L4")));
    vi.useRealTimers();
    await metaLeads(signed(leadgenEvent("L4")));
    expect(intake(db)).toHaveLength(1);
    expect(meta.calls.filter((u) => u.startsWith(`${GRAPH}/L4?`))).toHaveLength(1);
    expect(conversions()).toBe(1);
  });

  it("عدّة ليدات في دفعة واحدة ⇒ كلها في الطابور قبل الردّ", async () => {
    meta.leads.set("L5", lead("L5", "07701234567"));
    meta.leads.set("L6", lead("L6", "07801234567"));
    const body = { object: "page", entry: [
      { id: PAGE, changes: [{ field: "leadgen", value: { leadgen_id: "L5", form_id: "F1" } }] },
      { id: PAGE, changes: [{ field: "leadgen", value: { leadgen_id: "L6", form_id: "F1" } }, { field: "feed", value: {} }] },
    ] };
    expect((await call(toSocialAgent(body))).status).toBe(200);
    expect(intake(db).map((r) => [r.external_id, r.status])).toEqual([["L5", "مُحوَّل"], ["L6", "مُحوَّل"]]);
    expect(intake(db)[0]).toMatchObject({ raw: { webhook: { page_id: PAGE } } });   // page_id من entry.id
  });

  it("لا يُخزَّن: توقيع خاطئ (401)، حدث بلا leadgen_id، أو changes على كائن instagram", async () => {
    const bad = new Request("https://x/", { method: "POST", body: JSON.stringify(leadgenEvent("L7")), headers: { "x-hub-signature-256": "sha256=00" } });
    expect((await socialAgent(bad)).status).toBe(401);
    await call(toSocialAgent({ object: "page", entry: [{ id: PAGE, changes: [{ field: "leadgen", value: { form_id: "F1" } }] }] }));
    await call(toSocialAgent({ object: "instagram", entry: [{ id: "2000000002", changes: [{ field: "leadgen", value: { leadgen_id: "L8" } }] }] }));
    expect(intake(db)).toHaveLength(0);
    expect(routed).toBe(0);
  });
});

// ============================================================
describe("الليد لا يؤثّر على ماسنجر", () => {
  it("دفعة فيها رسالة + ليد ⇒ الرسالة تُعالج كالمعتاد (ردّ واحد)، والليد يُحوَّل؛ Claude لا يرى الليد", async () => {
    meta.leads.set("L9", lead("L9", "07701234567"));
    const res = await call(toSocialAgent(mixed("mid.1", "L9")));
    expect(res.status).toBe(200);
    expect(rows("social_agent_messages").filter((m) => m.direction === "in")).toEqual([expect.objectContaining({ external_mid: "mid.1" })]);
    expect([claude, sends]).toEqual([1, 1]);
    expect(rows("social_agent_threads")).toHaveLength(1);
    expect(intake(db)).toEqual([expect.objectContaining({ external_id: "L9", status: "مُحوَّل" })]);
  });

  it("فشل تخزين الليد في دفعة مختلطة ⇒ 503 لكن الرسالة لا تضيع؛ إعادة Meta لا تكرّر الردّ وتحفظ الليد", async () => {
    meta.leads.set("L10", lead("L10", "07701234567"));
    const from = db.from.bind(db);
    let dbDown = true;
    db.from = ((t: string) => (dbDown && t === "crm_lead_intake"
      ? { upsert: () => Promise.resolve({ data: null, error: { message: "timeout" } }) }
      : from(t))) as unknown as typeof db.from;

    expect((await call(toSocialAgent(mixed("mid.2", "L10")))).status).toBe(503);
    expect(rows("social_agent_messages").filter((m) => m.direction === "in")).toHaveLength(1);   // الرسالة محفوظة
    expect([claude, sends]).toEqual([1, 1]);                                                       // وأُجيبت

    dbDown = false;
    expect((await call(toSocialAgent(mixed("mid.2", "L10")))).status).toBe(200);
    expect(rows("social_agent_messages").filter((m) => m.direction === "in")).toHaveLength(1);   // لا تكرار
    expect([claude, sends]).toEqual([1, 1]);                                                       // لا ردّ ثانٍ
    expect(intake(db)).toEqual([expect.objectContaining({ external_id: "L10", status: "مُحوَّل" })]);
  });

  it("رسالة بلا ليد ⇒ لا كتابة في الطابور ولا توجيه", async () => {
    await call(toSocialAgent({ object: "page", entry: [{ id: PAGE, messaging: [textMsg("mid.3", "مرحبا")] }] }));
    expect(intake(db)).toHaveLength(0);
    expect(routed).toBe(0);
    expect(claude).toBe(1);
  });
});

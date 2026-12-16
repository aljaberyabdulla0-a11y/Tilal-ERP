// ============================================================
// social-agent — ما يتغيّر بينما Claude يكتب الردّ: إيقاف، أو وضع الموافقة، أو موظف استلم، أو صفحة عُطّلت.
// رُصد في تجربة 2026-12-16: مسودّة حُفظت بعد الإيقاف بسبع ثوانٍ. في الوضع التلقائي كانت ستُرسَل.
//
// وplainText: ماسنجر وإنستغرام يعرضان رموز Markdown كما هي.
// لا شبكة ولا قاعدة: Meta وClaude مُحاكيان.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { runToEnd } from "./drive-timers";
import { FakeDb, type Row } from "./fake-supabase";

const ENV: Record<string, string> = {
  META_APP_SECRET: "test-app-secret", META_VERIFY_TOKEN: "v", ANTHROPIC_API_KEY: "k",
  SUPABASE_URL: "http://fake.supabase", SUPABASE_SERVICE_ROLE_KEY: "s",
};
const PAGE_ID = "1000000001";
const IG_ID = "2000000002";
const CUSTOMER = "9000000009";
type Handler = (req: Request) => Promise<Response>;
type Mod = { plainText: (s: string) => string; finalReply: (reply: string, lastOut: string | null) => string | null };

const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
let handler: Handler;
let mod: Mod;
let db: FakeDb;
let sent: string[];
let claude: Record<string, unknown>[];           // محتوى كل ردّ من Claude بالترتيب
let duringClaude: () => void;                    // يحدث والنداء إلى Claude مفتوح (آخر نداء)
let afterSend: () => void;
let n = 0;

const text = (t: string) => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: {} });
const tool = (name: string, input: Record<string, unknown>) => ({ content: [{ type: "tool_use", id: "t1", name, input }], stop_reason: "tool_use", usage: {} });
const rows = (t: string): Row[] => db.rows(t);
const set = (key: string, value: unknown) => { const r = rows("social_agent_settings").find((x) => x.key === key); if (r) r.value = value; else db.seed("social_agent_settings", [{ key, value }]); };
const mode = (m: "auto" | "review" | "off") => { set("enabled", m === "auto"); set("review", m === "review"); };
const thread = () => rows("social_agent_threads")[0];
const out = () => rows("social_agent_messages").filter((m) => m.direction === "out");
const drafts = () => db.rpcCalls.filter((c) => c.name === "ai_draft_save").map((c) => c.args.p_body);
const errors = () => rows("mkt_event_errors").map((e) => String(e.message));
const write = (object: "page" | "instagram" = "page") => {
  const id = object === "page" ? PAGE_ID : IG_ID;
  const raw = JSON.stringify({ object, entry: [{ id, messaging: [{ sender: { id: CUSTOMER }, recipient: { id }, message: { mid: `m${++n}`, text: "وين الموقع؟" } }] }] });
  const sig = "sha256=" + createHmac("sha256", ENV.META_APP_SECRET).update(raw).digest("hex");
  return runToEnd(() => handler(new Request("https://fake.supabase/functions/v1/social-agent", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig } })));
};
const nothingLeft = () => { expect(sent).toEqual([]); expect(out()).toEqual([]); expect(drafts()).toEqual([]); };

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  mod = await import("../social-agent/index.ts") as unknown as Mod;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  db = new FakeDb();
  g.__fakeSupabase = db;
  // تكامل جديد لكل اختبار: رمز الصفحة محفوظ في ذاكرة الدالّة بين الطلبات
  db.seed("social_agent_pages", [{ page_id: PAGE_ID, ig_account_id: IG_ID, brand_name: "صفحة", persona: null, project_ids: null, default_project_id: null, integration_id: `i${++n}`, assign_to: null, is_active: true }]);
  mode("auto");
  db.rpcs.mkt_integration_secret = () => "PAGE_TOKEN";
  db.rpcs.ai_draft_save = () => "draft";
  db.rpcs.normalize_iraqi_phone = () => "9647700000000";
  db.rpcs.intake_lead = () => "client";
  sent = [];
  claude = [text("الموقع ببغداد")];
  duringClaude = afterSend = () => {};
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("anthropic")) {
      const reply = claude.shift();
      if (!claude.length) duringClaude();
      return new Response(JSON.stringify(reply));
    }
    if (url.endsWith("/messages")) { sent.push(JSON.parse(String(init!.body)).message.text); afterSend(); }
    return new Response("{}");
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("الوضع التلقائي، وتغيّر شيء أثناء كتابة الردّ", () => {
  it("لم يتغيّر شيء: ردٌّ واحد كما كان", async () => {
    await write();
    expect(sent).toEqual(["الموقع ببغداد"]);
    expect(out()).toHaveLength(1);
  });
  it.each(["page", "instagram"] as const)("أُوقف الوكيل (%s): لا إرسال ولا مسودّة، ورسالة الزبون محفوظة", async (object) => {
    duringClaude = () => mode("off");
    await write(object);
    nothingLeft();
    expect(rows("social_agent_messages")).toHaveLength(1);
    expect(thread().last_bot_msg_at).toBeNull();
    expect(errors()).toEqual([]);
  });
  it("أُوقف أثناء جلب رمز الصفحة، وهو آخر خطوة قبل Meta: لا إرسال", async () => {
    db.rpcs.mkt_integration_secret = () => { if (!claude.length) mode("off"); return "PAGE_TOKEN"; };
    seedNamed();
    await write();
    nothingLeft();
  });
  it("أُوقف أثناء انتظار الأربع ثوانٍ: لا إرسال", async () => {
    db.onInsert = (t) => { if (t === "social_agent_messages") setTimeout(() => mode("off"), 1000); };
    await write();
    nothingLeft();
  });
  it("تحوّل إلى الموافقة: مسودّة بدل الإرسال", async () => {
    duringClaude = () => mode("review");
    await write();
    expect(sent).toEqual([]);
    expect(out()).toEqual([]);
    expect(drafts()).toEqual(["الموقع ببغداد"]);
  });
  it.each([
    ["استلمها موظف من مركز الذكاء", { status: "human", taken_over_by: "u1" }],
    ["ردّ موظف من صندوق الصفحة", { status: "human" }],
    ["أُنهيت", { status: "closed" }],
  ])("المحادثة %s: لا إرسال", async (_, change) => {
    duringClaude = () => Object.assign(thread(), change);
    await write();
    nothingLeft();
  });
  it("عُطّلت الصفحة: لا إرسال", async () => {
    duringClaude = () => { rows("social_agent_pages")[0].is_active = false; };
    await write();
    nothingLeft();
  });
  it.each(["social_agent_settings", "social_agent_threads", "social_agent_pages"])("تعذّرت قراءة %s قبل الإرسال: لا إرسال، والخطأ مسجَّل", async (broken) => {
    const from = db.from.bind(db);
    duringClaude = () => { db.from = ((t: string) => {
      if (t !== broken) return from(t);
      const fail = { data: null, error: { message: "timeout" } };
      const q: unknown = new Proxy({}, { get: (_o, k) => k === "then" ? (ok: (v: unknown) => void) => ok(fail) : () => q });
      return q;
    }) as typeof db.from; };
    await write();
    nothingLeft();
    expect(errors()).toEqual([expect.stringContaining("لم يُرسَل الردّ")]);
  });
  it("أُوقف ثم شُغّل قبل اكتمال الردّ: يُرسَل", async () => {
    duringClaude = () => { mode("off"); mode("auto"); };
    await write();
    expect(sent).toHaveLength(1);
  });
  it("حدٌّ معروف: أُوقف بعد وصول الجزء الأول من ردّ طويل ⇒ يكتمل الردّ ولا يُبتر", async () => {
    claude = [text("كلمة ".repeat(300).trim())];
    afterSend = () => mode("off");
    await write("instagram");
    expect(sent).toHaveLength(2);
  });
});

describe("الأدوات والإيقاف", () => {
  it("حوّل الوكيل المحادثة لموظف: جملة التحويل تُرسَل كما كانت", async () => {
    claude = [tool("handoff_to_human", { reason: "طلب موظفاً" }), text("زميلي راح يكمل وياك")];
    await write();
    expect(sent).toEqual(["زميلي راح يكمل وياك"]);
    expect(thread().status).toBe("human");
  });
  it("حوّلها ثم استلمها موظف فوراً: جملة التحويل لا تُرسَل فوق كلامه", async () => {
    claude = [tool("handoff_to_human", { reason: "طلب موظفاً" }), text("زميلي راح يكمل وياك")];
    duringClaude = () => { thread().taken_over_by = "u1"; };
    await write();
    nothingLeft();
  });
  it("حُفظ الرقم ثم أُوقف: الليد محفوظ ولا ردّ", async () => {
    claude = [tool("save_lead", { phone: "07700000000", summary: "شقة" }), text("المختص راح يتصل")];
    duringClaude = () => mode("off");
    await write();
    nothingLeft();
    expect(rows("crm_lead_intake")).toHaveLength(1);
  });
});

describe("وضع الموافقة، وتغيّر شيء أثناء كتابة المسودّة", () => {
  beforeEach(() => mode("review"));
  it("لم يتغيّر شيء: مسودّة واحدة", async () => {
    await write();
    expect(drafts()).toEqual(["الموقع ببغداد"]);
    expect(sent).toEqual([]);
  });
  it("أُوقف الوكيل: لا مسودّة (ما حدث في التجربة)", async () => {
    duringClaude = () => mode("off");
    await write();
    nothingLeft();
  });
  it("تحوّل إلى التلقائي: ما بدأ مسودّةً يبقى مسودّة", async () => {
    duringClaude = () => mode("auto");
    await write();
    expect(sent).toEqual([]);
    expect(drafts()).toHaveLength(1);
  });
});

describe("رموز التنسيق لا تصل الزبون", () => {
  const MARKED = "نبيع شققاً:\n\n- **أبراج لاماك** بالكرادة\n* **أبراج الحياة** على السريع";
  const CLEAN = "نبيع شققاً:\n\n- أبراج لاماك بالكرادة\n- أبراج الحياة على السريع";
  it.each(["page", "instagram"] as const)("الإرسال التلقائي (%s): المُرسَل والمحفوظ نصٌّ واحد بلا رموز", async (object) => {
    claude = [text(MARKED)];
    await write(object);
    expect(sent).toEqual([CLEAN]);
    expect(out().map((m) => m.body)).toEqual([CLEAN]);
  });
  it("المسودّة: الموظف يرى ما سيصل الزبون", async () => {
    mode("review"); claude = [text(MARKED)];
    await write();
    expect(drafts()).toEqual([CLEAN]);
  });
  it.each([
    ["**السعر: 290** مليون", "السعر: 290 مليون"],
    ["**290 مليون**", "290 مليون"],
    ["***مهم***", "مهم"],
    ["**بداية بلا نهاية", "بداية بلا نهاية"],
    ["**سطر\nوسطر**", "سطر\nوسطر"],
    ["هذا *مائل*، وهذا __عريض__ و~~قديم~~", "هذا مائل، وهذا عريض وقديم"],
    ["## المشاريع\nلاماك", "المشاريع\nلاماك"],
    ["الأول\n\n---\n\nالثاني", "الأول\n\nالثاني"],
    ["> اقتباس", "اقتباس"],
    ["استعمل `الرابط`", "استعمل الرابط"],
    ["```\nنص\n```", "نص"],
    ["[الموقع](https://example.test/a_b)", "الموقع: https://example.test/a_b"],
    ["[https://example.test](https://example.test)", "https://example.test"],
  ])("%j ⇒ %j", (a, b) => expect(mod.plainText(a)).toBe(b));
  it.each([
    "المساحة 10*15 أو 2 * 3", "2**3", "رقمك 0770***1234", "#تلال_العقارية", "الزون #3", "@my__page__name", "https://example.test/a__b__c?x=*y*",
    "السعر يبدأ من 290 مليون*", "- غرفتين\n- ثلاث غرف", "> 100 متر", "الدفعة (30%) + 12 قسطاً", "snake_case_name", "أهلاً 🌷",
  ])("يبقى كما هو: %j", (s) => expect(mod.plainText(s)).toBe(s));
  it("التطبيق مرّتين = مرّة", () => { for (const s of [MARKED, "***a*** [b](https://c.test)", "## *x*"]) expect(mod.plainText(mod.plainText(s))).toBe(mod.plainText(s)); });
  it("الردّ نفسه برموز مختلفة تكرارٌ لا يُرسَل، وما ليس فيه إلا رموز ليس ردّاً", () => {
    expect(mod.finalReply("**أهلاً** بك", "أهلاً بك")).toBeNull();
    expect(mod.finalReply("أهلاً بك", "**أهلاً** بك")).toBeNull();
    expect(mod.finalReply("**", null)).toBeNull();
    expect(mod.finalReply("**NO_REPLY**", null)).toBeNull();
  });
});

/** اسم الزبون معروف: فلا يُطلب رمز الصفحة لجلبه قبل Claude */
function seedNamed() { db.insertRow("social_agent_threads", { platform: "messenger", page_id: PAGE_ID, user_ref: CUSTOMER, user_name: "س" }); }

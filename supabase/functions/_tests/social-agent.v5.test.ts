// ============================================================
// خطّ الأساس لسلوك social-agent v5 (الخطوة صفر، ٢٠٢٦-١٢-٠٦)
//
// يشغّل supabase/functions/social-agent/index.ts **كما هو** على قاعدة وهمية ومحاكيَي Meta وClaude،
// ويثبّت ما يفعله الـAgent المنشور اليوم — بما فيه الثغرات الموثّقة (G2، G3) كما هي.
// كل نسخة لاحقة (v6 وما بعدها) تُشغَّل على هذه الحالات نفسها: ما يتغيّر عمداً يُغيَّر هنا
// صراحةً ويُذكر في تقرير المقارنة؛ ما يتغيّر بلا قصد يُكشف.
//
// لا يرسل شيئاً لأي خدمة، ولا يلمس قاعدة حقيقية.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { FakeDb, type Row } from "./fake-supabase";

const GRAPH = "https://graph.facebook.com/v21.0";
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const ENV: Record<string, string> = {
  META_APP_SECRET: "test-app-secret",
  META_VERIFY_TOKEN: "test-verify-token",
  ANTHROPIC_API_KEY: "test-anthropic-key",
  SUPABASE_URL: "http://fake.supabase",
  SUPABASE_SERVICE_ROLE_KEY: "fake-service-role",
};

const PAGE_ID = "1000000001";
const IG_ID = "2000000002";
const INTEG = "11111111-1111-4111-8111-111111111111";
const EMP = "22222222-2222-4222-8222-222222222222";
const EMP_USER = "33333333-3333-4333-8333-333333333333";
const P_LAMAC = "44444444-4444-4444-8444-444444444444";
const P_OCR = "55555555-5555-4555-8555-555555555555";
const P_OLD = "66666666-6666-4666-8666-666666666666";
const CUSTOMER = "9000000009";

type Handler = (req: Request) => Promise<Response>;
type FetchCall = { url: string; init?: RequestInit; body?: Record<string, unknown> };
type ClaudeReply = { status: number; json: Record<string, unknown> };

let handler: Handler;
let db: FakeDb;
let calls: FetchCall[];
let claudeQueue: ClaudeReply[];
let graphSendStatus: number;
let HISTORY_START_NOTE: string;

// ------------------------------------------------------------ helpers
const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };

const claudeText = (text: string, inTok = 100, outTok = 20): ClaudeReply => ({
  status: 200,
  json: { content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: inTok, output_tokens: outTok } },
});
const claudeTool = (name: string, input: Record<string, unknown>, id = "toolu_1"): ClaudeReply => ({
  status: 200,
  json: { content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } },
});

function signed(body: unknown, secret = ENV.META_APP_SECRET): Request {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const sig = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  return new Request("https://fake.supabase/functions/v1/social-agent", {
    method: "POST", body: raw, headers: { "x-hub-signature-256": sig, "content-type": "application/json" },
  });
}

const event = (object: "page" | "instagram", entryId: string, messaging: Record<string, unknown>[]) =>
  ({ object, entry: [{ id: entryId, time: 1, messaging }] });

const textMsg = (mid: string, text: string, from = CUSTOMER, to = PAGE_ID) =>
  ({ sender: { id: from }, recipient: { id: to }, timestamp: 1, message: { mid, text } });

/** يشغّل الطلب ويدفع المؤقّتات (انتظار ٤ ث و٥ ث داخل الدالّة) حتى ينتهي */
async function call(req: Request): Promise<Response> {
  let done = false;
  let res: Response | undefined;
  let err: unknown;
  handler(req).then((r) => { res = r; done = true; }, (e) => { err = e; done = true; });
  for (let i = 0; i < 400 && !done; i++) {
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => setImmediate(r));
  }
  if (err) throw err;
  if (!done) throw new Error("handler did not finish");
  return res!;
}

const claudeCalls = () => calls.filter((c) => c.url === ANTHROPIC);
const graphSends = () => calls.filter((c) => c.url === `${GRAPH}/${PAGE_ID}/messages`);
const rows = (t: string): Row[] => db.rows(t);
const thread = (userRef = CUSTOMER) => rows("social_agent_threads").find((r) => r.user_ref === userRef);
const msgs = (dir?: "in" | "out") => rows("social_agent_messages").filter((m) => !dir || m.direction === dir);

function seedThread(extra: Row = {}): Row {
  const { row } = db.insertRow("social_agent_threads", { platform: "messenger", page_id: PAGE_ID, user_ref: CUSTOMER, ...extra });
  return row!;
}

function freshDb(): FakeDb {
  const d = new FakeDb();
  d.seed("social_agent_pages", [{
    page_id: PAGE_ID, ig_account_id: IG_ID, brand_name: "تلال العقارية", persona: null, project_ids: null,
    default_project_id: null, integration_id: INTEG, assign_to: EMP, is_active: true,
  }]);
  d.seed("social_agent_settings", [
    { key: "enabled", value: true },
    { key: "model", value: "claude-sonnet-5-5" },
    { key: "max_history", value: 20 },
    { key: "handoff_reply", value: "تمام، وصلت معلوماتك" },
    { key: "handoff_employee_id", value: EMP },
  ]);
  d.seed("projects", [
    { id: P_LAMAC, name: "لاماك", status: "نشط" },
    { id: P_OCR, name: "OCR", status: "نشط" },
    { id: P_OLD, name: "مشروع قديم", status: "منتهي" },
  ]);
  d.seed("social_agent_kb", [
    { id: "kb1", project_id: P_LAMAC, topic: "الأسعار", content: "نص سعر ثابت", is_active: true },
    { id: "kb2", project_id: null, topic: "عن تلال", content: "شركة تسويق عقاري", is_active: true },
    { id: "kb3", project_id: P_OCR, topic: "الموقع", content: "بغداد", is_active: true },
    { id: "kb4", project_id: P_LAMAC, topic: "معطّل", content: "مدخل غير فعّال", is_active: false },
    { id: "kb5", project_id: P_OLD, topic: "خارج النطاق", content: "مشروع غير نشط", is_active: true },
  ]);
  d.seed("employees", [{ id: EMP, user_id: EMP_USER }]);
  d.rpcs.mkt_integration_secret = () => "PAGE_TOKEN";
  d.rpcs.normalize_iraqi_phone = ({ p }) => (/^07\d{9}$/.test(String(p)) ? "964" + String(p).slice(1) : null);
  d.rpcs.intake_lead = () => "client-from-intake";
  return d;
}

// ------------------------------------------------------------ setup
beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  ({ HISTORY_START_NOTE } = await import("../social-agent/index.ts"));
  expect(typeof handler).toBe("function");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  db = freshDb();
  g.__fakeSupabase = db;
  calls = [];
  claudeQueue = [];
  graphSendStatus = 200;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, init, body });
    if (url === ANTHROPIC) {
      const next = claudeQueue.shift() ?? claudeText("تمام");
      return new Response(JSON.stringify(next.json), { status: next.status });
    }
    if (url === `${GRAPH}/${PAGE_ID}/messages`) {
      return graphSendStatus === 200
        ? new Response(JSON.stringify({ recipient_id: CUSTOMER, message_id: "m_out" }), { status: 200 })
        : new Response(JSON.stringify({ error: { message: "blocked by policy" } }), { status: graphSendStatus });
    }
    if (url.startsWith(`${GRAPH}/${CUSTOMER}?fields=`)) {
      return new Response(JSON.stringify({ first_name: "أحمد", last_name: "علي" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ============================================================ webhook gate
describe("v5 — بوّابة الويبهوك", () => {
  it("GET: رمز التحقّق الصحيح يعيد التحدّي", async () => {
    const res = await handler(new Request("https://x/?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=4242"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("4242");
  });

  it("GET: رمز خاطئ ⇒ 403", async () => {
    const res = await handler(new Request("https://x/?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1"));
    expect(res.status).toBe(403);
  });

  it("طريقة غير GET/POST ⇒ 405", async () => {
    const res = await handler(new Request("https://x/", { method: "PUT", body: "{}" }));
    expect(res.status).toBe(405);
  });

  it("POST بلا توقيع أو بتوقيع خاطئ ⇒ 401 ولا كتابة", async () => {
    const body = JSON.stringify(event("page", PAGE_ID, [textMsg("mid.x", "hi")]));
    const noSig = await handler(new Request("https://x/", { method: "POST", body }));
    const badSig = await handler(signed(body, "another-secret"));
    expect([noSig.status, badSig.status]).toEqual([401, 401]);
    expect(rows("social_agent_threads")).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("JSON تالف بتوقيع صحيح ⇒ 200 بلا عمل", async () => {
    const res = await call(signed("{not json"));
    expect(res.status).toBe(200);
    expect(rows("social_agent_threads")).toHaveLength(0);
  });

  it("كائن غير page/instagram (مثل واتساب) ⇒ 200 بلا عمل", async () => {
    const res = await call(signed({ object: "whatsapp_business_account", entry: [] }));
    expect(res.status).toBe(200);
    expect(rows("social_agent_threads")).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  // تغيير مقصود (فرع fix/meta-leadgen-routing): v5 كان يتجاهل الحدث بصمت (الليد يضيع).
  // الآن يُحفظ في الطابور ويُوجَّه — التفاصيل في social-agent.leadgen.test.ts. ما لم يتغيّر: لا محادثة ولا Claude.
  it("حدث leadgen على كائن page ⇒ صفّ في طابور الليدات، لا محادثة ولا ردّ", async () => {
    const res = await call(signed({ object: "page", entry: [{ id: PAGE_ID, changes: [{ field: "leadgen", value: { leadgen_id: "L1" } }] }] }));
    expect(res.status).toBe(200);
    expect(rows("crm_lead_intake")).toEqual([expect.objectContaining({ provider: "meta", external_id: "L1", status: "بانتظار الجلب" })]);
    expect(rows("social_agent_threads")).toHaveLength(0);
    expect(claudeCalls()).toHaveLength(0);
  });

  it("صفحة غير مسجّلة أو غير فعّالة ⇒ لا محادثة ولا ردّ", async () => {
    await call(signed(event("page", "unknown-page", [textMsg("mid.u", "hi")])));
    rows("social_agent_pages")[0].is_active = false;
    await call(signed(event("page", PAGE_ID, [textMsg("mid.v", "hi")])));
    expect(rows("social_agent_threads")).toHaveLength(0);
    expect(claudeCalls()).toHaveLength(0);
  });
});

// ============================================================ the reply path
describe("v5 — مسار الردّ", () => {
  it("ماسنجر: يحفظ الوارد، يجلب الاسم، ينادي Claude، يرسل ويحفظ الصادر", async () => {
    claudeQueue.push(claudeText("هلا بيك، شلون أكدر أساعدك؟"));
    const res = await call(signed(event("page", PAGE_ID, [textMsg("mid.1", "السلام عليكم")])));
    expect(res.status).toBe(200);

    const t = thread()!;
    expect(t).toMatchObject({ platform: "messenger", page_id: PAGE_ID, status: "bot", user_name: "أحمد علي" });
    expect(t.last_user_msg_at).toBeTruthy();
    expect(t.last_bot_msg_at).toBeTruthy();

    expect(msgs("in")).toEqual([expect.objectContaining({ thread_id: t.id, external_mid: "mid.1", body: "السلام عليكم" })]);
    expect(msgs("out")).toEqual([expect.objectContaining({
      thread_id: t.id, body: "هلا بيك، شلون أكدر أساعدك؟", model: "claude-sonnet-5-5",
      tokens_in: 100, tokens_out: 20, tool_calls: null, external_mid: null,
    })]);

    const [c] = claudeCalls();
    expect(claudeCalls()).toHaveLength(1);
    expect(c.init?.headers).toMatchObject({ "x-api-key": "test-anthropic-key", "anthropic-version": "2023-06-01" });
    expect(c.body).toMatchObject({ model: "claude-sonnet-5-5", max_tokens: 800, messages: [{ role: "user", content: "السلام عليكم" }] });
    const tools = c.body!.tools as { name: string; input_schema: { properties: { project: { enum?: string[] } } } }[];
    expect(tools.map((x) => x.name)).toEqual(["save_lead", "handoff_to_human"]);
    expect([...(tools[0].input_schema.properties.project.enum ?? [])].sort()).toEqual(["OCR", "لاماك"].sort());

    const [s] = graphSends();
    expect(graphSends()).toHaveLength(1);
    expect(s.init?.headers).toMatchObject({ Authorization: "Bearer PAGE_TOKEN" });
    expect(s.body).toEqual({ recipient: { id: CUSTOMER }, messaging_type: "RESPONSE", message: { text: "هلا بيك، شلون أكدر أساعدك؟" } });
  });

  it("التعليمات (System Prompt) ثابتة حرفياً — لقطة خطّ الأساس", async () => {
    await call(signed(event("page", PAGE_ID, [textMsg("mid.sp", "مرحبا")])));
    const system = String(claudeCalls()[0].body!.system);
    expect(system).toContain("«تلال العقارية» في فيسبوك ماسنجر");
    expect(system).toContain("اسم الزبون في حسابه: أحمد علي.");
    expect(system).toContain("## عن الشركة\n• عن تلال: شركة تسويق عقاري");
    expect(system).toContain("## لاماك\n• الأسعار: نص سعر ثابت");
    expect(system).toContain("لم نأخذ رقم هذا الزبون بعد.");
    expect(system).not.toContain("مدخل غير فعّال");   // is_active = false
    expect(system).not.toContain("مشروع غير نشط");   // project not «نشط»
    expect(system).toMatchSnapshot();
  });

  it("إنستغرام: الصفحة من ig_account_id، الإرسال على معرّف الصفحة، تقسيم عند ١٠٠٠ حرف", async () => {
    const long = "كلمة ".repeat(500).trim();   // ~2500 حرف
    claudeQueue.push(claudeText(long));
    await call(signed(event("instagram", IG_ID, [textMsg("ig.1", "hello", CUSTOMER, IG_ID)])));

    expect(thread()).toMatchObject({ platform: "instagram", page_id: PAGE_ID });
    expect(String(claudeCalls()[0].body!.system)).toContain("في إنستغرام");
    const parts = graphSends().map((c) => (c.body!.message as { text: string }).text);
    expect(parts.length).toBe(3);
    expect(parts.every((p) => p.length <= 1000)).toBe(true);
    expect(parts.join(" ")).toBe(long);
  });

  it("إعادة Meta للحدث نفسه (external_mid) ⇒ لا رسالة ثانية ولا ردّ ثانٍ", async () => {
    const ev = event("page", PAGE_ID, [textMsg("mid.dup", "سؤال")]);
    await call(signed(ev));
    await call(signed(ev));
    expect(msgs("in")).toHaveLength(1);
    expect(claudeCalls()).toHaveLength(1);
    expect(graphSends()).toHaveLength(1);
  });

  it("محادثة human ⇒ تُحفظ الرسالة ولا يردّ الـAgent", async () => {
    seedThread({ status: "human", user_name: "س" });
    await call(signed(event("page", PAGE_ID, [textMsg("mid.h", "وينكم؟")])));
    expect(msgs("in")).toHaveLength(1);
    expect(claudeCalls()).toHaveLength(0);
  });

  it("enabled=false ⇒ تُحفظ الرسالة ولا ردّ (الاستقبال لا يتوقّف)", async () => {
    rows("social_agent_settings").find((r) => r.key === "enabled")!.value = false;
    await call(signed(event("page", PAGE_ID, [textMsg("mid.off", "مرحبا")])));
    expect(msgs("in")).toHaveLength(1);
    expect(claudeCalls()).toHaveLength(0);
  });

  it("تجميع ٤ ث: رسالة أحدث تصل أثناء الانتظار ⇒ النداء الأقدم يسكت", async () => {
    db.onInsert = (table, row) => {
      if (table === "social_agent_messages" && row.external_mid === "mid.a") {
        db.insertRow("social_agent_messages", { thread_id: row.thread_id, direction: "in", external_mid: "mid.b", body: "وسؤال ثاني" });
      }
    };
    await call(signed(event("page", PAGE_ID, [textMsg("mid.a", "سؤال أول")])));
    expect(msgs("in")).toHaveLength(2);
    expect(claudeCalls()).toHaveLength(0);
  });

  it("المحادثة صارت human أثناء الانتظار ⇒ لا ردّ", async () => {
    db.onInsert = (table, row) => {
      if (table === "social_agent_messages" && row.direction === "in") {
        rows("social_agent_threads").find((t) => t.id === row.thread_id)!.status = "human";
      }
    };
    await call(signed(event("page", PAGE_ID, [textMsg("mid.w", "مرحبا")])));
    expect(claudeCalls()).toHaveLength(0);
  });

  // Intentional change (branch fix/meta-leadgen-routing): v5 dropped any page reply at the start of the window.
  // It now stays, after a system note (no message is deleted). Merging consecutive messages and max_history are unchanged.
  // Details: social-agent.history.test.ts
  it("التاريخ: دمج المتتالي، صادر في البداية يبقى بعد ملاحظة النظام، و max_history", async () => {
    const t = seedThread({ user_name: "س" });
    for (const [direction, body] of [["out", "أهلاً"], ["in", "أ"], ["in", "ب"], ["out", "ج"]] as const) {
      db.insertRow("social_agent_messages", { thread_id: t.id, direction, body });
    }
    await call(signed(event("page", PAGE_ID, [textMsg("mid.d", "د")])));
    expect(claudeCalls()[0].body!.messages).toEqual([
      { role: "user", content: HISTORY_START_NOTE }, { role: "assistant", content: "أهلاً" },
      { role: "user", content: "أ\nب" }, { role: "assistant", content: "ج" }, { role: "user", content: "د" },
    ]);

    rows("social_agent_settings").find((r) => r.key === "max_history")!.value = 2;
    await call(signed(event("page", PAGE_ID, [textMsg("mid.e", "هـ")])));
    // The last two messages: the previous outbound, then «هـ»
    expect(claudeCalls()[1].body!.messages).toEqual([
      { role: "user", content: HISTORY_START_NOTE }, { role: "assistant", content: "تمام" }, { role: "user", content: "هـ" },
    ]);
  });

  it("مرفق بلا نصّ ⇒ وصف عربي يُحفظ ويُرسل لـClaude؛ postback ⇒ عنوانه", async () => {
    await call(signed(event("page", PAGE_ID, [{ sender: { id: CUSTOMER }, recipient: { id: PAGE_ID }, message: { mid: "mid.img", attachments: [{ type: "image" }] } }])));
    expect(msgs("in")[0].body).toBe("[أرسل الزبون صورة — لا تستطيع فتحها؛ اطلب منه يكتب سؤاله]");

    await call(signed(event("page", PAGE_ID, [{ sender: { id: "9000000010" }, recipient: { id: PAGE_ID }, postback: { mid: "pb.1", title: "ابدأ" } }])));
    expect(msgs("in").map((m) => m.body)).toContain("ابدأ");
  });

  it("persona ونطاق project_ids يغيّران التعليمات والأداة", async () => {
    Object.assign(rows("social_agent_pages")[0], { persona: "رحّب بكلمة «يا هلا»", project_ids: [P_LAMAC] });
    await call(signed(event("page", PAGE_ID, [textMsg("mid.p", "مرحبا")])));
    const body = claudeCalls()[0].body!;
    const system = String(body.system);
    expect(system).toContain("# تعليمات خاصة بهذه الصفحة\nرحّب بكلمة «يا هلا»\n");
    expect(system).toContain("عن مشروع لاماك من المعلومات أدناه فقط");
    expect(system).not.toContain("## عن الشركة");        // العامّ يُستبعد حين تُقيَّد الصفحة بمشاريع
    expect(system).not.toContain("## OCR");
    const tools = body.tools as { input_schema: { properties: { project: { enum?: string[] } } } }[];
    expect(tools[0].input_schema.properties.project.enum).toEqual(["لاماك"]);
  });
});

// ============================================================ echoes (staff replying from the page inbox)
describe("v5 — الـecho وردّ الموظف من صندوق الصفحة", () => {
  const echo = (mid: string, text?: string, app_id?: number) =>
    ({ sender: { id: PAGE_ID }, recipient: { id: CUSTOMER }, message: { mid, text, is_echo: true, ...(app_id ? { app_id } : {}) } });

  it("echo بلا app_id ⇒ المحادثة human ويُحفظ ردّ الموظف model=human", async () => {
    seedThread({ user_name: "س" });
    await call(signed(event("page", PAGE_ID, [echo("mid.staff", "أهلاً، معك أحمد من المبيعات")])));
    expect(thread()!.status).toBe("human");
    expect(msgs("out")).toEqual([expect.objectContaining({ external_mid: "mid.staff", body: "أهلاً، معك أحمد من المبيعات", model: "human" })]);
    expect(claudeCalls()).toHaveLength(0);
  });

  it("echo بلا نصّ ⇒ «[رد موظف]»", async () => {
    seedThread();
    await call(signed(event("page", PAGE_ID, [echo("mid.staff2")])));
    expect(thread()!.status).toBe("human");
    expect(msgs("out")[0].body).toBe("[رد موظف]");
  });

  it("echo لردّ الـAgent نفسه (إنستغرام) ⇒ لا تحويل ولا حفظ", async () => {
    const t = seedThread();
    db.insertRow("social_agent_messages", { thread_id: t.id, direction: "out", body: "تمام، تفضل اسأل", model: "claude-sonnet-5-5" });
    await call(signed(event("page", PAGE_ID, [echo("mid.own", "تمام، تفضل اسأل")])));
    expect(thread()!.status).toBe("bot");
    expect(msgs("out")).toHaveLength(1);
  });

  it("echo يحمل app_id (ردّ التطبيق نفسه) ⇒ يُتجاهل كلياً", async () => {
    await call(signed(event("page", PAGE_ID, [echo("mid.app", "نص", 123456)])));
    expect(rows("social_agent_threads")).toHaveLength(0);
  });
});

// ============================================================ tools
describe("v5 — الأدوات", () => {
  it("save_lead: أرقام عربية ← لاتينية، صفّ crm_lead_intake، intake_lead، ربط المحادثة", async () => {
    claudeQueue.push(
      claudeTool("save_lead", { name: "أحمد", phone: "٠٧٧٠١٢٣٤٥٦٧", project: "لاماك", summary: "شقة ١٢٠م كاش" }),
      claudeText("تمام، المختص راح يتصل بيك"),
    );
    await call(signed(event("page", PAGE_ID, [textMsg("mid.l", "رقمي ٠٧٧٠١٢٣٤٥٦٧")])));
    const t = thread()!;

    expect(db.rpcCalls.find((c) => c.name === "normalize_iraqi_phone")!.args).toEqual({ p: "07701234567" });
    const [lead] = rows("crm_lead_intake");
    expect(rows("crm_lead_intake")).toHaveLength(1);
    expect(lead).toMatchObject({
      provider: "social_agent", external_id: `${t.id}:9647701234567`, name: "أحمد", phone: "07701234567",
      channel: "messenger", source_ref: "سوشيل ميديا", medium: "dm", project_id: P_LAMAC, assign_to: EMP,
      raw: { utm: { utm_source: "messenger", utm_medium: "dm" },
             agent: { thread_id: t.id, page_id: PAGE_ID, user_ref: CUSTOMER, summary: "شقة ١٢٠م كاش" } },
    });
    expect(String(lead.message)).toMatch(/^من تلال العقارية — ماسنجر\nشقة ١٢٠م كاش\n\n— آخر المحادثة —\nالزبون: رقمي/);
    expect(db.rpcCalls.find((c) => c.name === "intake_lead")!.args).toEqual({ p_intake_id: lead.id });
    expect(t).toMatchObject({ lead_intake_id: lead.id, client_id: "client-from-intake", project_id: P_LAMAC, status: "bot" });
    expect(t.handed_off_at).toBeTruthy();

    const second = claudeCalls()[1].body!.messages as { role: string; content: unknown }[];
    expect(second.at(-1)).toEqual({ role: "user", content: [{
      type: "tool_result", tool_use_id: "toolu_1",
      content: "تم الحفظ والتحويل لفريق المبيعات. أخبر الزبون باختصار أن المختص راح يتواصل وياه قريباً، واسأله إذا عنده سؤال ثاني.",
    }] });
    expect(msgs("out")[0]).toMatchObject({
      body: "تمام، المختص راح يتصل بيك", tokens_in: 110, tokens_out: 25,
      tool_calls: [expect.objectContaining({ name: "save_lead", error: false })],
    });
  });

  it("save_lead برقم غير صالح ⇒ tool_result is_error ولا ليد", async () => {
    claudeQueue.push(claudeTool("save_lead", { phone: "123", summary: "x" }), claudeText("تأكد من الرقم"));
    await call(signed(event("page", PAGE_ID, [textMsg("mid.bad", "123")])));
    expect(rows("crm_lead_intake")).toHaveLength(0);
    const last = (claudeCalls()[1].body!.messages as { content: { is_error?: boolean; content: string }[] }[]).at(-1)!;
    expect(last.content[0]).toMatchObject({ is_error: true, content: expect.stringContaining("الرقم غير صالح") });
  });

  it("save_lead لرقم محفوظ من المحادثة نفسها (23505) ⇒ رسالة «محفوظ مسبقاً» بلا خطأ", async () => {
    const t = seedThread({ user_name: "س" });
    db.insertRow("crm_lead_intake", { provider: "social_agent", external_id: `${t.id}:9647701234567` });
    claudeQueue.push(claudeTool("save_lead", { phone: "07701234567", summary: "x" }), claudeText("تمام"));
    await call(signed(event("page", PAGE_ID, [textMsg("mid.again", "نفس الرقم")])));
    const last = (claudeCalls()[1].body!.messages as { content: { is_error?: boolean; content: string }[] }[]).at(-1)!;
    expect(last.content[0].is_error).toBeUndefined();
    expect(last.content[0].content).toContain("هذا الرقم محفوظ مسبقاً");
    expect(rows("crm_lead_intake")).toHaveLength(1);
  });

  it("intake_lead يفشل ⇒ خطأ في mkt_event_errors والمحادثة تكمل", async () => {
    db.rpcs.intake_lead = () => { throw new Error("db down"); };
    claudeQueue.push(claudeTool("save_lead", { phone: "07701234567", summary: "x" }), claudeText("تمام"));
    await call(signed(event("page", PAGE_ID, [textMsg("mid.ie", "07701234567")])));
    expect(rows("mkt_event_errors")).toEqual([expect.objectContaining({ source: "social-agent", message: "تحويل الليد: db down" })]);
    expect(thread()!.client_id).toBeNull();
    expect(graphSends()).toHaveLength(1);
  });

  it("رقم محفوظ سابقاً على المحادثة ⇒ التعليمات تقول لا تطلبه ثانية", async () => {
    seedThread({ user_name: "س", lead_intake_id: "intake-x" });
    await call(signed(event("page", PAGE_ID, [textMsg("mid.k", "سؤال")])));
    expect(String(claudeCalls()[0].body!.system)).toContain("رقم هذا الزبون محفوظ مسبقاً");
  });

  it("handoff_to_human ⇒ human + إشعار عالي الأولوية لموظف الصفحة، والردّ الأخير يُرسل", async () => {
    claudeQueue.push(claudeTool("handoff_to_human", { reason: "يريد يحچي ويه موظف" }), claudeText("زميلي راح يكمل وياك"));
    await call(signed(event("page", PAGE_ID, [textMsg("mid.ho", "أريد موظف")])));
    const t = thread()!;
    expect(t.status).toBe("human");
    expect(rows("notifications")).toEqual([expect.objectContaining({
      user_id: EMP_USER, title: "محادثة تحتاج موظف — تلال العقارية", body: "أحمد علي على ماسنجر: يريد يحچي ويه موظف",
      kind: "عام", priority: "عالية", category: "social_agent", entity_type: "social_agent_thread", entity_id: t.id,
    })]);
    expect(graphSends().map((s) => (s.body!.message as { text: string }).text)).toEqual(["زميلي راح يكمل وياك"]);
  });

  it("handoff وصفحة بلا assign_to ⇒ الإشعار لـhandoff_employee_id من الإعدادات", async () => {
    rows("social_agent_pages")[0].assign_to = null;
    claudeQueue.push(claudeTool("handoff_to_human", { reason: "شكوى" }), claudeText("تمام"));
    await call(signed(event("page", PAGE_ID, [textMsg("mid.ho2", "عندي شكوى")])));
    expect(rows("notifications")[0].user_id).toBe(EMP_USER);
  });
});

// ============================================================ failures (documented gaps G2, G3)
describe("v5 — الفشل (الثغرات الموثّقة كما هي)", () => {
  it("G2: خطأ Claude ⇒ يُسجَّل في mkt_event_errors، 200 لـMeta، لا ردّ ولا إعادة محاولة", async () => {
    claudeQueue.push({ status: 529, json: { error: { message: "overloaded" } } });
    const res = await call(signed(event("page", PAGE_ID, [textMsg("mid.c5", "مرحبا")])));
    expect(res.status).toBe(200);
    expect(rows("mkt_event_errors")).toEqual([expect.objectContaining({
      source: "social-agent", message: "Claude 529: overloaded", context: { platform: "messenger", entry: PAGE_ID, mid: "mid.c5" },
    })]);
    expect(msgs("out")).toHaveLength(0);
    expect(graphSends()).toHaveLength(0);
    expect(msgs("in")).toHaveLength(1);   // الوارد محفوظ — لكن لا شيء يعيد معالجته
  });

  it("G3: فشل إرسال Meta ⇒ خطأ مسجّل والردّ المولَّد لا يُحفظ", async () => {
    graphSendStatus = 400;
    claudeQueue.push(claudeText("ردّ لن يصل"));
    await call(signed(event("page", PAGE_ID, [textMsg("mid.g4", "مرحبا")])));
    expect(rows("mkt_event_errors")[0]).toMatchObject({ message: "Meta إرسال 400: blocked by policy" });
    expect(msgs("out")).toHaveLength(0);
    expect(thread()!.last_bot_msg_at).toBeNull();
  });
});

// ============================================================ 246: a candidate integration for the same page
// The candidate (sql/246) is a second Meta integration for the same page, disabled, with a different token in Vault.
// social-agent takes the token from social_agent_pages.integration_id only, never from mkt_integrations,
// so the candidate's presence (even first in the table) changes nothing.
describe("246 — a candidate integration for the same page is not used by social-agent", () => {
  const CAND = "99999999-9999-4999-8999-999999999999";
  let asked: string[];
  beforeEach(() => {
    asked = [];
    // The candidate first in the table; the current integration after it, as when ordering is not guaranteed
    db.seed("mkt_integrations", [
      { id: CAND, provider: "meta", name: "Tilal Meta Candidate", page_ref: PAGE_ID, ig_ref: IG_ID, is_candidate: true, is_active: false },
      { id: INTEG, provider: "meta", name: "تلال ماسنجر", page_ref: PAGE_ID, is_candidate: false, is_active: true },
    ]);
    db.rpcs.mkt_integration_secret = ({ p_integration }) => {
      asked.push(String(p_integration));
      return p_integration === INTEG ? "PAGE_TOKEN" : "CANDIDATE_TOKEN";
    };
  });

  it("Messenger: the reply goes out with the current integration token, not the candidate's", async () => {
    claudeQueue.push(claudeText("أهلاً"));
    expect((await call(signed(event("page", PAGE_ID, [textMsg("mid.c1", "مرحبا")])))).status).toBe(200);
    expect(graphSends()).toHaveLength(1);
    expect(graphSends()[0].init?.headers).toMatchObject({ Authorization: "Bearer PAGE_TOKEN" });
    expect(asked).not.toContain(CAND);
    expect(JSON.stringify(calls)).not.toContain("CANDIDATE_TOKEN");
    expect(rows("social_agent_pages")[0].integration_id).toBe(INTEG);
  });

  it("Instagram: the same", async () => {
    claudeQueue.push(claudeText("أهلاً"));
    await call(signed(event("instagram", IG_ID, [textMsg("ig.c1", "hello", CUSTOMER, IG_ID)])));
    expect(graphSends().length).toBeGreaterThan(0);
    for (const s of graphSends()) expect(s.init?.headers).toMatchObject({ Authorization: "Bearer PAGE_TOKEN" });
    expect(asked).not.toContain(CAND);
    expect(JSON.stringify(calls)).not.toContain("CANDIDATE_TOKEN");
  });

  it("social-agent does not read mkt_integrations at all (the token comes from the page row only)", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../social-agent/index.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/from\(\s*["']mkt_integrations["']\s*\)/);
    expect(src).toMatch(/mkt_integration_secret", \{ p_integration: page\.integration_id \}/);
  });
});

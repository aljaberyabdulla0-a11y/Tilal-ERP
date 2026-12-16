// ============================================================
// وضع الموافقة (sql/252) في social-agent: مسودّة بدل الإرسال. التجهيز نفسه في social-agent.v5.test.ts.
// ============================================================
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { runToEnd } from "./drive-timers";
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
  return runToEnd(() => handler(req));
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

const set = (key: string, value: unknown) => { const r = rows("social_agent_settings").find((x) => x.key === key); if (r) r.value = value; else db.seed("social_agent_settings", [{ key, value }]); };
const drafts = () => db.rpcCalls.filter((c) => c.name === "ai_draft_save").map((c) => c.args);
const incoming = () => call(signed(event("page", PAGE_ID, [textMsg("m1", "مرحبا")])));

it("review=true وenabled=false: مسودّة واحدة، ولا إرسال ولا رسالة صادرة", async () => {
  set("enabled", false); set("review", true);
  db.rpcs.ai_draft_save = () => "draft-1";
  claudeQueue = [claudeText("أهلاً وسهلاً", 50, 7)];
  await incoming();
  expect(drafts()).toEqual([{ p_thread: thread()!.id, p_body: "أهلاً وسهلاً", p_model: "claude-sonnet-5-5", p_tools: null, p_tokens_in: 50, p_tokens_out: 7 }]);
  expect(graphSends()).toHaveLength(0);
  expect(msgs("out")).toHaveLength(0);
  expect(thread()!.last_bot_msg_at).toBeNull();
});
it("تعذّر حفظ المسودّة: لا إرسال، والخطأ مسجَّل", async () => {
  set("enabled", false); set("review", true);
  await incoming();
  expect(graphSends()).toHaveLength(0);
  expect(rows("mkt_event_errors")).toHaveLength(1);
});
it.each([[false, false], [false, undefined], [false, "true"]])("enabled=%s وreview=%s: سكوت", async (enabled, review) => {
  set("enabled", enabled); if (review !== undefined) set("review", review);
  await incoming();
  expect(claudeCalls()).toHaveLength(0);
  expect(graphSends()).toHaveLength(0);
  expect(msgs("in")).toHaveLength(1);
});
it.each([undefined, false, true])("enabled=true: إرسالٌ كما كان، مهما كانت review (%s)", async (review) => {
  if (review !== undefined) set("review", review);
  await incoming();
  expect(graphSends()).toHaveLength(1);
  expect(drafts()).toEqual([]);
});

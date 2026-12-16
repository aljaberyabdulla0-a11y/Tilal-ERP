// ============================================================
// social-agent-reply (sql/252): الحجز بجلسة الموظف ← Meta ← الختم. قاعدة وهمية ومحاكي Meta، بلا شبكة.
// منطق الصلاحية والنطاق والنافذة في القاعدة، ويُختبر في sql/252b؛ هنا: الترتيب وما يخرج وما لا يخرج.
// ============================================================
import { beforeAll, beforeEach, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-supabase";

const T = "00000000-0000-4000-8000-00000000000a", R = "00000000-0000-4000-8000-00000000000b";
const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
let handler: (req: Request) => Promise<Response>;
let db: FakeDb;
let meta: () => Promise<Response>;
const sent: { url: string; init: RequestInit }[] = [];

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ({ SUPABASE_URL: "http://fake.supabase", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service" })[k] }, serve: (h: typeof handler) => { handler = h; } };
  await import("../social-agent-reply/index.ts");
});
beforeEach(() => {
  db = new FakeDb();
  db.seed("ai_replies", [{ id: R, thread_id: T, sent_body: "النصّ المحجوز" }]);
  db.seed("social_agent_threads", [{ id: T, page_id: "1000001", user_ref: "PSID-SECRET" }]);
  db.seed("social_agent_pages", [{ page_id: "1000001", integration_id: "i1" }]);
  db.rpcs.ai_reply_claim = () => R;
  db.rpcs.ai_reply_finish = ({ p_state }) => p_state;
  db.rpcs.mkt_integration_secret = () => "PAGE-TOKEN";
  g.__fakeSupabase = db;
  sent.length = 0;
  meta = async () => Response.json({ message_id: "mid-9" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => { sent.push({ url: String(url), init }); return meta(); }));
});
const post = (body: unknown, auth: string | null = "Bearer user") =>
  handler(new Request("http://x/", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: auth ? { Authorization: auth } : {} }));
const finished = () => db.rpcCalls.filter((c) => c.name === "ai_reply_finish").map((c) => c.args);

it("مسودّة: حجزٌ ثم إرسال النصّ المحجوز ثم ختم، ولا يخرج رمزٌ ولا معرّف زبون", async () => {
  const res = await post({ thread_id: T, text: "نصّ", reply_id: R });
  const text = await res.text();
  expect(JSON.parse(text)).toEqual({ ok: true, state: "sent" });
  expect(text).not.toMatch(/PSID|TOKEN/);
  expect(db.rpcCalls.map((c) => c.name)).toEqual(["ai_reply_claim", "mkt_integration_secret", "ai_reply_finish"]);
  expect(db.rpcCalls[0].args).toEqual({ p_thread: T, p_text: "نصّ", p_reply: R });
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe("https://graph.facebook.com/v21.0/1000001/messages");
  expect(JSON.parse(String(sent[0].init.body))).toEqual({ recipient: { id: "PSID-SECRET" }, messaging_type: "RESPONSE", message: { text: "النصّ المحجوز" } });
  expect(finished()).toEqual([{ p_reply: R, p_state: "sent", p_mid: "mid-9", p_error: null }]);
});
it("ردّ موظف: بلا reply_id", async () => {
  await post({ thread_id: T, text: "نصّ" });
  expect(db.rpcCalls[0].args.p_reply).toBeNull();
});
it("القاعدة ترفض: لا نداء لـMeta ولا ختم", async () => {
  db.rpcs.ai_reply_claim = () => { throw new Error("انتهت نافذة الردّ"); };
  expect(await (await post({ thread_id: T, text: "نصّ" })).json()).toMatchObject({ ok: false, error: { message: "انتهت نافذة الردّ" } });
  expect(sent).toEqual([]);
  expect(finished()).toEqual([]);
});
it.each([
  ["رفضٌ من Meta", async () => Response.json({ error: { message: "outside window" } }, { status: 400 }), "refused", "meta_refused"],
  ["عطل عند Meta", async () => new Response("x", { status: 502 }), "unknown", "meta_unknown"],
  ["انقطاع", async () => { throw new Error("timeout"); }, "unknown", "meta_unknown"],
] as [string, () => Promise<Response>, string, string][])("%s ⇒ %s، ويُسجَّل الخطأ", async (_n, m, state, code) => {
  meta = m;
  expect(await (await post({ thread_id: T, text: "نصّ" })).json()).toMatchObject({ ok: false, error: { code } });
  expect(finished()[0]).toMatchObject({ p_state: state, p_mid: null });
  expect(db.rows("mkt_event_errors")).toHaveLength(1);
});
it("بلا رمز صفحة: لم يُرسَل شيء، فهو رفض لا مجهول", async () => {
  db.rpcs.mkt_integration_secret = () => null;
  await post({ thread_id: T, text: "نصّ" });
  expect(sent).toEqual([]);
  expect(finished()[0]).toMatchObject({ p_state: "refused" });
});
it("أُرسل ولم يُحفظ: نجاحٌ للموظف كي لا يعيد الإرسال، والخطأ مسجَّل", async () => {
  db.rpcs.ai_reply_finish = () => { throw new Error("db down"); };
  expect(await (await post({ thread_id: T, text: "نصّ" })).json()).toEqual({ ok: true, state: "sent" });
  expect(db.rows("mkt_event_errors")).toHaveLength(1);
});
it("طلب غير صالح أو بلا جلسة: لا شيء يُنادى", async () => {
  expect((await post({ thread_id: T, text: "x" }, null)).status).toBe(401);
  for (const b of ["{", {}, { thread_id: T }, { thread_id: 1, text: "x" }, { thread_id: T, text: "x", reply_id: 5 }]) expect((await post(b)).status).toBe(400);
  expect((await handler(new Request("http://x/"))).status).toBe(405);
  expect(db.rpcCalls).toEqual([]);
});

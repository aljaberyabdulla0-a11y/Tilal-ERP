// ============================================================
// social-agent — سجلّ المحادثة المرسل إلى Claude (إصلاح «assistant message prefill»).
//
// محاكي Claude هنا يرفض — مثل الـAPI الحقيقي — أي محادثة لا تنتهي برسالة user:
//   400 "This model does not support assistant message prefill. The conversation must end with a user message."
// فالحالة التي حدثت على الإنتاج (٢٠٢٦-١٢-٠٦ 21:18) تُعاد هنا حرفياً: رسالتان من الزبون، ثم ردّ الـAgent على
// الأولى يُحفظ بعد الثانية.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { FakeDb, type Row } from "./fake-supabase";

const GRAPH = "https://graph.facebook.com/v21.0";
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const ENV: Record<string, string> = {
  META_APP_SECRET: "test-app-secret", META_VERIFY_TOKEN: "v", ANTHROPIC_API_KEY: "k",
  SUPABASE_URL: "http://fake.supabase", SUPABASE_SERVICE_ROLE_KEY: "s",
};
const PAGE_ID = "1000000001";
const CUSTOMER = "9000000009";
const PREFILL_ERROR = "This model does not support assistant message prefill. The conversation must end with a user message.";

type Handler = (req: Request) => Promise<Response>;
type Msg = { role: "user" | "assistant"; content: unknown };
type Mod = {
  buildHistory: (rows: { direction: "in" | "out"; body: string; model: string | null }[]) => Msg[];
  finalReply: (reply: string, lastOut: string | null) => string | null;
  NO_REPLY: string; STAFF_LABEL: string; HISTORY_START_NOTE: string; PENDING_NOTE: string;
};

const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
let handler: Handler;
let mod: Mod;
let db: FakeDb;
let claudeBodies: { messages: Msg[] }[];
let claudeReplies: string[];
let sent: string[];

const signed = (body: unknown) => {
  const raw = JSON.stringify(body);
  const sig = "sha256=" + createHmac("sha256", ENV.META_APP_SECRET).update(raw).digest("hex");
  return new Request("https://fake.supabase/functions/v1/social-agent", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig } });
};
const inbound = (mid: string, text: string) =>
  signed({ object: "page", entry: [{ id: PAGE_ID, messaging: [{ sender: { id: CUSTOMER }, recipient: { id: PAGE_ID }, message: { mid, text } }] }] });

async function call(req: Request): Promise<Response> {
  let done = false; let res: Response | undefined; let err: unknown;
  handler(req).then((r) => { res = r; done = true; }, (e) => { err = e; done = true; });
  for (let i = 0; i < 400 && !done; i++) {
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => setImmediate(r));
  }
  if (err) throw err;
  if (!done) throw new Error("handler did not finish");
  return res!;
}

const thread = (): Row => db.rows("social_agent_threads")[0];
const seedThread = (): Row => db.insertRow("social_agent_threads", { platform: "messenger", page_id: PAGE_ID, user_ref: CUSTOMER, user_name: "س" }).row!;
const say = (t: Row, direction: "in" | "out", body: string, model: string | null = direction === "out" ? "claude-sonnet-5-5" : null) =>
  db.insertRow("social_agent_messages", { thread_id: t.id, direction, body, model });
const out = () => db.rows("social_agent_messages").filter((m) => m.direction === "out");
const lastClaude = () => claudeBodies[claudeBodies.length - 1].messages;

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  mod = await import("../social-agent/index.ts") as unknown as Mod;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  db = new FakeDb();
  db.seed("social_agent_pages", [{ page_id: PAGE_ID, ig_account_id: null, brand_name: "تلال", persona: null, project_ids: null,
    default_project_id: null, integration_id: "i1", assign_to: null, is_active: true }]);
  db.seed("social_agent_settings", [{ key: "enabled", value: true }, { key: "model", value: "claude-sonnet-5-5" }, { key: "max_history", value: 20 }]);
  db.seed("projects", [{ id: "p1", name: "لاماك", status: "نشط" }]);
  db.rpcs.mkt_integration_secret = () => "PAGE_TOKEN";
  g.__fakeSupabase = db;
  claudeBodies = []; claudeReplies = []; sent = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === ANTHROPIC) {
      const body = JSON.parse(String(init!.body)) as { messages: Msg[] };
      claudeBodies.push(body);
      const last = body.messages[body.messages.length - 1];
      if (!last || last.role !== "user") {                                   // سلوك الـAPI الحقيقي
        return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: PREFILL_ERROR } }), { status: 400 });
      }
      return new Response(JSON.stringify({ content: [{ type: "text", text: claudeReplies.shift() ?? "تمام" }], stop_reason: "end_turn", usage: {} }), { status: 200 });
    }
    if (url === `${GRAPH}/${PAGE_ID}/messages`) {
      sent.push((JSON.parse(String(init!.body)) as { message: { text: string } }).message.text);
      return new Response(JSON.stringify({ message_id: "m" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }));
});

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

// ============================================================
describe("حالة الإنتاج ٢٠٢٦-١٢-٠٦: ردّ الـAgent على رسالة سابقة حُفظ بعد رسالة أحدث", () => {
  it("كان: 400 prefill والرسالة الثانية بلا ردّ — الآن: الترتيب كما هو + ملاحظة النظام، وClaude يجيب الثانية", async () => {
    const t = seedThread();
    say(t, "in", "شكد سعر المتر؟");                                        // 21:18:05
    // 21:18:12 تصل الثانية؛ أثناء انتظار التجميع يُحفظ ردّ الأولى (21:18:16)
    db.onInsert = (table, row) => {
      if (table === "social_agent_messages" && row.external_mid === "mid.2") say(t, "out", "السعر يوضحه المختص، تنطيني رقمك؟");
    };
    claudeReplies.push("المشروع ببغداد، بالمنصور.");
    await call(inbound("mid.2", "ووين موقع المشروع؟"));

    expect(db.rows("mkt_event_errors")).toHaveLength(0);                   // لا 400
    expect(lastClaude()).toEqual([
      { role: "user", content: "شكد سعر المتر؟\nووين موقع المشروع؟" },
      { role: "assistant", content: "السعر يوضحه المختص، تنطيني رقمك؟" },
      { role: "user", content: mod.PENDING_NOTE },
    ]);
    expect(sent).toEqual(["المشروع ببغداد، بالمنصور."]);
  });

  it("الشيفرة القديمة (إسقاط مساعد في البداية فقط) كانت ترسل محادثة تنتهي بـassistant — مثبت على المحاكي", () => {
    const rows = [{ direction: "in", body: "أ" }, { direction: "in", body: "ب" }, { direction: "out", body: "ردّ على أ" }] as const;
    // نسخة حرفية من loadHistory في v5
    const v5: Msg[] = [];
    for (const r of rows) {
      const role = r.direction === "in" ? "user" : "assistant";
      const last = v5[v5.length - 1];
      if (last && last.role === role) last.content = `${last.content}\n${r.body}`; else v5.push({ role, content: r.body });
    }
    expect(v5.at(-1)!.role).toBe("assistant");                                       // ⇒ 400 على الإنتاج
    expect(mod.buildHistory(rows.map((r) => ({ ...r, model: null }))).at(-1)!.role).toBe("user");
  });
});

// ============================================================
describe("الترتيب وعدم الحذف", () => {
  it("آخر رسالة من الزبون ⇒ كما في v5 تماماً: لا ملاحظات، الأخيرة user", async () => {
    const t = seedThread();
    say(t, "in", "مرحبا"); say(t, "out", "هلا بيك");
    await call(inbound("mid.a", "عندكم شقق؟"));
    expect(lastClaude()).toEqual([
      { role: "user", content: "مرحبا" }, { role: "assistant", content: "هلا بيك" }, { role: "user", content: "عندكم شقق؟" },
    ]);
  });

  it("موظف ردّ بعد رسالة الزبون ثم كتب الزبون ⇒ ردّ الموظف في مكانه ومعلَّم بوضوح", async () => {
    const t = seedThread();
    say(t, "in", "أريد أكلم أحد");
    say(t, "out", "معك علي من المبيعات", "human");
    await call(inbound("mid.b", "شكراً علي، شكد المقدمة؟"));
    expect(lastClaude()).toEqual([
      { role: "user", content: "أريد أكلم أحد" },
      { role: "assistant", content: `${mod.STAFF_LABEL}معك علي من المبيعات` },
      { role: "user", content: "شكراً علي، شكد المقدمة؟" },
    ]);
  });

  it("عدّة رسائل متتابعة من الموظف ⇒ كلها بترتيبها، كل واحدة معلَّمة", async () => {
    const t = seedThread();
    say(t, "in", "سؤال");
    say(t, "out", "أولى", "human"); say(t, "out", "ثانية", "human"); say(t, "out", "ثالثة", "human");
    await call(inbound("mid.c", "تمام"));
    expect(lastClaude()[1]).toEqual({ role: "assistant", content: `${mod.STAFF_LABEL}أولى\n${mod.STAFF_LABEL}ثانية\n${mod.STAFF_LABEL}ثالثة` });
    expect(lastClaude().at(-1)).toEqual({ role: "user", content: "تمام" });
  });

  it("آخر رسالة من موظف (حُفظت أثناء انتظار التجميع) ⇒ ملاحظة النظام، وClaude يختار NO_REPLY ⇒ لا إرسال", async () => {
    const t = seedThread();
    db.onInsert = (table, row) => {
      if (table === "social_agent_messages" && row.external_mid === "mid.d") say(t, "out", "أهلاً، السعر ٩٥٠ ألف للمتر", "human");
    };
    claudeReplies.push(mod.NO_REPLY);
    await call(inbound("mid.d", "شكد السعر؟"));
    expect(lastClaude()).toEqual([
      { role: "user", content: "شكد السعر؟" },
      { role: "assistant", content: `${mod.STAFF_LABEL}أهلاً، السعر ٩٥٠ ألف للمتر` },
      { role: "user", content: mod.PENDING_NOTE },
    ]);
    expect(sent).toEqual([]);
    expect(out()).toHaveLength(1);                                          // ردّ الموظف فقط — لا يُحفظ NO_REPLY
  });

  it("آخر رسالة من الـAgent نفسه ⇒ ملاحظة النظام في النهاية، لا assistant أخير", async () => {
    const t = seedThread();
    db.onInsert = (table, row) => {
      if (table === "social_agent_messages" && row.external_mid === "mid.e") say(t, "out", "هلا! شنو تحب تعرف؟");
    };
    await call(inbound("mid.e", "هلو"));
    expect(lastClaude().at(-1)).toEqual({ role: "user", content: mod.PENDING_NOTE });
    expect(db.rows("mkt_event_errors")).toHaveLength(0);
  });

  it("محادثة قديمة ومتداخلة (أطول من max_history) ⇒ آخر ٢٠ رسالة كلها، بترتيبها، بلا حذف", async () => {
    const t = seedThread();
    const script: [("in" | "out"), string, string | null][] = [];
    for (let i = 1; i <= 26; i++) {
      const pick = i % 5;
      const dir = pick === 0 || pick === 3 ? "out" : "in";
      script.push([dir, `م${i}`, dir === "out" ? (i % 2 ? "human" : "claude-sonnet-5-5") : null]);
    }
    for (const [d, b, m] of script) say(t, d, b, m);
    await call(inbound("mid.f", "م27"));
    const all = [...script.map(([d, b, m]) => ({ d, b: m === "human" ? `${mod.STAFF_LABEL}${b}` : b })), { d: "in", b: "م27" }];
    const window = all.slice(-20);
    // تسطيح ما أُرسل: كل رسالة من الـ٢٠ موجودة بترتيبها بالضبط
    const flat = lastClaude().flatMap((m) => String(m.content).split("\n")).filter((x) => x !== mod.HISTORY_START_NOTE);
    expect(flat).toEqual(window.map((w) => w.b));
    expect(lastClaude().at(-1)).toEqual({ role: "user", content: "م26\nم27" });   // م26 واردة أيضاً ⇒ دور واحد
  });
});

// ============================================================
describe("NO_REPLY والردود الفارغة والمكرّرة", () => {
  it("NO_REPLY ⇒ لا إرسال، لا حفظ، لا خطأ؛ ثم رسالة جديدة من الزبون ⇒ ردّ طبيعي", async () => {
    const t = seedThread();
    db.onInsert = (table, row) => {
      if (table === "social_agent_messages" && row.external_mid === "mid.g") say(t, "out", "تفضل اسأل");
    };
    claudeReplies.push(` ${mod.NO_REPLY} `);
    await call(inbound("mid.g", "هلو"));
    expect(sent).toEqual([]);
    expect(db.rows("mkt_event_errors")).toHaveLength(0);
    const outsAfterNoReply = out().length;

    db.onInsert = undefined;
    claudeReplies.push("عدنا شقق ١٢٠ و١٥٠ متر.");
    await call(inbound("mid.h", "عندكم شقق؟"));
    expect(lastClaude().at(-1)).toEqual({ role: "user", content: "عندكم شقق؟" });
    expect(JSON.stringify(lastClaude())).not.toContain(mod.NO_REPLY);   // لا أثر لـNO_REPLY في السجلّ
    expect(sent).toEqual(["عدنا شقق ١٢٠ و١٥٠ متر."]);
    expect(out()).toHaveLength(outsAfterNoReply + 1);
  });

  it("ردّ فارغ أو مطابق لآخر ما أرسلته الصفحة ⇒ لا يُرسل", async () => {
    const t = seedThread();
    say(t, "in", "سؤال"); say(t, "out", "المختص راح يتصل بيك");
    claudeReplies.push("   ");
    await call(inbound("mid.i", "؟"));
    claudeReplies.push("المختص راح يتصل بيك");
    await call(inbound("mid.j", "متى؟"));
    expect(sent).toEqual([]);
    expect(out()).toHaveLength(1);
  });

  it("finalReply: يزيل وسم الموظف إن قلّده النموذج، ويرفض NO_REPLY داخل نصّ", () => {
    expect(mod.finalReply(`${mod.STAFF_LABEL}أهلاً`, null)).toBe("أهلاً");
    expect(mod.finalReply(`ما يحتاج ردّ ${mod.NO_REPLY}`, null)).toBeNull();
    expect(mod.finalReply("نص", "نص ")).toBeNull();
    expect(mod.finalReply("نص جديد", "نص")).toBe("نص جديد");
  });
});

// ============================================================
describe("buildHistory — ضمانات لكل تسلسل ممكن", () => {
  it("كل تسلسل حتى ٨ رسائل (وارد/صادر/موظف): ينتهي بـuser، يبدأ بـuser، يتناوب، ولا يضيع نصّ ولا يتغيّر ترتيبه", () => {
    const kinds = [{ direction: "in", model: null }, { direction: "out", model: "claude" }, { direction: "out", model: "human" }] as const;
    let checked = 0;
    for (let n = 1; n <= 8; n++) {
      for (let code = 0; code < 3 ** n; code++) {
        const rows = Array.from({ length: n }, (_, i) => {
          const k = kinds[Math.floor(code / 3 ** i) % 3];
          return { direction: k.direction, model: k.model, body: `#${i}` } as { direction: "in" | "out"; body: string; model: string | null };
        });
        const msgs = mod.buildHistory(rows);
        expect(msgs[0].role).toBe("user");
        expect(msgs.at(-1)!.role).toBe("user");
        for (let i = 1; i < msgs.length; i++) expect(msgs[i].role).not.toBe(msgs[i - 1].role);
        const bodies = msgs.flatMap((m) => String(m.content).split("\n"))
          .filter((x) => x !== mod.HISTORY_START_NOTE && x !== mod.PENDING_NOTE)
          .map((x) => x.replace(mod.STAFF_LABEL, ""));
        expect(bodies).toEqual(rows.map((r) => r.body));
        checked++;
      }
    }
    expect(checked).toBe(9840);
  });
});

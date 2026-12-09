// ============================================================
// social-agent — مصدر المعرفة (sql/247: بنك معلومات المشاريع)
//
// • 247 مطبّقة: التعليمات تُبنى من agent_project_knowledge (المكتوب للوكيل + خطط الدفع والوحدات من النظام)،
//   بنطاق الصفحة نفسه، ومعها قاعدة «(من النظام) يغلب المكتوب».
// • 247 غير مطبّقة (أو الدالّة تفشل): الرجوع إلى social_agent_kb كما في v6 حرفياً — فالنشر قبل الهجرة آمن.
// لا شبكة ولا قاعدة حقيقية.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runToEnd } from "./drive-timers";
import { createHmac } from "node:crypto";
import { FakeDb } from "./fake-supabase";

const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const GRAPH = "https://graph.facebook.com/v21.0";
const ENV: Record<string, string> = {
  META_APP_SECRET: "test-app-secret", META_VERIFY_TOKEN: "v", ANTHROPIC_API_KEY: "k",
  SUPABASE_URL: "http://fake.supabase", SUPABASE_SERVICE_ROLE_KEY: "s",
};
const PAGE_ID = "1000000001";
const CUSTOMER = "9000000009";
const P_LAMAC = "44444444-4444-4444-8444-444444444444";
const P_OCR = "55555555-5555-4555-8555-555555555555";
const RULE = "ما عنوانه «(من النظام)» محدّث تلقائياً";

type Handler = (req: Request) => Promise<Response>;
const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
let handler: Handler;
let db: FakeDb;
let systems: string[];

const signed = (body: unknown) => {
  const raw = JSON.stringify(body);
  const sig = "sha256=" + createHmac("sha256", ENV.META_APP_SECRET).update(raw).digest("hex");
  return new Request("https://fake.supabase/functions/v1/social-agent", { method: "POST", body: raw, headers: { "x-hub-signature-256": sig } });
};
const hello = (mid: string) =>
  signed({ object: "page", entry: [{ id: PAGE_ID, messaging: [{ sender: { id: CUSTOMER }, recipient: { id: PAGE_ID }, message: { mid, text: "شكد سعر الشقة؟" } }] }] });

function freshDb(): FakeDb {
  const d = new FakeDb();
  d.seed("social_agent_pages", [{
    page_id: PAGE_ID, ig_account_id: null, brand_name: "تلال العقارية", persona: null, project_ids: null,
    default_project_id: null, integration_id: "i", assign_to: null, is_active: true,
  }]);
  d.seed("social_agent_settings", [{ key: "enabled", value: true }, { key: "model", value: "claude-sonnet-5-5" }]);
  d.seed("projects", [{ id: P_LAMAC, name: "لاماك", status: "نشط" }, { id: P_OCR, name: "OCR", status: "نشط" }]);
  d.seed("social_agent_kb", [{ id: "kb1", project_id: P_LAMAC, topic: "الأسعار", content: "نص قديم من social_agent_kb", is_active: true }]);
  d.rpcs.mkt_integration_secret = () => "PAGE_TOKEN";
  return d;
}

const bank = [
  { project_id: null, topic: "نظرة عامة — عن تلال", content: "شركة تسويق عقاري", source: "مكتوب" },
  { project_id: P_LAMAC, topic: "الموقع", content: "الكرادة قرب الجسر\nرابط: https://maps.example/x", source: "مكتوب" },
  { project_id: P_LAMAC, topic: "خطط الدفع المعتمدة (من النظام)", content: "خطة «تقسيط 3 سنوات»\n- دفعة توقيع العقد: 20% عند توقيع العقد", source: "النظام" },
  { project_id: P_OCR, topic: "الوحدات والمساحات (من النظام)", content: "- شقة: المساحات من 120 إلى 150 م²، متوفر حالياً", source: "النظام" },
];

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  await import("../social-agent/index.ts");
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  db = freshDb();
  g.__fakeSupabase = db;
  systems = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === ANTHROPIC) {
      systems.push(String(JSON.parse(String(init!.body)).system));
      return new Response(JSON.stringify({ content: [{ type: "text", text: "تمام" }], stop_reason: "end_turn", usage: {} }), { status: 200 });
    }
    if (url === `${GRAPH}/${PAGE_ID}/messages`) return new Response(JSON.stringify({ message_id: "m" }), { status: 200 });
    return new Response("{}", { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const rpcArgs = () => db.rpcCalls.filter((c) => c.name === "agent_project_knowledge").map((c) => c.args);

describe("social-agent — بنك معلومات المشاريع (247)", () => {
  it("247 مطبّقة: التعليمات من agent_project_knowledge لا من social_agent_kb، مجمّعة بالمشروع، ومعها قاعدة «من النظام»", async () => {
    db.rpcs.agent_project_knowledge = () => bank;
    await runToEnd(() => handler(hello("mid.1")));
    expect(rpcArgs()).toEqual([{ p_project_ids: null }]);
    const s = systems[0];
    expect(s).toContain("## عن الشركة\n• نظرة عامة — عن تلال: شركة تسويق عقاري");
    expect(s).toContain("## لاماك\n• الموقع: الكرادة قرب الجسر\nرابط: https://maps.example/x\n• خطط الدفع المعتمدة (من النظام): خطة «تقسيط 3 سنوات»");
    expect(s).toContain("## OCR\n• الوحدات والمساحات (من النظام): - شقة: المساحات من 120 إلى 150 م²");
    expect(s).not.toContain("نص قديم من social_agent_kb");
    expect(s).toContain(RULE);
  });

  it("صفحة مقيّدة بمشروع: النطاق يُمرَّر للدالّة، وما خارجه لا يدخل حتى لو أعادته", async () => {
    Object.assign(db.rows("social_agent_pages")[0], { project_ids: [P_LAMAC] });
    db.rpcs.agent_project_knowledge = () => bank;
    await runToEnd(() => handler(hello("mid.2")));
    expect(rpcArgs()).toEqual([{ p_project_ids: [P_LAMAC] }]);
    const s = systems[0];
    expect(s).toContain("## لاماك");
    expect(s).not.toContain("## OCR");
  });

  it("247 غير مطبّقة (الدالّة غير موجودة): الرجوع إلى social_agent_kb كما في v6، بلا قاعدة «من النظام»", async () => {
    await runToEnd(() => handler(hello("mid.3")));     // rpc غير مركّبة ⇒ خطأ كما لو لم تُطبَّق 247
    expect(rpcArgs()).toHaveLength(1);
    const s = systems[0];
    expect(s).toContain("## لاماك\n• الأسعار: نص قديم من social_agent_kb");
    expect(s).not.toContain(RULE);
  });

  it("الدالّة تعيد مصفوفة فارغة: لا رجوع للقديم (البنك فارغ فعلاً) ⇒ «لا توجد معلومات مسجّلة بعد»", async () => {
    db.rpcs.agent_project_knowledge = () => [];
    await runToEnd(() => handler(hello("mid.4")));
    expect(systems[0]).toContain("(لا توجد معلومات مسجّلة بعد)");
    expect(systems[0]).not.toContain("نص قديم");
  });
});

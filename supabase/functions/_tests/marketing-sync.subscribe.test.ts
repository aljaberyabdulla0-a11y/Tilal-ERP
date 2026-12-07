// ============================================================
// marketing-sync — subscribe_page («اشترك الصفحة بالليدات»).
//
// محاكي Meta يتصرّف كالحقيقي: POST /{page}/subscribed_apps «يستبدل» حقول التطبيق صاحب الرمز
// (هذا ما جعل النسخة السابقة خطِرة: subscribed_fields=leadgen وحدها كانت تُسقط messages).
// لا نداء حقيقي لـMeta: fetch كلّه محاكى، والقاعدة وهمية.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-supabase";

const GRAPH = "https://graph.facebook.com/v21.0";
const ENV: Record<string, string> = {
  SUPABASE_URL: "http://fake.supabase", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon",
};
const PAGE = "616439258208904";
const OUR_APP = "2403190073841388";        // «Tilal Social Agent» — صاحب الرمز
const OTHER_APP = "999000111";
const INTEG = "11111111-1111-4111-8111-111111111111";
const STORED_TOKEN = "STORED-SECRET-TOKEN-abc123";
const PAGE_TOKEN = "DERIVED-PAGE-TOKEN-xyz789";

type Handler = (req: Request) => Promise<Response>;
const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
let handler: Handler;
let db: FakeDb;

/** حالة Meta المحاكاة */
class Meta {
  apps = new Map<string, { name: string; fields: string[] }>([
    [OUR_APP, { name: "Tilal Social Agent", fields: ["messages", "messaging_postbacks"] }],
    [OTHER_APP, { name: "تطبيق آخر", fields: ["feed"] }],
  ]);
  calls: { method: string; url: string; auth: string | null; body?: string }[] = [];
  failListBefore = false;                  // GET subscribed_apps يفشل (قبل POST)
  failApp = false;                         // GET /app يفشل
  failListAfter = false;                   // GET subscribed_apps يفشل بعد POST
  postIgnoresField: string | null = null;  // Meta يقبل POST لكن يسقط حقلاً (للتحقّق)
  private posted = false;

  fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization");
    this.calls.push({ method, url, auth, body: init?.body ? String(init.body) : undefined });
    const path = url.slice(GRAPH.length + 1).split("?")[0];
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    const err = (status: number, message: string) => new Response(JSON.stringify({ error: { message, code: 190 } }), { status });

    if (path === PAGE && method === "GET") return ok({ name: "تلال العقارية", access_token: PAGE_TOKEN, id: PAGE });
    if (path === "app") return this.failApp ? err(500, "app lookup failed") : ok({ id: OUR_APP, name: "Tilal Social Agent" });
    if (path === `${PAGE}/subscribed_apps` && method === "GET") {
      if ((this.posted ? this.failListAfter : this.failListBefore)) return err(500, "temporarily unavailable");
      return ok({ data: [...this.apps].map(([id, a]) => ({ id, name: a.name, subscribed_fields: [...a.fields] })) });
    }
    if (path === `${PAGE}/subscribed_apps` && method === "POST") {
      this.posted = true;
      const fields = (new URLSearchParams(String(init?.body)).get("subscribed_fields") ?? "").split(",").filter(Boolean);
      const appOfToken = auth === `Bearer ${PAGE_TOKEN}` ? OUR_APP : null;
      if (!appOfToken) return err(403, "token");
      // استبدال — كما يفعل Meta
      this.apps.set(appOfToken, { name: this.apps.get(appOfToken)?.name ?? "app", fields: fields.filter((f) => f !== this.postIgnoresField) });
      return ok({ success: true });
    }
    return err(404, `unexpected ${method} ${path}`);
  };

  posts() { return this.calls.filter((c) => c.method === "POST"); }
}

let meta: Meta;

const subscribe = (integration = INTEG) => handler(new Request("https://fake.supabase/functions/v1/marketing-sync", {
  method: "POST",
  headers: { "content-type": "application/json", Authorization: "Bearer user-jwt" },
  body: JSON.stringify({ mode: "subscribe_page", integration_id: integration }),
}));
const run = async () => {
  const res = await subscribe();
  return { status: res.status, body: await res.json() as { message?: string; error?: string } };
};

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  await import("../marketing-sync/index.ts");
});

beforeEach(() => {
  db = new FakeDb();
  db.seed("mkt_integrations", [{ id: INTEG, provider: "meta", name: "Meta", page_ref: PAGE, is_active: true, mapping: {} }]);
  db.rpcs.is_marketing_manager = () => true;
  db.rpcs.mkt_integration_secret = () => STORED_TOKEN;
  g.__fakeSupabase = db;
  meta = new Meta();
  vi.stubGlobal("fetch", vi.fn(meta.fetch));
});
afterEach(() => vi.unstubAllGlobals());

// ============================================================
describe("subscribe_page — يضيف leadgen ولا يحذف شيئاً", () => {
  it("يضيف leadgen مع الإبقاء على messages وmessaging_postbacks؛ POST واحد بالقائمة كاملة", async () => {
    const r = await run();
    expect(r.status).toBe(200);
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(["messages", "messaging_postbacks", "leadgen"]);
    expect(meta.posts()).toHaveLength(1);
    expect(new URLSearchParams(meta.posts()[0].body).get("subscribed_fields")).toBe("messages,messaging_postbacks,leadgen");
    expect(r.body.message).toContain("مع الإبقاء على: messages، messaging_postbacks");
  });

  it("يحافظ على أي حقول إضافية (message_echoes، feed، message_reads…) بترتيبها", async () => {
    meta.apps.get(OUR_APP)!.fields = ["messages", "message_echoes", "messaging_postbacks", "feed", "message_reads"];
    await run();
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(["messages", "message_echoes", "messaging_postbacks", "feed", "message_reads", "leadgen"]);
  });

  it("الترتيب: قراءة ⇒ POST ⇒ قراءة للتحقّق (GET بعد POST)", async () => {
    await run();
    const seq = meta.calls.map((c) => `${c.method} ${c.url.slice(GRAPH.length + 1).split("?")[0]}`);
    expect(seq).toEqual([
      `GET ${PAGE}`, "GET app", `GET ${PAGE}/subscribed_apps`, `POST ${PAGE}/subscribed_apps`, `GET ${PAGE}/subscribed_apps`,
    ]);
  });

  it("leadgen موجود مسبقاً ⇒ لا POST (idempotent)، والتشغيل الثاني بعد نجاح الأول لا يرسل شيئاً", async () => {
    await run();
    expect(meta.posts()).toHaveLength(1);
    const second = await run();
    expect(second.status).toBe(200);
    expect(second.body.message).toContain("مشتركة بالليدات مسبقاً");
    expect(meta.posts()).toHaveLength(1);
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(["messages", "messaging_postbacks", "leadgen"]);
  });

  it("لا يغيّر اشتراكات التطبيقات الأخرى، ولا يضيف حقولها إلى تطبيقنا", async () => {
    await run();
    expect(meta.apps.get(OTHER_APP)!.fields).toEqual(["feed"]);
    expect(meta.apps.get(OUR_APP)!.fields).not.toContain("feed");
    expect(meta.posts().every((p) => p.auth === `Bearer ${PAGE_TOKEN}`)).toBe(true);   // POST برمز تطبيقنا فقط
  });

  it("تطبيقنا غير مشترك أصلاً ⇒ POST بـleadgen وحده (لا حقول سابقة تُفقد)", async () => {
    meta.apps.delete(OUR_APP);
    const r = await run();
    expect(r.status).toBe(200);
    expect(new URLSearchParams(meta.posts()[0].body).get("subscribed_fields")).toBe("leadgen");
    expect(meta.apps.get(OTHER_APP)!.fields).toEqual(["feed"]);
  });
});

// ============================================================
describe("subscribe_page — الإيقاف الآمن", () => {
  it("فشل قراءة الاشتراكات ⇒ 502 بلا أي POST", async () => {
    meta.failListBefore = true;
    const r = await run();
    expect(r.status).toBe(502);
    expect(r.body.error).toContain("تعذّرت قراءة الاشتراكات الحالية — لم يُرسل أي تعديل");
    expect(meta.posts()).toHaveLength(0);
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(["messages", "messaging_postbacks"]);
  });

  it("فشل معرفة التطبيق صاحب الرمز (GET /app) ⇒ 502 بلا أي POST", async () => {
    meta.failApp = true;
    const r = await run();
    expect(r.status).toBe(502);
    expect(meta.posts()).toHaveLength(0);
  });

  it("التحقّق بعد POST (Mock): Meta أسقط حقلاً ⇒ خطأ صريح يذكر الحقل الناقص", async () => {
    meta.postIgnoresField = "messaging_postbacks";
    const r = await run();
    expect(r.status).toBe(502);
    expect(r.body.error).toContain("تحقّق فاشل بعد الاشتراك: حقول غير موجودة الآن: messaging_postbacks");
    expect(meta.posts()).toHaveLength(1);                                    // لا POST إضافي آلي
  });

  it("فشل قراءة التحقّق بعد POST ⇒ خطأ يطلب المراجعة (لا يُدّعى النجاح)", async () => {
    meta.failListAfter = true;
    const r = await run();
    expect(r.status).toBe(502);
    expect(r.body.error).toContain("تعذّرت قراءة النتيجة للتحقّق");
  });

  it("ليس مدير تسويق ⇒ 403 بلا أي نداء لـMeta", async () => {
    db.rpcs.is_marketing_manager = () => false;
    const res = await subscribe();
    expect(res.status).toBe(403);
    expect(meta.calls).toHaveLength(0);
  });

  it("لا يظهر أي رمز في الردود ولا في السجلّات ولا في الروابط", async () => {
    const logs: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); }));
    const bodies: string[] = [];
    for (const setup of [() => {}, () => { meta.failListBefore = true; }, () => { meta.postIgnoresField = "messages"; }]) {
      meta = new Meta(); setup(); vi.stubGlobal("fetch", vi.fn(meta.fetch));
      bodies.push(JSON.stringify((await run()).body));
      expect(meta.calls.every((c) => !c.url.includes(STORED_TOKEN) && !c.url.includes(PAGE_TOKEN))).toBe(true);
    }
    spies.forEach((s) => s.mockRestore());
    const everything = [...bodies, ...logs, JSON.stringify(db.tables)].join("\n");
    expect(everything).not.toContain(STORED_TOKEN);
    expect(everything).not.toContain(PAGE_TOKEN);
  });
});

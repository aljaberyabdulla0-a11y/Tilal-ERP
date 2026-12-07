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
  // ترقيم GET subscribed_apps كما في Graph: data + paging.next (برابط يحمل access_token مثل Meta الحقيقي)
  pageSize: number | null = null;          // null = القائمة كلها في صفحة واحدة
  failListPage: number | null = null;      // رقم صفحة (من 1) تفشل قراءتها قبل POST
  nextFor: ((page: number, after: number) => unknown) | null = null;   // تحوير paging.next
  dataFor: ((page: number, rows: Record<string, unknown>[]) => unknown) | null = null;   // تحوير data
  private posted = false;

  /** يعيد ترتيب القائمة: n تطبيقات أخرى قبل تطبيقنا ثم OTHER_APP ثم m بعده */
  layout(before: number, afterN = 0) {
    const ours = this.apps.get(OUR_APP), other = this.apps.get(OTHER_APP);
    const filler = (p: string, n: number) => Array.from({ length: n }, (_, i) => [`${p}${i}`, { name: `filler ${p}${i}`, fields: ["feed"] }] as const);
    this.apps = new Map([
      ...filler("8000", before),
      ...(ours ? [[OUR_APP, ours] as const] : []),
      ...(other ? [[OTHER_APP, other] as const] : []),
      ...filler("9000", afterN),
    ]);
  }
  listGets() { return this.calls.filter((c) => c.method === "GET" && c.url.includes("/subscribed_apps")); }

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
      const all = [...this.apps].map(([id, a]) => ({ id, name: a.name, subscribed_fields: [...a.fields] } as Record<string, unknown>));
      const size = this.pageSize ?? Math.max(all.length, 1);
      const after = Number(new URL(url).searchParams.get("after") ?? 0);
      const page = Math.floor(after / size) + 1;
      if (!this.posted && this.failListPage === page) return err(500, `page ${page} unavailable`);
      const rows = all.slice(after, after + size);
      const body: Record<string, unknown> = { data: this.dataFor ? this.dataFor(page, rows) : rows };
      if (this.pageSize !== null && after + size < all.length) {
        body.paging = {
          cursors: { before: String(after), after: String(after + size) },
          next: this.nextFor ? this.nextFor(page, after + size)
            : `${GRAPH}/${PAGE}/subscribed_apps?access_token=${PAGE_TOKEN}&limit=${size}&after=${after + size}`,
        };
      }
      return ok(body);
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

// ============================================================
// الترقيم: GET /{page}/subscribed_apps على صفحات. قراءة الأولى وحدها كانت تظنّ تطبيقنا غير مشترك
// إن لم يظهر فيها ⇒ POST بـleadgen وحده ⇒ يسقط messages. الآن: كل الصفحات أو لا POST.
describe("subscribe_page — الترقيم (paging.next)", () => {
  const postedFields = () => new URLSearchParams(meta.posts()[0].body).get("subscribed_fields");
  const before = () => ["messages", "messaging_postbacks"];

  it("تطبيقنا في الصفحة الأولى (والقائمة أطول) ⇒ تُقرأ كل الصفحات ثم POST بالحقول كاملة", async () => {
    meta.layout(0, 5); meta.pageSize = 2;                       // 7 تطبيقات ⇒ 4 صفحات
    const r = await run();
    expect(r.status).toBe(200);
    expect(postedFields()).toBe("messages,messaging_postbacks,leadgen");
    expect(meta.apps.get(OUR_APP)!.fields).toEqual([...before(), "leadgen"]);
    const seq = meta.calls.map((c) => c.method + (c.url.includes("/subscribed_apps") ? " list" : ""));
    expect(seq.slice(2)).toEqual(["GET list", "GET list", "GET list", "GET list", "POST list", "GET list", "GET list", "GET list", "GET list"]);
  });

  it("تطبيقنا في الصفحة الثانية ⇒ يُعثر عليه، وmessages باقٍ", async () => {
    meta.layout(3); meta.pageSize = 3;                          // تطبيقنا الرابع ⇒ الصفحة 2
    const r = await run();
    expect(r.status).toBe(200);
    expect(postedFields()).toBe("messages,messaging_postbacks,leadgen");
    expect(r.body.message).toContain("مع الإبقاء على: messages، messaging_postbacks");
  });

  it("تطبيقنا في صفحة متأخرة (الخامسة من سبع) ⇒ يُعثر عليه، وmessages باقٍ", async () => {
    meta.layout(12, 6); meta.pageSize = 3;                      // الفهرس 12 ⇒ الصفحة 5؛ المجموع 20 ⇒ 7 صفحات
    const r = await run();
    expect(r.status).toBe(200);
    expect(postedFields()).toBe("messages,messaging_postbacks,leadgen");
    expect(meta.apps.get(OUR_APP)!.fields).toEqual([...before(), "leadgen"]);
    expect(meta.listGets().filter((c) => !c.url.includes("after=")).length).toBe(2);   // الأولى قبل POST وبعده
    expect(meta.listGets()).toHaveLength(14);                   // 7 قبل POST + 7 للتحقّق
  });

  it("تطبيقنا غير موجود بعد قراءة كل الصفحات ⇒ POST بـleadgen وحده بعد آخر صفحة لا قبلها", async () => {
    meta.apps.delete(OUR_APP); meta.layout(4, 4); meta.pageSize = 2;   // 9 تطبيقات ⇒ 5 صفحات
    const r = await run();
    expect(r.status).toBe(200);
    expect(postedFields()).toBe("leadgen");
    const firstPost = meta.calls.findIndex((c) => c.method === "POST");
    expect(meta.calls.slice(0, firstPost).filter((c) => c.url.includes("/subscribed_apps"))).toHaveLength(5);
    expect(meta.calls[firstPost - 1].url).toContain("after=8");   // آخر صفحة قُرئت قبل POST
  });

  it("فشل قراءة صفحة لاحقة ⇒ 502 بلا أي POST، والحقول كما هي", async () => {
    meta.layout(0, 8); meta.pageSize = 2; meta.failListPage = 3;   // تطبيقنا في الأولى، الثالثة تفشل
    const r = await run();
    expect(r.status).toBe(502);
    expect(r.body.error).toContain("تعذّرت قراءة الاشتراكات الحالية — لم يُرسل أي تعديل");
    expect(r.body.error).toContain("الصفحة 3");
    expect(meta.posts()).toHaveLength(0);
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(before());
  });

  it("فشل الصفحة الأخيرة تحديداً ⇒ لا POST", async () => {
    meta.layout(2, 3); meta.pageSize = 2; meta.failListPage = 4;    // 7 تطبيقات ⇒ 4 صفحات
    expect((await run()).status).toBe(502);
    expect(meta.posts()).toHaveLength(0);
  });

  it("messages وmessaging_postbacks وleadgen موجودة مسبقاً (في الصفحة الثالثة) ⇒ لا POST", async () => {
    meta.apps.get(OUR_APP)!.fields = ["messages", "messaging_postbacks", "leadgen"];
    meta.layout(4, 2); meta.pageSize = 2;
    const r = await run();
    expect(r.status).toBe(200);
    expect(r.body.message).toContain("مشتركة بالليدات مسبقاً");
    expect(meta.posts()).toHaveLength(0);
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(["messages", "messaging_postbacks", "leadgen"]);
  });

  it("messages وحده دون leadgen (في الصفحة الثانية) ⇒ POST messages,leadgen", async () => {
    meta.apps.get(OUR_APP)!.fields = ["messages"];
    meta.layout(2); meta.pageSize = 2;
    const r = await run();
    expect(r.status).toBe(200);
    expect(postedFields()).toBe("messages,leadgen");
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(["messages", "leadgen"]);
  });

  it("لا تكرار: حقول مكرّرة، وتطبيقنا يظهر في صفحتين ⇒ كل حقل مرة واحدة", async () => {
    meta.apps.get(OUR_APP)!.fields = ["messages", "messages", "messaging_postbacks"];
    meta.layout(1, 3); meta.pageSize = 2;
    meta.dataFor = (page, rows) => page === 3
      ? [...rows, { id: OUR_APP, name: "Tilal Social Agent", subscribed_fields: ["messaging_postbacks", "message_echoes", "messages"] }]
      : rows;
    const r = await run();
    expect(r.status).toBe(200);
    const sent = postedFields()!.split(",");
    expect(sent).toEqual(["messages", "messaging_postbacks", "message_echoes", "leadgen"]);
    expect(new Set(sent).size).toBe(sent.length);
  });

  it("الرمز لا يُرسل في الرابط: access_token يُحذف من paging.next ويبقى في الترويسة فقط", async () => {
    meta.layout(5, 5); meta.pageSize = 2;
    await run();
    const pages = meta.listGets().filter((c) => c.url.includes("after="));
    expect(pages.length).toBeGreaterThan(0);
    for (const c of meta.calls) expect(c.url).not.toContain(PAGE_TOKEN);
    for (const c of meta.listGets()) expect(c.url).not.toContain("access_token");   // حُذف من paging.next
    expect(pages.every((c) => c.auth === `Bearer ${PAGE_TOKEN}` && c.url.includes("limit=2"))).toBe(true);
  });
});

describe("subscribe_page — الترقيم: ردود مريبة ⇒ توقّف بلا POST", () => {
  const stopped = async (contains: string) => {
    const r = await run();
    expect(r.status).toBe(502);
    expect(r.body.error).toContain("لم يُرسل أي تعديل");
    expect(r.body.error).toContain(contains);
    expect(meta.posts()).toHaveLength(0);
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(["messages", "messaging_postbacks"]);
    expect(JSON.stringify(r.body)).not.toContain(PAGE_TOKEN);
  };

  it("paging.next إلى نطاق غير graph.facebook.com ⇒ لا يُطلب ولا يُرسل الرمز إليه", async () => {
    meta.layout(4); meta.pageSize = 2;
    meta.nextFor = (_p, after) => `https://graph.facebook.com.evil.example/v21.0/${PAGE}/subscribed_apps?after=${after}`;
    await stopped("لا يشير إلى اشتراكات هذه الصفحة");
    expect(meta.calls.some((c) => c.url.includes("evil"))).toBe(false);
  });

  it("paging.next بـhttp بدل https ⇒ توقّف", async () => {
    meta.layout(4); meta.pageSize = 2;
    meta.nextFor = (_p, after) => `http://graph.facebook.com/v21.0/${PAGE}/subscribed_apps?after=${after}`;
    await stopped("لا يشير إلى اشتراكات هذه الصفحة");
  });

  it("paging.next إلى حافة أو صفحة أخرى ⇒ توقّف", async () => {
    meta.layout(4); meta.pageSize = 2;
    meta.nextFor = (_p, after) => `${GRAPH}/123456/subscribed_apps?after=${after}`;
    await stopped("لا يشير إلى اشتراكات هذه الصفحة");
  });

  it("paging.next ليس رابطاً ⇒ توقّف", async () => {
    meta.layout(4); meta.pageSize = 2;
    meta.nextFor = () => 42;
    await stopped("غير صالح");
  });

  it("paging.next يعيد الصفحة نفسها (دوران) ⇒ توقّف", async () => {
    meta.layout(6); meta.pageSize = 2;
    meta.nextFor = () => `${GRAPH}/${PAGE}/subscribed_apps?access_token=${PAGE_TOKEN}&limit=2&after=2`;
    await stopped("صفحة سبق قراءتها");
  });

  it("أكثر من 50 صفحة ⇒ توقّف (لا قراءة بلا نهاية)", async () => {
    meta.layout(60); meta.pageSize = 1;
    await stopped("أطول من 50 صفحة");
    expect(meta.listGets()).toHaveLength(50);
  });

  it("صفحة لاحقة بلا مصفوفة data ⇒ توقّف (لا تُعدّ فارغة)", async () => {
    meta.layout(0, 4); meta.pageSize = 2;
    meta.dataFor = (page, rows) => (page === 2 ? undefined : rows);
    await stopped("الصفحة 2 من التطبيقات المشتركة بلا قائمة data");
  });

  it("تطبيقنا بلا subscribed_fields ⇒ توقّف (لا قائمة افتراضية ولا leadgen وحده)", async () => {
    meta.layout(2); meta.pageSize = 2;
    meta.dataFor = (_p, rows) => rows.map((r) => (r.id === OUR_APP ? { id: OUR_APP, name: "Tilal Social Agent" } : r));
    await stopped("لا تُفترض قائمة");
  });
});

describe("subscribe_page — الترقيم لا يمسّ التكامل الحالي ولا المرشّح", () => {
  const CAND = "22222222-2222-4222-8222-222222222222";

  it("التكامل الحالي: صفّه في القاعدة لا يتغيّر بعد اشتراك مُرقَّم", async () => {
    meta.layout(3, 3); meta.pageSize = 2;
    const snapshot = JSON.stringify(db.tables.mkt_integrations);
    expect((await run()).status).toBe(200);
    expect(JSON.stringify(db.tables.mkt_integrations)).toBe(snapshot);
  });

  it("المرشّح (معطّل) ⇒ 403 قبل Vault وقبل أي نداء لـMeta، حتى مع قائمة مُرقَّمة", async () => {
    db.seed("mkt_integrations", [{ id: CAND, provider: "meta", name: "Tilal Meta Candidate", page_ref: PAGE, is_active: false, is_candidate: true, mapping: {} }]);
    let secretReads = 0;
    db.rpcs.mkt_integration_secret = () => { secretReads++; return STORED_TOKEN; };
    meta.layout(3, 3); meta.pageSize = 2;
    const res = await subscribe(CAND);
    expect(res.status).toBe(403);
    expect(secretReads).toBe(0);
    expect(meta.calls).toHaveLength(0);
    expect(meta.apps.get(OUR_APP)!.fields).toEqual(["messages", "messaging_postbacks"]);
  });
});

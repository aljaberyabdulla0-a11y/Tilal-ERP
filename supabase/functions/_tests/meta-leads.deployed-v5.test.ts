// ============================================================
// إعادة إنتاج عطل الإنتاج على النسخة المنشورة نفسها (meta-leads v5 = الإيداع 9dbdce5 — _snapshots/meta-leads.v5.deployed.ts)
//
// على الإنتاج: pg_cron يرسل كل ١٥ دقيقة {"mode":"retry"} بترويسة x-cron-secret إلى meta-leads،
// فيردّ 401 "invalid signature" (net._http_response، ٣٦٤٨ مرة منذ ٢٠٢٦-١٠-٢٨). هذه الحالات تثبت السبب.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV, MetaState, freshDb, cronRequest, signed, leadgenEvent, lead, intake, CRON_OK } from "./meta-graph-mock";
import type { FakeDb } from "./fake-supabase";

type Handler = (req: Request) => Promise<Response>;
const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
let handler: Handler;
let db: FakeDb;
let meta: MetaState;

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  await import("../_snapshots/meta-leads.v5.deployed.ts");
});
beforeEach(() => {
  ({ db } = freshDb());
  g.__fakeSupabase = db;
  meta = new MetaState();
  vi.stubGlobal("fetch", vi.fn(meta.fetch));
});
afterEach(() => vi.unstubAllGlobals());

describe("meta-leads v5 المنشورة — سبب العطل", () => {
  it("طلب المجدول بسرّ صحيح ⇒ 401 \"invalid signature\" (لا فرع للمجدول في v5)", async () => {
    const res = await handler(cronRequest(CRON_OK));
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("invalid signature");
    expect(meta.calls).toHaveLength(0);                       // لا إعادة محاولة ولا كنس
    expect(db.rpcCalls.find((c) => c.name === "mkt_cron_secret_ok")).toBeUndefined();
  });

  it("لا «احفظ أولاً»: فشل Graph (403) ⇒ الليد لا يُحفظ إطلاقاً — سطر خطأ فقط", async () => {
    meta.leads.set("L1", lead("L1", "07701234567"));
    meta.leadForbidden = true;                                 // رمز الإنتاج الحالي بلا leads_retrieval
    const res = await handler(signed(leadgenEvent("L1")));
    expect(res.status).toBe(200);
    expect(intake(db)).toHaveLength(0);                        // لا صفّ يُعاد — يضيع ما لم يُكنَس
    expect(db.rows("mkt_event_errors")).toEqual([expect.objectContaining({ source: "meta-leads", message: expect.stringContaining("Meta 403") })]);
  });

  it("عند نجاح Graph تعمل v5: صفّ واحد وتحويل واحد", async () => {
    meta.leads.set("L2", lead("L2", "07701234567"));
    await handler(signed(leadgenEvent("L2")));
    await handler(signed(leadgenEvent("L2")));
    expect(intake(db)).toHaveLength(1);
    expect(intake(db)[0]).toMatchObject({ status: "مُحوَّل", external_id: "L2" });
  });
});

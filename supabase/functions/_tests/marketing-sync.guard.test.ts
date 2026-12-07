// ============================================================
// marketing-sync: refusing candidate (246) and disabled integrations in every mode, inside the edge function itself.
//
// The function is run as it is, against the fake database and a Meta mock (no network). Every request is a
// direct API request: hiding the buttons plays no part here. "Rejected" means: 403, and none of the following
// happened: mkt_sync_begin, mkt_integration_secret (Vault), or any fetch to Meta.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./fake-supabase";

const GRAPH = "https://graph.facebook.com/v21.0";
const ENV: Record<string, string> = { SUPABASE_URL: "http://fake.supabase", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon" };
const PAGE = "616439258208904";
const APP = "2403190073841388";
const CRON = "cron-ok";

// The integrations: the current one (like c4b062d0), an active ads integration, a candidate, a disabled one,
// another provider, and a «rogue» row (active + candidate, which the 246 constraint forbids) to test the function guard on its own
const CUR = "c4b062d0-0000-4000-8000-000000000001";
const ADS = "a0000000-0000-4000-8000-000000000002";
const CAND = "99999999-9999-4999-8999-999999999999";
const OFF = "0ff00000-0000-4000-8000-000000000004";
const GOOGLE = "60000000-0000-4000-8000-000000000005";
const ROGUE = "e0000000-0000-4000-8000-000000000006";

type Handler = (req: Request) => Promise<Response>;
const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
let handler: Handler;
let db: FakeDb;
let fetchCalls: { method: string; url: string }[];
let secretFor: string[];
let fields: string[];

const req = (body: unknown, headers: Record<string, string> = { Authorization: "Bearer user-jwt" }) =>
  handler(new Request("https://fake.supabase/functions/v1/marketing-sync", {
    method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body),
  }));
const json = async (res: Response) => ({ status: res.status, body: await res.json() as { error?: string; message?: string; results?: { name: string; ok: boolean; error?: string }[] } });
const rpcNames = () => db.rpcCalls.map((c) => c.name);

/** Nothing happened: no log, no Vault, no Meta */
function expectUntouched() {
  expect(secretFor).toEqual([]);
  expect(fetchCalls).toEqual([]);
  expect(rpcNames()).not.toContain("mkt_sync_begin");
  expect(rpcNames()).not.toContain("mkt_integration_secret");
}

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  await import("../marketing-sync/index.ts");
});

beforeEach(() => {
  db = new FakeDb();
  const base = { mapping: {}, last_sync_at: null, account_id: null, account_ref: null, page_ref: null };
  db.seed("mkt_integrations", [
    { ...base, id: CUR, provider: "meta", name: "تلال ماسنجر", page_ref: PAGE, is_active: true, is_candidate: false, sync_frequency: "يدوي" },
    { ...base, id: ADS, provider: "meta", name: "إعلانات", account_ref: "act_123", account_id: "acc-1", is_active: true, is_candidate: false, sync_frequency: "يومي" },
    { ...base, id: CAND, provider: "meta", name: "Tilal Meta Candidate", page_ref: PAGE, is_active: false, is_candidate: true, sync_frequency: "يدوي" },
    { ...base, id: OFF, provider: "meta", name: "معطّل", account_ref: "act_999", account_id: "acc-2", page_ref: "123456789", is_active: false, is_candidate: false, sync_frequency: "كل ساعة" },
    { ...base, id: GOOGLE, provider: "google_ads", name: "Google", is_active: true, is_candidate: false, sync_frequency: "يومي" },
    { ...base, id: ROGUE, provider: "meta", name: "مرشّح فعّال (مستحيل بعد 246)", account_ref: "act_777", account_id: "acc-3", page_ref: PAGE, is_active: true, is_candidate: true, sync_frequency: "كل ساعة" },
  ]);
  secretFor = [];
  fields = ["messages", "messaging_postbacks"];
  db.rpcs.is_marketing_manager = () => true;
  db.rpcs.can_write_marketing = () => true;
  db.rpcs.mkt_cron_secret_ok = ({ p_secret }) => p_secret === CRON;
  db.rpcs.mkt_integration_secret = ({ p_integration }) => { secretFor.push(String(p_integration)); return `TOKEN-${p_integration}`; };
  db.rpcs.mkt_sync_begin = () => 1;
  db.rpcs.mkt_sync_finish = () => null;
  db.rpcs.mkt_import_metrics = () => ({ ok: 0, failed: 0 });
  g.__fakeSupabase = db;

  fetchCalls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    fetchCalls.push({ method, url });
    const path = url.slice(GRAPH.length + 1).split("?")[0];
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (path === "act_123") return ok({ currency: "USD", name: "حساب" });
    if (path === "act_123/insights") return ok({ data: [] });
    if (path === PAGE && method === "GET") return ok({ name: "تلال العقارية", access_token: "PAGE-TOKEN" });
    if (path === "app") return ok({ id: APP, name: "Tilal Social Agent" });
    if (path === `${PAGE}/subscribed_apps` && method === "GET") return ok({ data: [{ id: APP, subscribed_fields: [...fields] }] });
    if (path === `${PAGE}/subscribed_apps` && method === "POST") {
      fields = (new URLSearchParams(String(init?.body)).get("subscribed_fields") ?? "").split(",");
      return ok({ success: true });
    }
    return new Response(JSON.stringify({ error: { message: `unexpected ${method} ${path}` } }), { status: 404 });
  }));
});
afterEach(() => vi.unstubAllGlobals());

// ============================================================
describe("candidate (246): refused in every mode, before Vault and Meta", () => {
  it("manual sync with a candidate ⇒ 403, nothing read or sent", async () => {
    const r = await json(await req({ mode: "manual", integration_id: CAND }));
    expect(r.status).toBe(403);
    expect(r.body.error).toContain("مرشّح");
    expectUntouched();
  });

  it("page subscription with a candidate ⇒ 403, no POST to Meta", async () => {
    const r = await json(await req({ mode: "subscribe_page", integration_id: CAND }));
    expect(r.status).toBe(403);
    expect(r.body.error).toContain("مرشّح");
    expectUntouched();
    expect(fields).toEqual(["messages", "messaging_postbacks"]);
  });

  it("no way round it: no mode (= manual), an unknown mode, or extra fields in the body", async () => {
    expect((await req({ integration_id: CAND })).status).toBe(403);
    expect((await req({ mode: "sync", integration_id: CAND })).status).toBe(400);
    expect((await req({ mode: "SUBSCRIBE_PAGE", integration_id: CAND })).status).toBe(400);
    // Whatever the body says about the row, the guard reads the row from the database (service_role)
    expect((await req({ mode: "manual", integration_id: CAND, is_active: true, is_candidate: false })).status).toBe(403);
    expect((await req({ mode: "subscribe_page", integration_id: CAND, is_candidate: false })).status).toBe(403);
    expectUntouched();
  });

  it("the function guard stands on its own: even an active candidate (forbidden by the 246 constraint) is refused", async () => {
    expect((await req({ mode: "manual", integration_id: ROGUE })).status).toBe(403);
    expect((await req({ mode: "subscribe_page", integration_id: ROGUE })).status).toBe(403);
    expectUntouched();
  });
});

describe("a disabled integration: refused in every mode", () => {
  it("manual sync and subscription with a disabled integration ⇒ 403 «معطّل», nothing read or sent", async () => {
    for (const mode of ["manual", "subscribe_page", undefined]) {
      const r = await json(await req({ mode, integration_id: OFF }));
      expect(r.status).toBe(403);
      expect(r.body.error).toContain("معطّل");
    }
    expectUntouched();
  });

  it("scheduled: candidates and disabled integrations are not in the targets, even when hourly and due", async () => {
    const r = await json(await req({ mode: "scheduled" }, { "x-cron-secret": CRON }));
    expect(r.status).toBe(200);
    expect(r.body.results!.map((x) => x.name).sort()).toEqual(["Google", "إعلانات"].sort());
    expect(secretFor).toEqual([ADS]);                           // Vault: the active ads integration only
    expect(secretFor).not.toContain(CAND);
    expect(secretFor).not.toContain(ROGUE);
    expect(secretFor).not.toContain(OFF);
    expect(fetchCalls.every((c) => c.url.includes("act_123"))).toBe(true);
  });
});

describe("the current integration and the other providers: unchanged", () => {
  it("subscribing the current integration (c4b062d0) works as before: read ⇒ POST with every field ⇒ verify", async () => {
    const r = await json(await req({ mode: "subscribe_page", integration_id: CUR }));
    expect(r.status).toBe(200);
    expect(secretFor).toEqual([CUR]);
    expect(fields).toEqual(["messages", "messaging_postbacks", "leadgen"]);
    expect(fetchCalls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("manual sync of an active ads integration works as before (Vault ⇒ Graph ⇒ log)", async () => {
    const r = await json(await req({ mode: "manual", integration_id: ADS }));
    expect(r.status).toBe(200);
    expect(secretFor).toEqual([ADS]);
    expect(rpcNames()).toEqual(expect.arrayContaining(["can_write_marketing", "mkt_sync_begin", "mkt_integration_secret", "mkt_import_metrics", "mkt_sync_finish"]));
    expect(fetchCalls.map((c) => c.url.slice(GRAPH.length + 1).split("?")[0])).toEqual(["act_123", "act_123/insights"]);
  });

  it("another provider (Google, active): same answer as before 246, not refused by the guard", async () => {
    const r = await json(await req({ mode: "manual", integration_id: GOOGLE }));
    expect(r.status).toBe(502);
    expect(r.body.message).toContain("موصّل google_ads غير مبني بعد");
    expect(secretFor).toEqual([]);
  });

  it("permissions unchanged: a user without marketing write ⇒ 403 before the integration is even read", async () => {
    db.rpcs.can_write_marketing = () => false;
    db.rpcs.is_marketing_manager = () => false;
    expect((await req({ mode: "manual", integration_id: ADS })).status).toBe(403);
    expect((await req({ mode: "subscribe_page", integration_id: CUR })).status).toBe(403);
    expectUntouched();
  });

  it("before 246 (no is_candidate column): an active integration still works; a disabled one is refused", async () => {
    for (const r of db.rows("mkt_integrations")) delete r.is_candidate;
    expect((await req({ mode: "subscribe_page", integration_id: CUR })).status).toBe(200);
    secretFor = []; fetchCalls = []; db.rpcCalls = [];
    expect((await req({ mode: "manual", integration_id: OFF })).status).toBe(403);
    expectUntouched();
  });
});

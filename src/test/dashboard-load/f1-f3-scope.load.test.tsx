// ============================================================
// F1 (حدّ التزامن) و F3 (قراءة المشاريع) — تحقّقٌ إضافيّ بالعميل الحقيقي (createClient):
//   F1: ≤ ٤ لكل تحميل، لا مشاركة بين المستخدمين، تحرير الخانة بعد النجاح والفشل والرمي،
//       ولا أثر على صفحاتٍ أخرى ولا على route handlers (خارج نطاق طلب العرض).
//   F3: عميل المستخدم نفسه (رمزه)، لا مشاركة بين المستخدمين، نفس معالجة الأخطاء، لا بيانات قديمة.
// ============================================================
import { beforeAll, describe, expect, it, vi } from "vitest";
import { als, type RequestCtx } from "./request-ctx";
import { FakeNet, persona, reactFetchDedupe, SUPABASE_URL, type Persona } from "./harness";

let RL: typeof import("@/lib/request-limit");
let SB: typeof import("@/lib/supabase/server");
let D: typeof import("@/lib/dashboard/data");
let CR: typeof import("@/lib/crm-reporting");
let FU: typeof import("@/lib/client-followups");

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
  vi.spyOn(console, "error").mockImplementation(() => {});
  RL = await import("@/lib/request-limit");
  SB = await import("@/lib/supabase/server");
  D = await import("@/lib/dashboard/data");
  CR = await import("@/lib/crm-reporting");
  FU = await import("@/lib/client-followups");
});

function inRequest<T>(p: Persona, fn: () => Promise<T>): Promise<T> {
  const session = JSON.stringify({
    access_token: p.token, refresh_token: "rt", token_type: "bearer",
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: p.id, aud: "authenticated", role: "authenticated" },
  });
  const ctx: RequestCtx = { memo: new Map(), cookies: new Map([["sb-mockref-auth-token", session]]), token: p.token, fetchCache: new Map(), logical: 0 };
  return als.run(ctx, fn);
}

/** n طلبات rpc مختلفة (POST — لا يزيلها React) بعميل الخادم */
const burst = async (n: number) => {
  const sb = await SB.createClient();
  return Promise.all(Array.from({ length: n }, (_, i) => sb.rpc("my_account_active", { i })));
};
const peakOf = (net: FakeNet, p: Persona) => net.peakByToken.get(p.token) ?? 0;

describe("F1: نطاق الحدّ", () => {
  it("صفحة اللوحة (limitDbConcurrency) ≤ ٤، وصفحةٌ أخرى في نفس الوقت بلا حدّ", async () => {
    const a = persona("admin", 500), b = persona("admin", 501);
    const net = new FakeNet(new Map([[a.token, a], [b.token, b]]), { latency: () => 30 });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    await Promise.all([
      inRequest(a, async () => { RL.limitDbConcurrency(RL.DASHBOARD_DB_CONCURRENCY); await burst(12); }),
      inRequest(b, async () => { await burst(12); }), // صفحة أخرى: لا تستدعي limitDbConcurrency
    ]);
    expect(peakOf(net, a)).toBe(4);
    expect(peakOf(net, b)).toBe(12);
  });

  it("route handler / إجراء خارج نطاق طلب العرض: لا حدّ ولا نطاق مشترك", async () => {
    const p = persona("admin", 502);
    const net = new FakeNet(new Map([[p.token, p]]), { latency: () => 30 });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    // داخل طلب لوحة مفعَّل الحدّ…
    await inRequest(p, async () => { RL.limitDbConcurrency(4); await burst(8); });
    // …ثم نداءٌ خارج أيّ طلب عرض (كما في route handler): نطاقٌ جديد بلا محدِّد
    expect(RL.getRequestLimitScope().limiter).toBeNull();
    const scopeA = RL.getRequestLimitScope(), scopeB = RL.getRequestLimitScope();
    expect(scopeA).not.toBe(scopeB); // لا تخزين خارج الطلب ← لا مشاركة
    const f = RL.scopedFetch(scopeA);
    const before = net.log.length;
    await Promise.all(Array.from({ length: 9 }, (_, i) => f(`${SUPABASE_URL}/rest/v1/rpc/my_account_active`, {
      method: "POST", body: JSON.stringify({ i }), headers: { authorization: `Bearer ${p.token}` },
    })));
    const mine = net.log.slice(before);
    const ev = mine.flatMap((r) => [[r.start, 1], [r.end, -1]] as const).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let cur = 0, peak = 0;
    for (const [, d] of ev) { cur += d; peak = Math.max(peak, cur); }
    expect(peak).toBe(9);
  });

  it("لا مشاركة بين المستخدمين: ٣ تحميلات متزامنة، كلٌّ ≤ ٤ ومجموعها > ٤", async () => {
    const ps = [persona("admin", 503), persona("supervisor", 504), persona("employee", 505)];
    const net = new FakeNet(new Map(ps.map((p) => [p.token, p])), { latency: () => 30 });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    await Promise.all(ps.map((p) => inRequest(p, async () => { RL.limitDbConcurrency(4); await burst(10); })));
    for (const p of ps) expect(peakOf(net, p)).toBe(4);
    expect(net.peakAll).toBeGreaterThan(4);
    expect(net.peakAll).toBeLessThanOrEqual(12);
  });

  it("تحرير الخانة بعد النجاح والفشل (500) والرمي (fetch failed) — لا تعليق", async () => {
    const p = persona("admin", 506);
    const net = new FakeNet(new Map([[p.token, p]]), { latency: () => 15, fail: (k) => (k === "rpc:boom" ? { status: 500, body: { message: "x" } } : null) });
    let n = 0;
    vi.stubGlobal("fetch", reactFetchDedupe(async (i, init) => {
      if (String(typeof i === "string" ? i : (i as URL).href ?? (i as Request).url).includes("/rpc/throw")) {
        n++; await new Promise((r) => setTimeout(r, 5)); throw new TypeError("fetch failed");
      }
      return net.fetch(i, init);
    }));
    const out = await Promise.race([
      inRequest(p, async () => {
        const lim = RL.limitDbConcurrency(4);
        const sb = await SB.createClient();
        const rs = await Promise.all(Array.from({ length: 24 }, (_, i) =>
          i % 3 === 0 ? sb.rpc("boom", { i }) : i % 3 === 1 ? sb.rpc("throw", { i }) : sb.rpc("my_account_active", { i })));
        return { rs, active: lim.active, queued: lim.queued, peak: lim.peak };
      }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("hang")), 10_000)),
    ]);
    expect(out.active).toBe(0);
    expect(out.queued).toBe(0);
    expect(out.peak).toBe(4);
    expect(n).toBe(8);
    expect(out.rs.filter((r) => r.error).length).toBe(16); // 500 و fetch failed يصلان خطأً كما هما
    expect(out.rs.filter((r) => !r.error && r.data === true).length).toBe(8);
  });
});

describe("F3: قراءة المشاريع", () => {
  const rowsFor = (who: Persona | undefined) =>
    who?.role === "admin" ? [{ id: "p-a", name: "ألف" }, { id: "p-b", name: "باء" }] : [{ id: "p-b", name: "باء" }];

  it("ثلاثة مستهلكين في تحميلٍ واحد = طلبٌ واحد برمز المستخدم نفسه، ونفس الأسماء للجميع", async () => {
    const p = persona("supervisor", 600);
    const net = new FakeNet(new Map([[p.token, p]]), { table: (t, who) => (t === "projects" ? rowsFor(who) : undefined) });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    const [opts, labels, fu] = await inRequest(p, () => Promise.all([D.getProjectOptions(), CR.getDimLabels(), FU.getMyFollowUps()]));
    const proj = net.log.filter((q) => q.key === "table:projects");
    expect(proj.length).toBe(1);
    expect(proj[0].token).toBe(p.token); // عميل المستخدم ← RLS المستخدم
    expect(opts).toEqual([{ id: "p-b", name: "باء" }]);
    expect(Array.from(labels.project)).toEqual([["p-b", "باء"]]);
    expect(fu.ready).toBe(true);
  });

  it("لا مشاركة بين المستخدمين: كلٌّ يرى صفوفه هو، بطلبه هو", async () => {
    const a = persona("admin", 601), s = persona("supervisor", 602);
    const net = new FakeNet(new Map([[a.token, a], [s.token, s]]), { table: (t, who) => (t === "projects" ? rowsFor(who) : undefined) });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    const [ra, rs] = await Promise.all([inRequest(a, () => D.getProjectOptions()), inRequest(s, () => D.getProjectOptions())]);
    expect(ra.map((r) => r.id)).toEqual(["p-a", "p-b"]);
    expect(rs.map((r) => r.id)).toEqual(["p-b"]);
    expect(net.log.filter((q) => q.key === "table:projects").map((q) => q.token).sort()).toEqual([a.token, s.token].sort());
  });

  it("لا بيانات قديمة: تحميلٌ ثانٍ يقرأ من جديد ويرى التغيير", async () => {
    const p = persona("admin", 603);
    let rows = [{ id: "p-1", name: "قديم" }];
    const net = new FakeNet(new Map([[p.token, p]]), { table: (t) => (t === "projects" ? rows : undefined) });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    const first = await inRequest(p, () => D.getProjectOptions());
    rows = [{ id: "p-1", name: "جديد" }, { id: "p-2", name: "ثانٍ" }];
    const second = await inRequest(p, () => D.getProjectOptions());
    expect(first).toEqual([{ id: "p-1", name: "قديم" }]);
    expect(second).toEqual(rows);
    expect(net.log.filter((q) => q.key === "table:projects").length).toBe(2);
  });

  it("الفشل كما كان: قائمة فارغة وخرائط فارغة ومتابعاتي جاهزة — لا رمي ولا صفوفٌ مخترعة", async () => {
    const p = persona("admin", 604);
    const net = new FakeNet(new Map([[p.token, p]]), { fail: (k) => (k === "table:projects" ? { status: 500, body: { code: "57014", message: "timeout" } } : null) });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    const [opts, labels, fu] = await inRequest(p, () => Promise.all([D.getProjectOptions(), CR.getDimLabels(), FU.getMyFollowUps()]));
    expect(opts).toEqual([]);
    expect(labels.project.size).toBe(0);
    expect(fu.ready).toBe(true); // متابعاتي لم تكن تفشل بفشل المشاريع، ولا تفشل الآن
    expect(fu.projects).toEqual([]);
  });
});

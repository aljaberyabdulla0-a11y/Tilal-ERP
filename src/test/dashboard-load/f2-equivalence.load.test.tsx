// ============================================================
// F2 — دمج مجاميع المؤشّرات والمبيعات: تطابقٌ سلوكيّ كامل مع الطلب المنفرد.
//
// المرجع «قبل» = crm_report_query(own) وحده كما يقرؤه التطبيق (rows[0]?.metrics ?? {}).
// «بعد»       = projectTotals(own, union, نتيجة الاتحاد).
// النموذج engine-model.ts يعيد دلالة المحرّك (having bool_or + full join + النسب)،
// فتظهر فيه «لا صف» حيث تظهر في الإنتاج. التطابق بـ toStrictEqual: نفس المفاتيح ونفس
// القيم ونفس null/الغياب — لا مجرّد تطابقٍ رقمي.
// ============================================================
import { beforeAll, describe, expect, it, vi } from "vitest";
import { als, type RequestCtx } from "./request-ctx";
import { FakeNet, persona, reactFetchDedupe, SUPABASE_URL, type Persona } from "./harness";
import { asApp, randomDataset, reportQueryModel, rng, type Dataset } from "./engine-model";
import { SCENARIOS, SCENARIO_PROJECT, scopedDataset } from "./scenarios";

type Data = typeof import("@/lib/dashboard/data");
let D: Data;
let EXEC: string[];
const TEAM = ["REVENUE", "WON_DEALS", "NEW_LEADS", "WIN_RATE_COMMERCIAL", "RESERVATIONS", "TOTAL_ACTIVITIES", "OVERDUE", "SLA_BREACH_OPEN"];
const VIEWER = ["REVENUE", "WON_DEALS", "RESERVATIONS", "WIN_RATE_COMMERCIAL", "NEW_LEADS", "OPEN_LEADS"];

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
  vi.spyOn(console, "error").mockImplementation(() => {});
  D = await import("@/lib/dashboard/data");
  EXEC = (await import("@/app/dashboard/_sections/kpis")).EXEC_METRICS;
  // supervisor.tsx لا يصدّر TEAM_METRICS: نتحقّق أن النسخة هنا هي نفسها
  const src = (await import("node:fs")).readFileSync("src/app/dashboard/_views/supervisor.tsx", "utf8");
  expect(src).toContain(`const TEAM_METRICS = ${JSON.stringify(TEAM).replace(/,/g, ", ")};`);
});

/** المستهلكون في اللوحات: [own, shareWith] كما في executive.tsx و supervisor.tsx */
const pairs = () => [
  { name: "admin KPIs", own: EXEC, share: D.SALES_TOTAL_METRICS },
  { name: "admin Sales", own: D.SALES_TOTAL_METRICS, share: EXEC },
  { name: "supervisor KPIs", own: TEAM, share: D.SALES_TOTAL_METRICS },
  { name: "supervisor Sales", own: D.SALES_TOTAL_METRICS, share: TEAM },
];

const before = (own: string[], ds: Dataset) => asApp(reportQueryModel(own, ds));
const after = (own: string[], share: string[], ds: Dataset) => {
  const union = D.metricsUnion(own, share);
  return D.projectTotals(own, union, asApp(reportQueryModel(union, ds)));
};

// ---------- ١) فحصٌ شامل على صفوفٍ عشوائية ----------
describe("F2: الاستخراج = الطلب المنفرد (كل الحالات)", () => {
  it("canShare صحيح للمستهلكين الأربعة، وخاطئ حيث لا يُضمن", () => {
    for (const p of pairs()) expect(D.canShare(p.own, D.metricsUnion(p.own, p.share))).toBe(true);
    // WEIGHTED_PIPELINE بلا شاهد: لا يُشارَك مع اتحادٍ يضيف مقاييس state أخرى
    expect(D.canShare(EXEC, D.metricsUnion(EXEC, ["OVERDUE"]))).toBe(false);
    // مقياسٌ غير معروف هنا
    expect(D.canShare(["CALLS"], ["CALLS", "WON_DEALS"])).toBe(false);
    // own ليس جزءاً من الاتحاد
    expect(D.canShare(["WON_DEALS"], ["REVENUE"])).toBe(false);
    // REVENUE شاهده WON_DEALS — إن غاب من الاتحاد فلا مشاركة
    expect(D.canShare(["REVENUE"], ["REVENUE", "NEW_LEADS"])).toBe(false);
    expect(D.canShare(["REVENUE"], ["NEW_LEADS", "REVENUE", "WON_DEALS"])).toBe(true);
  });

  it("٢٠٠٠٠ مجموعة صفوف × ٤ مستهلكين: تطابقٌ تام (مفاتيح + قيم + لا صف)", () => {
    const rand = rng(20261215);
    let absentBefore = 0, partial = 0, n = 0;
    for (let i = 0; i < 20000; i++) {
      const ds = randomDataset(rand);
      for (const p of pairs()) {
        const b = before(p.own, ds), a = after(p.own, p.share, ds);
        n++;
        if (Object.keys(b).length === 0) absentBefore++;
        else if (p.own.some((m) => !(m in b))) partial++; // صفٌّ بجزءٍ واحد (events أو state)
        if (JSON.stringify(a) !== JSON.stringify(b)) expect({ case: p.name, ds, after: a }).toStrictEqual({ case: p.name, ds, after: b });
        expect(a).toStrictEqual(b);
      }
    }
    // الفحص يغطّي فعلاً حالات «لا صف» وحالات جزءٍ غائب
    expect(n).toBe(80000);
    expect(absentBefore).toBeGreaterThan(5000);
    expect(partial).toBeGreaterThan(1000);
  });

  it("مستهلكٌ بلا مشاركة (viewer) يبقى طلباً منفرداً حرفياً", () => {
    const rand = rng(7);
    for (let i = 0; i < 2000; i++) {
      const ds = randomDataset(rand);
      expect(D.projectTotals(VIEWER, VIEWER, before(VIEWER, ds))).toStrictEqual(before(VIEWER, ds));
    }
  });
});

// ---------- ٢) حالاتٌ مسمّاة: ما يراه المستخدم ----------
describe("F2: حالاتٌ مسمّاة — نفس العرض حرفياً", () => {
  for (const [name, ds] of Object.entries(SCENARIOS)) {
    it(name, () => {
      for (const p of pairs()) expect(after(p.own, p.share, ds)).toStrictEqual(before(p.own, ds));
    });
  }

  it("لا أحداث مبيعات (حالة المشرف للشهر الحالي): المبيعات «لا صف» ← «—» لا 0", () => {
    const s = after(D.SALES_TOTAL_METRICS, TEAM, SCENARIOS.noSalesEvents);
    expect(s).toStrictEqual({});
    // بينما الاتحاد نفسه فيه 0 — هذا ما كان F2 الأوّل يعرضه خطأً
    expect(asApp(reportQueryModel(D.metricsUnion(TEAM, D.SALES_TOTAL_METRICS), SCENARIOS.noSalesEvents)).WON_DEALS).toBe(0);
  });

  it("صفرٌ فعليّ يبقى صفراً (ليس «—»)", () => {
    const s = after(D.SALES_TOTAL_METRICS, EXEC, SCENARIOS.actualZeros);
    expect(s.WON_DEALS).toBe(1);
    expect(s.SALES_COMPLETED).toBe(0);
    expect(s.AVG_DEAL_VALUE).toBe(0);
    const k = after(EXEC, D.SALES_TOTAL_METRICS, SCENARIOS.actualZeros);
    expect(k.REVENUE).toBe(0);
    expect(k.WEIGHTED_PIPELINE).toBe(0);
    expect(k.OPEN_LEADS).toBe(0);
  });

  it("بعض المقاييس دون غيرها: الحجوزات فقط", () => {
    expect(after(D.SALES_TOTAL_METRICS, EXEC, SCENARIOS.someMetricsOnly)).toStrictEqual({ WON_DEALS: 0, RESERVATIONS: 1, SALES_COMPLETED: 0, AVG_DEAL_VALUE: null });
  });

  it("بيعٌ مكتمل وحده: المؤشّرات وحدها «لا صف» رغم أن الاتحاد له صف", () => {
    expect(after(EXEC, D.SALES_TOTAL_METRICS, SCENARIOS.saleCompletedOnly)).toStrictEqual({});
    expect(after(D.SALES_TOTAL_METRICS, EXEC, SCENARIOS.saleCompletedOnly).SALES_COMPLETED).toBe(1);
  });

  it("state وحده: مفاتيح الأحداث غائبة (كما وحدها) والنسبة null", () => {
    const k = after(TEAM, D.SALES_TOTAL_METRICS, SCENARIOS.stateOnly);
    expect(k).toStrictEqual({ OVERDUE: 1, SLA_BREACH_OPEN: 0, WIN_RATE_COMMERCIAL: null });
  });
});

// ---------- ٣) على مستوى الشبكة: عدد الاستدعاءات + القيم لكل دور وفترة ومُرشِّح ----------
function inRequest<T>(p: Persona, fn: () => Promise<T>): Promise<T> {
  const session = JSON.stringify({
    access_token: p.token, refresh_token: "rt", token_type: "bearer",
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: p.id, aud: "authenticated", role: "authenticated" },
  });
  const ctx: RequestCtx = { memo: new Map(), cookies: new Map([["sb-mockref-auth-token", session]]), token: p.token, fetchCache: new Map(), logical: 0 };
  return als.run(ctx, fn);
}

const today = "2026-12-15";
const thisMonth = { from: "2026-12-01", to: "2026-12-15" }, thisPrev = { from: "2026-11-01", to: "2026-11-15" };
const lastMonth = { from: "2026-11-01", to: "2026-11-30" }, lastPrev = { from: "2026-10-01", to: "2026-10-31" };
const rqCalls = (net: FakeNet, p?: Persona) => net.log.filter((q) => q.key === "rpc:crm_report_query" && (!p || q.token === p.token));

const PROJECT = SCENARIO_PROJECT;

describe("F2: على الشبكة — استدعاءان بدل ثلاثة، ونفس النتائج", () => {
  const cases = [
    { name: "الشهر الحالي", range: thisMonth, prev: thisPrev, filters: {} },
    { name: "الشهر السابق", range: lastMonth, prev: lastPrev, filters: {} },
    { name: "مُرشِّح مشروع", range: thisMonth, prev: thisPrev, filters: { project: [PROJECT] } },
  ];
  for (const role of ["admin", "supervisor", "employee"] as const) {
    for (const c of cases) {
      it(`${role} — ${c.name}`, async () => {
        const p = persona(role, 300);
        const net = new FakeNet(new Map([[p.token, p]]), { engine: scopedDataset });
        vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
        for (const own of [EXEC, TEAM]) {
          const n0 = rqCalls(net).length;
          const was = await inRequest(p, async () => {
            const [k, s] = await Promise.all([
              D.engineCompare(own, c.range, c.prev, c.filters, today),
              D.engineTotals(D.SALES_TOTAL_METRICS, c.range, c.filters, today),
            ]);
            return { k, s };
          });
          const n1 = rqCalls(net).length;
          const now = await inRequest(p, async () => {
            const [k, s] = await Promise.all([
              D.engineCompare(own, c.range, c.prev, { ...c.filters }, today, D.SALES_TOTAL_METRICS),
              D.engineTotalsShared(D.SALES_TOTAL_METRICS, own, c.range, c.filters, today),
            ]);
            return { k, s };
          });
          expect(n1 - n0).toBe(3);
          expect(rqCalls(net).length - n1).toBe(2);
          expect(now).toStrictEqual(was);
        }
      });
    }
  }
});

describe("F2: الحدود", () => {
  it("ترتيب مفاتيح المُرشِّح وترتيب المقاييس لا يكسران الدمج، وأيّ اختلافٍ يفصل الاستدعاءين", async () => {
    const p = persona("supervisor", 201);
    const net = new FakeNet(new Map([[p.token, p]]), { engine: () => SCENARIOS.salesData });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    const r = thisMonth;
    await inRequest(p, () => Promise.all([
      D.engineTotalsShared(["WON_DEALS"], ["REVENUE"], r, { a: 1, b: "x" }, today),
      D.engineTotalsShared(["REVENUE"], ["WON_DEALS"], r, { b: "x", a: 1 }, today),
    ]));
    expect(rqCalls(net).length).toBe(1);
    await inRequest(p, () => Promise.all([
      D.engineTotalsShared(["WON_DEALS"], ["REVENUE"], r, { a: 1 }, today),
      D.engineTotalsShared(["WON_DEALS"], ["REVENUE"], r, { a: 2 }, today),
      D.engineTotalsShared(["WON_DEALS"], ["REVENUE"], { ...r, to: "2026-12-14" }, { a: 1 }, today),
      D.engineTotalsShared(["WON_DEALS"], ["REVENUE"], r, { a: 1 }, "2026-12-16"), // اليوم يغيّر current/snapshot
    ]));
    expect(rqCalls(net).length).toBe(1 + 4);
  });

  it("canShare خاطئ ← طلبٌ منفرد كما كان (لا تخمين)", async () => {
    const p = persona("admin", 205);
    const net = new FakeNet(new Map([[p.token, p]]), { engine: () => SCENARIOS.salesData });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    const got = await inRequest(p, () => D.engineTotalsShared(EXEC, ["OVERDUE"], thisMonth, {}, today));
    const sent = JSON.parse(rqCalls(net)[0].body);
    expect(sent.p_metrics).toEqual(EXEC);
    expect(got).toStrictEqual({ ok: true, data: asApp(reportQueryModel(EXEC, SCENARIOS.salesData)) });
  });

  it("لا مشاركة بين المستخدمين ولا بين تحميلين", async () => {
    const a = persona("admin", 202), s = persona("supervisor", 203);
    const net = new FakeNet(new Map([[a.token, a], [s.token, s]]), { engine: scopedDataset });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    const go = (p: Persona) => inRequest(p, () => D.engineTotalsShared(D.SALES_TOTAL_METRICS, EXEC, thisMonth, {}, today));
    const [ra, rs] = await Promise.all([go(a), go(s)]);
    await go(a);
    expect(rqCalls(net, a).length).toBe(2);
    expect(rqCalls(net, s).length).toBe(1);
    expect(ra).toStrictEqual({ ok: true, data: before(D.SALES_TOTAL_METRICS, SCENARIOS.salesData) });
    expect(rs).toStrictEqual({ ok: true, data: {} }); // المشرف: لا أحداث مبيعات ← «—»
  });

  it("الفشل يصل للطرفين كما هو (لا قيمٌ صفرية مخترعة)", async () => {
    const p = persona("admin", 204);
    const net = new FakeNet(new Map([[p.token, p]]), { fail: (k) => (k === "rpc:crm_report_query" ? { status: 500, body: { code: "57014", message: "statement timeout" } } : null) });
    vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
    const [k, s] = await inRequest(p, () => Promise.all([
      D.engineCompare(EXEC, thisMonth, null, {}, today, D.SALES_TOTAL_METRICS),
      D.engineTotalsShared(D.SALES_TOTAL_METRICS, EXEC, thisMonth, {}, today),
    ]));
    expect(k.ok).toBe(false);
    expect(s.ok).toBe(false);
    expect(rqCalls(net).length).toBe(1);
  });
});

// ============================================================
// قياس تحميل /dashboard للأدوار الثلاثة — قبل/بعد F1–F4 (2026-12-15).
//
// LOAD_LABEL=before|after   (الافتراضي after) — «before» يشغّل نفس الملف على
//                            نسخة HEAD فيقيس فقط بلا شروط F1–F4.
// LOAD_OUT=<مجلد>            حيث تُكتب القياسات والنصّ المعروض لكل دور.
// ============================================================
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeNet, loadDashboard, persona, reactFetchDedupe, stats, SUPABASE_URL, type NetOptions, type Persona } from "./harness";

const LABEL = process.env.LOAD_LABEL ?? "after";
const AFTER = LABEL !== "before";
const OUT = process.env.LOAD_OUT ?? path.join(os.tmpdir(), "tilal-dashboard-load");
fs.mkdirSync(OUT, { recursive: true });

type Mods = Parameters<typeof loadDashboard>[1];
let mods: Mods;
const report: Record<string, unknown> = {};

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T09:00:00Z") });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const Layout = (await import("@/app/dashboard/layout")).default as Mods["Layout"];
  const Page = (await import("@/app/dashboard/page")).default as Mods["Page"];
  mods = { Layout, Page };
});

afterAll(() => {
  fs.writeFileSync(path.join(OUT, `${LABEL}-report.json`), JSON.stringify(report, null, 2));
});

function netFor(ps: Persona[], opts?: NetOptions) {
  const net = new FakeNet(new Map(ps.map((p) => [p.token, p])), opts);
  vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
  return net;
}

/** لا تحميل يعلق: مهلةٌ صريحة بدل انتظار مفتوح */
function withTimeout<T>(p: Promise<T>, ms = 15_000): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`hang > ${ms}ms`)), ms))]);
}

const ROLES = ["admin", "supervisor", "employee"] as const;
const expected = {
  admin: { rq: 7 },
  supervisor: { rq: 6 },
  employee: { rq: null as number | null },
};

describe(`dashboard load [${LABEL}]`, () => {
  for (const role of ROLES) {
    it(`${role}: تحميل أوّلي — العدد والتزامن والتكرار`, async () => {
      const p = persona(role);
      const net = netFor([p]);
      const t0 = performance.now();
      const r = await withTimeout(loadDashboard(p, mods));
      const ms = Math.round(performance.now() - t0);
      const s = stats(net.log, p.token);
      fs.writeFileSync(path.join(OUT, `${LABEL}-${role}.txt`), r.text);
      fs.writeFileSync(
        path.join(OUT, `${LABEL}-${role}-requests.txt`),
        net.log.map((q) => `${q.seq}\t${q.start.toFixed(1)}\t${q.end.toFixed(1)}\t${q.status}\t${q.key}\t${q.query.slice(0, 220)}`).join("\n")
      );
      report[role] = { ...s, logicalFetchCalls: r.logical, wallMs: ms, errors: r.errors };

      expect(r.text.startsWith("CONTROL:")).toBe(false); // لا تحويل ولا 404
      expect(s.total).toBeGreaterThan(5);
      if (AFTER) {
        expect(s.peak).toBeLessThanOrEqual(4);
        expect(s.projects).toBeLessThanOrEqual(1);
        if (expected[role].rq !== null) expect(s.rq).toBe(expected[role].rq);
        // لا استعلام rpc مكرّر حرفياً في التحميل (GET المكرّر يزيله React أصلاً)
        expect(s.duplicates.filter((d) => d.q.startsWith("POST"))).toEqual([]);
      }
    });
  }

  it("إعادة التحميل: كل تحميل مستقلّ — لا ذاكرة بين تحميلين ولا بيانات قديمة", async () => {
    const p = persona("admin");
    const net = netFor([p]);
    const a = await withTimeout(loadDashboard(p, mods));
    const n1 = net.log.length;
    const b = await withTimeout(loadDashboard(p, mods));
    const n2 = net.log.length - n1;
    report.reload = { first: n1, second: n2, sameOutput: a.text === b.text };
    expect(n2).toBe(n1); // الثاني يذهب إلى القاعدة كاملاً، لا شيء من الأول
    expect(b.text).toBe(a.text);
  });

  it("مستخدمون متزامنون: نطاقات مستقلّة، ولا خلط بيانات", async () => {
    const ps = ROLES.map((r, i) => persona(r, 10 + i));
    // منفرداً أولاً — المرجع
    const solo: Record<string, string> = {};
    for (const p of ps) {
      netFor([p]);
      solo[p.role] = (await withTimeout(loadDashboard(p, mods))).text;
    }
    const net = netFor(ps);
    const outs = await withTimeout(Promise.all(ps.map((p) => loadDashboard(p, mods))));
    const per = ps.map((p) => ({ role: p.role, ...stats(net.log, p.token) }));
    report.concurrentUsers = {
      perUser: per.map(({ role, total, rq, peak }) => ({ role, total, rq, peak })),
      peakAllUsers: net.peakAll,
    };
    ps.forEach((p, i) => expect(outs[i].text).toBe(solo[p.role])); // ما رآه كلٌّ هو ما يراه وحده
    expect(net.log.every((q) => ps.some((p) => p.token === q.token))).toBe(true);
    if (AFTER) {
      for (const u of per) expect(u.peak).toBeLessThanOrEqual(4);
      expect(net.peakAll).toBeLessThanOrEqual(4 * ps.length); // حدٌّ لكل تحميل، لا قفل عام
      expect(net.peakAll).toBeGreaterThan(4); // ولا يُسلسَل مستخدمٌ خلف آخر
    }
  });

  it("معالجة الأخطاء: فشل crm_report_query (500) لا يعلّق التحميل ولا يتسرّب", async () => {
    const p = persona("admin");
    const net = netFor([p], { fail: (k) => (k === "rpc:crm_report_query" ? { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } } : null) });
    const r = await withTimeout(loadDashboard(p, mods));
    const s = stats(net.log, p.token);
    report.errorHandling = { total: s.total, peak: s.peak, rq: s.rq, sectionErrors: r.errors.length, completed: true };
    expect(r.text.startsWith("CONTROL:")).toBe(false);
    if (AFTER) expect(s.peak).toBeLessThanOrEqual(4);
  });

  it("معالجة الأخطاء: انقطاع الشبكة (fetch يرمي) لا يحجز خانات الحدّ", async () => {
    const p = persona("supervisor");
    const net = new FakeNet(new Map([[p.token, p]]));
    let n = 0;
    vi.stubGlobal("fetch", reactFetchDedupe(async (i, init) => {
      const url = String(typeof i === "string" ? i : i instanceof URL ? i.href : i.url);
      if (url.includes("/rpc/crm_report_query") && n++ % 2 === 0) {
        await new Promise((r) => setTimeout(r, 5));
        throw new TypeError("fetch failed");
      }
      return net.fetch(i, init);
    }));
    const r = await withTimeout(loadDashboard(p, mods));
    report.networkFailure = { completed: true, sectionErrors: r.errors.length, requests: net.log.length };
    expect(r.text.startsWith("CONTROL:")).toBe(false);
  });

  it("تسلسل التحميل: التخطيط ثم رأس الصفحة ثم الأقسام", async () => {
    const p = persona("admin");
    const net = netFor([p]);
    await withTimeout(loadDashboard(p, mods));
    const order = net.log.map((q) => q.key);
    const iViews = order.indexOf("rpc:my_dashboard_views");
    const iFirstRq = order.indexOf("rpc:crm_report_query");
    report.sequence = { first12: order.slice(0, 12), viewsAt: iViews, firstReportAt: iFirstRq };
    expect(iViews).toBeGreaterThanOrEqual(0);
    expect(iFirstRq).toBeGreaterThan(iViews);
  });
});

// ============================================================
// الزمن بزمن استجابة شبيه بالإنتاج (نموذج — الافتراضات مكتوبة):
//   crm_report_query ≈ ١١٠٠ مللي (متوسط 248 خارج الحادثة)، rpc أخرى ٢٥٠،
//   الجداول ٨٠، المصادقة ٦٠. «بلا مجمّع» = قاعدة خاملة بلا أيّ انتظار
//   (أفضل حالٍ لـ«قبل»)، و«مجمّع ١٠» = اتصالات PostgREST على Micro.
//   الزمن الحقيقي يتأثّر أيضاً بالمعالج المشترك — لا يُنمذَج هنا.
// ============================================================
const prodLike = (key: string) =>
  key === "rpc:crm_report_query" ? 1100 : key.startsWith("rpc:") ? 250 : key.startsWith("auth:") ? 60 : 80;

describe(`dashboard timing model [${LABEL}]`, () => {
  for (const pool of [0, 10]) {
    it(`admin وحده — ${pool ? `مجمّع ${pool}` : "بلا مجمّع"}`, async () => {
      const p = persona("admin", 50 + pool);
      const net = netFor([p], { latency: prodLike, serverPool: pool || undefined });
      const t0 = performance.now();
      await withTimeout(loadDashboard(p, mods), 60_000);
      const mine = net.log.filter((q) => q.token === p.token);
      const firstRq = mine.filter((q) => q.key === "rpc:crm_report_query").map((q) => q.end - t0).sort((a, b) => a - b)[0];
      (report.timing ??= {} as Record<string, unknown>) && ((report.timing as Record<string, unknown>)[`admin_pool${pool}`] = {
        totalMs: Math.round(performance.now() - t0),
        firstReportDoneMs: Math.round(firstRq),
        maxPoolWaitMs: Math.round(net.maxPoolWait),
      });
    });
  }

  it("حادثة 12-14 مصغّرة: ٦ تحميلات admin معاً على مجمّع ١٠", async () => {
    const ps = Array.from({ length: 6 }, (_, i) => persona("admin", 70 + i));
    const net = netFor(ps, { latency: prodLike, serverPool: 10 });
    const t0 = performance.now();
    await withTimeout(Promise.all(ps.map((p) => loadDashboard(p, mods))), 120_000);
    (report.timing as Record<string, unknown>).incident6 = {
      totalMs: Math.round(performance.now() - t0),
      maxPoolWaitMs: Math.round(net.maxPoolWait),
      requests: net.log.length,
      peakAll: net.peakAll,
    };
  });
});

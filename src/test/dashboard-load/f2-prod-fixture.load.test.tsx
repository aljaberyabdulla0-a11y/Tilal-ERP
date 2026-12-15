// ============================================================
// F2 — التكافؤ على صفوف الإنتاج الحقيقية (قراءةً فقط).
//
// المُدخل: ناتج sql/f2b_dashboard_totals_presence_prod_readonly.sql (٦ تشغيلات:
// admin/supervisor/employee × batch 1/2) محفوظاً كمصفوفة JSON خارج المستودع
// (أرقامٌ حقيقية — لا تُلتزم). التشغيل:
//   F2_PROD_FIXTURE=<path.json> npx vitest run --config vitest.dashboard.config.ts f2-prod-fixture
// بلا المتغيّر يُتخطّى الاختبار.
// ============================================================
import { beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { SUPABASE_URL } from "./harness";

const FIXTURE = process.env.F2_PROD_FIXTURE;
type M = Record<string, number | null> | null;
type Case = { n: string; from: string; to: string; state: string; filters: unknown; ue: M; ut: M; e: M; s: M; t: M };
type Run = { who: string; batch: number; defs_md5: string; cases: Case[] };

type Data = typeof import("@/lib/dashboard/data");
let D: Data;
let EXEC: string[];
const TEAM = ["REVENUE", "WON_DEALS", "NEW_LEADS", "WIN_RATE_COMMERCIAL", "RESERVATIONS", "TOTAL_ACTIVITIES", "OVERDUE", "SLA_BREACH_OPEN"];

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
  vi.spyOn(console, "error").mockImplementation(() => {});
  D = await import("@/lib/dashboard/data");
  EXEC = (await import("@/app/dashboard/_sections/kpis")).EXEC_METRICS;
});

describe.skipIf(!FIXTURE)("F2: صفوف الإنتاج (قراءةً فقط)", () => {
  it("projectTotals(own, union, نتيجة الاتحاد) === الطلب المنفرد — لكل دور وحالة ومستهلك", () => {
    const runs = JSON.parse(fs.readFileSync(FIXTURE!, "utf8")) as Run[];
    expect(runs.map((r) => `${r.who}/${r.batch}`).sort()).toEqual(
      ["admin/1", "admin/2", "employee/1", "employee/2", "supervisor/1", "supervisor/2"]
    );
    // تعريفات crm_metrics التي يعتمدها ENGINE_SHAPE لم تتغيّر منذ نُسخت
    for (const r of runs) expect(r.defs_md5).toBe(D.ENGINE_SHAPE_DEFS_MD5);

    const stats = { compared: 0, aloneNoRow: 0, unionHadRowWhenAloneNot: 0, partialRow: 0, roles: new Set<string>() };
    const failures: string[] = [];
    for (const r of runs) {
      for (const c of r.cases) {
        const consumers: [string, string[], string[], M, M][] = [
          ["admin KPIs", EXEC, D.metricsUnion(EXEC, D.SALES_TOTAL_METRICS), c.ue, c.e],
          ["admin Sales", D.SALES_TOTAL_METRICS, D.metricsUnion(EXEC, D.SALES_TOTAL_METRICS), c.ue, c.s],
          ["supervisor KPIs", TEAM, D.metricsUnion(TEAM, D.SALES_TOTAL_METRICS), c.ut, c.t],
          ["supervisor Sales", D.SALES_TOTAL_METRICS, D.metricsUnion(TEAM, D.SALES_TOTAL_METRICS), c.ut, c.s],
        ];
        for (const [name, own, union, u, alone] of consumers) {
          expect(D.canShare(own, union)).toBe(true);
          const want = alone ?? {};                         // كما يقرأ التطبيق: rows[0]?.metrics ?? {}
          const got = D.projectTotals(own, union, u ?? {});
          stats.compared++;
          stats.roles.add(r.who);
          if (!alone) stats.aloneNoRow++;
          if (!alone && u) stats.unionHadRowWhenAloneNot++;
          if (alone && own.some((m) => !(m in alone))) stats.partialRow++;
          if (JSON.stringify(sortKeys(got)) !== JSON.stringify(sortKeys(want))) {
            failures.push(`${r.who} ${c.n} ${name}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
          }
        }
      }
    }
    console.log("[F2 prod fixture]", JSON.stringify({ ...stats, roles: Array.from(stats.roles) }));
    expect(failures).toEqual([]);
    // الفحص شمل فعلاً الحالة التي كانت تتغيّر (الاتحاد له صفّ والمنفرد لا) والصفوف الجزئية
    expect(stats.unionHadRowWhenAloneNot).toBeGreaterThan(0);
    expect(stats.partialRow).toBeGreaterThan(0);
  });
});

function sortKeys(o: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
}

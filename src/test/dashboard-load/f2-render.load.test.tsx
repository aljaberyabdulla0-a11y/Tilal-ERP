// ============================================================
// F2 — العرض قبل/بعد: اللوحة كاملةً بنموذج المحرّك (لا «—» تصير 0 ولا العكس).
//
// يعرض /dashboard لكل دور × فترة × مُرشِّح × مجموعة صفوف، ويكتب النصّ المعروض إلى
// $LOAD_OUT/<LABEL>-f2-render.json. يُشغَّل مرّتين:
//   LOAD_LABEL=before على نسخة HEAD (بلا F1–F4) و LOAD_LABEL=after على شجرة العمل،
//   ثم تُقارن الملفّات نصّاً بنصّ (scripts في التقرير). لا يعتمد على كود F2.
// ============================================================
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeNet, loadDashboard, persona, reactFetchDedupe, SUPABASE_URL, type Role } from "./harness";
import { SCENARIOS, SCENARIO_PROJECT, scopedDataset } from "./scenarios";
import type { Dataset } from "./engine-model";

const LABEL = process.env.LOAD_LABEL ?? "after";
const OUT = process.env.LOAD_OUT ?? path.join(os.tmpdir(), "tilal-dashboard-load");
fs.mkdirSync(OUT, { recursive: true });

type Mods = Parameters<typeof loadDashboard>[1];
let mods: Mods;
const out: Record<string, { text: string; rq: number; errors: string[] }> = {};

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T09:00:00Z") });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mods = {
    Layout: (await import("@/app/dashboard/layout")).default as Mods["Layout"],
    Page: (await import("@/app/dashboard/page")).default as Mods["Page"],
  };
});

afterAll(() => {
  fs.writeFileSync(path.join(OUT, `${LABEL}-f2-render.json`), JSON.stringify(out, null, 1));
});

const DATA: Record<string, (args: Record<string, unknown>, role: Role | null) => Dataset> = {
  scoped: scopedDataset,
  ...Object.fromEntries(Object.entries(SCENARIOS).map(([k, ds]) => [k, () => ds])),
};
const PARAMS: Record<string, Record<string, string>> = {
  thisMonth: {},
  lastMonth: { range: "last_month" },
  project: { project: SCENARIO_PROJECT },
};

describe(`F2 render [${LABEL}]`, () => {
  for (const [dname, engine] of Object.entries(DATA)) {
    for (const role of ["admin", "supervisor", "employee"] as const) {
      it(`${dname} × ${role}`, async () => {
        for (const [pname, sp] of Object.entries(PARAMS)) {
          const p = persona(role, 400);
          const net = new FakeNet(new Map([[p.token, p]]), { engine });
          vi.stubGlobal("fetch", reactFetchDedupe(net.fetch));
          const r = await loadDashboard(p, mods, sp);
          out[`${dname}|${role}|${pname}`] = {
            text: r.text,
            rq: net.log.filter((q) => q.key === "rpc:crm_report_query").length,
            errors: r.errors,
          };
          expect(r.text.startsWith("CONTROL:")).toBe(false);
          // أخطاء الأقسام تُقارَن قبل/بعد (BrokerageSection: الشبكة الوهمية تُرجع null لـ broker_* — قيدٌ في العُدّة، نفسه في الطرفين)
        }
      });
    }
  }
});

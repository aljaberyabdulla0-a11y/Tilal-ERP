// سيناريوهات صفوفٍ لاختبار F2 (التكافؤ والعرض) — مشتركة بين ملفّات الاختبار.
import type { Role } from "./harness";
import type { Dataset, Ev, St } from "./engine-model";

export const SCENARIO_PROJECT = "11111111-1111-4111-8111-111111111111";

const ev = (type: Ev["type"], o: Partial<Ev> = {}): Ev => ({ type, ...o });
const wonEv = (value: number | null, cycle: number | null = 10): Ev => ev("stage_change", { to: "won", value, cycle });
const stRow = (o: Partial<St>): St => ({ primary: true, ...o });

export const SCENARIOS: Record<string, Dataset> = {
  salesData: { events: [wonEv(150000), wonEv(90000, 30), ev("reservation"), ev("sale_completed"), ev("lead_created"), ev("activity", { contact: true }), ev("stage_change", { to: "lost", loss: "commercial" })], state: [stRow({ leadOpen: true, stage: "open", weighted: 42000, overdue: true })] },
  noSalesEvents: { events: [ev("lead_created"), ev("lead_created"), ev("activity", { contact: true })], state: [stRow({ leadOpen: true, stage: "open", weighted: 1000, sla: true })] },
  someMetricsOnly: { events: [ev("reservation"), ev("lead_created")], state: [] },
  actualZeros: { events: [wonEv(0, 0)], state: [stRow({ leadOpen: false, stage: "open", weighted: 0 })] },
  wonWithoutValue: { events: [wonEv(null, null)], state: [] },
  stateOnly: { events: [], state: [stRow({ leadOpen: true, stage: "open", weighted: 5000, overdue: true })] },
  saleCompletedOnly: { events: [ev("sale_completed")], state: [] },
  nonContactActivityOnly: { events: [ev("activity", { contact: false }), ev("stage_change", { to: "open" })], state: [stRow({ primary: false, stage: "won" })] },
  empty: { events: [], state: [] },
};

/** صفوفٌ تختلف بالدور والفترة والمُرشِّح — كما تفعل RLS والمدى على الإنتاج */
export function scopedDataset(args: Record<string, unknown>, role: Role | null): Dataset {
  const from = String(args.p_from);
  const project = (args.p_filters as { project?: string[] } | undefined)?.project?.[0];
  if (project) return role === "employee" ? SCENARIOS.empty : SCENARIOS.someMetricsOnly;
  if (from.startsWith("2026-12")) {
    if (role === "admin") return SCENARIOS.salesData;
    if (role === "supervisor") return SCENARIOS.noSalesEvents; // حالة الإنتاج المكتشفة
    return SCENARIOS.wonWithoutValue;
  }
  if (from.startsWith("2026-11")) return role === "supervisor" ? SCENARIOS.salesData : role === "admin" ? SCENARIOS.actualZeros : SCENARIOS.stateOnly;
  return role === "admin" ? SCENARIOS.saleCompletedOnly : SCENARIOS.empty;
}


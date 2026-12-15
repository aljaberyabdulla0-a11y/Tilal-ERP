import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { reportQuery, stateModeFor } from "@/lib/crm-reporting";
import type { EngineRow } from "@/lib/report-engine";
import { bucketKeys, type DateRange } from "@/lib/report-dates";
import { toMoneyOverview, type MoneyOverview, type RawOverview } from "@/lib/money-overview";
import type { Grain } from "./period";
import { toViewsInfo, type ViewsInfo } from "./views";
import { getProjectsLookup } from "@/lib/projects-lookup";

// ============================================================
// طبقة بيانات اللوحات — نقلٌ لا حساب.
//
// ⚠️ لا تجميع لجداول كاملة هنا. كل رقم يأتي محسوباً من القاعدة:
//    • المبيعات والـCRM  ← crm_report_query (096–102) بسجلّ crm_metrics
//    • المال            ← money_overview و account_balances (112) — نفس
//                          مصدر صفحة المالية، فلا يرى المدير رقمين
//    • المخزون والنشاط والتنبيهات وملخّصي ← dashboard_* (182)
//    • الوساطة والتسويق وHR ← دوالّ وحداتها (130، 125، 165)
//
// كل دالّة تُرجع Result: نجاحٌ ببياناته أو فشلٌ برسالته. القسم الذي
// يفشل يعرض «تعذّر تحميل هذا القسم» ولا يُسقط اللوحة — ولا يعرض
// صفراً كأنه حقيقة.
// ============================================================

export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

const ok = <T,>(data: T): Result<T> => ({ ok: true, data });
const fail = <T,>(error: string): Result<T> => ({ ok: false, error });

async function guard<T>(label: string, fn: () => Promise<Result<T>>): Promise<Result<T>> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[dashboard] ${label}:`, msg);
    return fail(msg);
  }
}

async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<Result<T>> {
  return guard(fn, async () => {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc(fn, args);
    if (error) {
      console.error(`[dashboard] ${fn}:`, error.message);
      return fail(error.message);
    }
    return ok(data as T);
  });
}

// ===== محرّك التقارير =====

export type Totals = Record<string, number | null>;

// مجاميع الفترة لمقاييس عدّة في رحلة واحدة (بلا تجزئة)
export async function engineTotals(
  metrics: string[], range: DateRange, filters: Record<string, unknown>, today: string
): Promise<Result<Totals>> {
  return guard("engineTotals", async () => {
    const r = await reportQuery({
      metrics, range, filters, basis: "event", state: stateModeFor(range, today),
    });
    if (r.error) return fail(r.error);
    return ok(r.rows[0]?.metrics ?? {});
  });
}

// ============================================================
// مجاميع مشتركة داخل تحميلٍ واحد (F2 — 2026-12-15).
//
// المؤشّرات وقسم المبيعات كانا يطلبان مجاميع نفس الفترة بنفس المُرشِّحات في
// استدعاءين (١١ مقياساً + ٤). الآن يُطلب **اتحاد** المقاييس مرةً واحدة (مفتاحٌ
// أوّليّ واحد في cache())، ثم يُستخرج لكلّ قسمٍ **بالضبط** ما كان طلبه وحده
// سيُرجعه — بما في ذلك «لا صف» (فتبقى «—» حيث كانت «—»).
//
// ⚠️ النطاق طلبٌ واحد لمستخدمٍ واحد (React cache) — لا مشاركة بين المستخدمين
//    ولا بيانات قديمة. والمفتاح يحمل كل ما يغيّر النتيجة: المقاييس مرتّبةً،
//    والفترة، والمُرشِّحات بمفاتيح مرتّبة، واليوم (يحدّد current/snapshot).
//
// لماذا الاستخراج دقيق (crm_report_query، sql/097، بلا group_by):
//   • لكلّ مصدر (events | state) استعلامٌ واحد: `group by 1 having bool_or(أيّ شرطٍ
//     من شروط المقاييس المطلوبة من هذا المصدر)`، ثم full join بين المصدرين،
//     ثم النسب من بسطها ومقامها. فالصفّ لا يُعاد إلا إن طابق صفٌّ شرطَ مقياسٍ مطلوب.
//   • القيم: كل مقياسٍ تجميعٌ مستقلّ (filter) على نفس الصفوف — فقيمته في الاتحاد
//     هي قيمته وحده (٢٤٣ زوجاً على الإنتاج: صفر اختلاف).
//   • الوجود: يختلف فقط إن طابق الاتحادُ بشرطٍ لا يخصّ القسم. فنعيد حساب
//     bool_or للقسم من قيم الاتحاد نفسها: «شاهد» لكلّ مقياس (ENGINE_SHAPE) —
//     عدّادٌ count شرطه يساوي شرط المقياس (فـ >0 ⟺ bool_or)، أو avg شرطه يتضمّن
//     «القيمة ليست null» (فـ non-null ⟺ bool_or). وجزء مصدرٍ غائبٍ في الاتحاد
//     تغيب مفاتيحه كلها (لا صفّ منه) فهو غائبٌ للقسم أيضاً.
//   • مقياسٌ بلا شاهد (WEIGHTED_PIPELINE: sum يُرجع 0 بلا صفوف) لا يُشارَك إلا إن كانت
//     مقاييس مصدره في القسم هي نفسها في الاتحاد (نفس bool_or حرفياً). وإلا — أو لمقياسٍ
//     غير معروف هنا — يُطلب القسم وحده كما كان (canShare). لا تخمين.
//   الشروط منسوخة من crm_metrics على الإنتاج (2026-12-15). تغييرها في هجرةٍ يوجب
//   تحديث ENGINE_SHAPE — يكشفه sql/f2_dashboard_totals_equivalence_prod_readonly.sql.
// ============================================================

// المقاييس التي يعرضها قسم المبيعات مجاميعَ للفترة
export const SALES_TOTAL_METRICS = ["SALES_COMPLETED", "WON_DEALS", "AVG_DEAL_VALUE", "RESERVATIONS"];

export function metricsUnion(...lists: string[][]): string[] {
  return Array.from(new Set(lists.flat())).sort();
}

type Part = "events" | "state";
type Shape =
  | { part: Part; witness: "count" }        // count(*) filter (where p): >0 ⟺ bool_or(p)
  | { part: Part; witness: "nonnull" }      // avg(col) filter (where p ∧ col is not null): non-null ⟺ bool_or(p)
  | { part: Part; witness: string[] }       // شرطه = اتّحاد شروط هذه العدّادات حرفياً
  | { part: Part; witness: null }           // لا شاهد: يُشارَك فقط بنفس مجموعة المصدر
  | { ratio: [numerator: string, denominator: string] };

// بصمة تعريفات crm_metrics لهذه المقاييس (code|source|agg|predicate|numerator|denominator|is_active،
// مرتّبةً بالرمز) كما تحسبها sql/f2b_… — إن اختلفت على الإنتاج فـ ENGINE_SHAPE يحتاج مراجعة.
export const ENGINE_SHAPE_DEFS_MD5 = "12b960d10728e3e3682f2deccec56b21";

// crm_metrics (الإنتاج، 2026-12-15) — المصدر والتجميع والشرط:
export const ENGINE_SHAPE: Record<string, Shape> = {
  WON_DEALS:             { part: "events", witness: "count" },   // stage_change ∧ won
  RESERVATIONS:          { part: "events", witness: "count" },   // reservation
  SALES_COMPLETED:       { part: "events", witness: "count" },   // sale_completed
  NEW_LEADS:             { part: "events", witness: "count" },   // lead_created
  TOTAL_ACTIVITIES:      { part: "events", witness: "count" },   // activity ∧ counts_as_contact
  COMMERCIAL_LOST_DEALS: { part: "events", witness: "count" },   // stage_change ∧ lost ∧ commercial
  CLOSED_COMMERCIAL:     { part: "events", witness: "count" },   // stage_change ∧ (won ∨ lost∧commercial)
  AVG_DEAL_VALUE:        { part: "events", witness: "nonnull" }, // avg:value — stage_change ∧ won ∧ value is not null
  REVENUE:               { part: "events", witness: ["WON_DEALS"] }, // sum:value — نفس شرط WON_DEALS
  AVG_SALES_CYCLE:       { part: "events", witness: ["WON_DEALS"] }, // avg:cycle_days — نفس شرط WON_DEALS
  WIN_RATE_COMMERCIAL:   { ratio: ["WON_DEALS", "CLOSED_COMMERCIAL"] },
  OPEN_LEADS:            { part: "state", witness: "count" },    // is_primary ∧ lead_open
  OVERDUE:               { part: "state", witness: "count" },    // is_overdue
  SLA_BREACH_OPEN:       { part: "state", witness: "count" },    // is_primary ∧ sla_breach_open
  WEIGHTED_PIPELINE:     { part: "state", witness: null },       // sum:weighted_value — 0 بلا صفوف
};

// ما يحسبه المحرّك فعلاً لطلبٍ ما (sql/097: needed = المطلوب + بسط النسب ومقامها)
function engineNeeded(metrics: string[]): { plain: string[]; ratios: string[] } | null {
  const plain = new Set<string>(), ratios: string[] = [];
  for (const m of metrics) {
    const s = ENGINE_SHAPE[m];
    if (!s) return null;
    if ("ratio" in s) { ratios.push(m); s.ratio.forEach((d) => plain.add(d)); }
    else plain.add(m);
  }
  return { plain: Array.from(plain), ratios };
}

const partOf = (m: string) => (ENGINE_SHAPE[m] as { part: Part }).part;
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** هل يُستخرج طلب `own` من طلب `union` بلا أيّ فرق؟ (قرارٌ ثابت قبل الطلب) */
export function canShare(own: string[], union: string[]): boolean {
  const o = engineNeeded(own), u = engineNeeded(union);
  if (!o || !u || !own.every((m) => union.includes(m))) return false;
  for (const part of ["events", "state"] as Part[]) {
    const op = o.plain.filter((m) => partOf(m) === part), up = u.plain.filter((m) => partOf(m) === part);
    if (!op.length || sameSet(op, up)) continue;
    for (const m of op) {
      const w = (ENGINE_SHAPE[m] as { witness: unknown }).witness;
      if (w === null) return false;
      if (Array.isArray(w) && !w.every((x) => up.includes(x) && (ENGINE_SHAPE[x] as { witness: unknown }).witness === "count")) return false;
    }
  }
  return true;
}

/**
 * ما كان crm_report_query(own) سيُرجعه (rows[0]?.metrics ?? {}) — من نتيجة
 * crm_report_query(union) لنفس الفترة والمُرشِّحات. يُستدعى فقط إن canShare.
 */
export function projectTotals(own: string[], union: string[], u: Totals): Totals {
  const o = engineNeeded(own)!, un = engineNeeded(union)!;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(u, k);
  const present: Record<Part, boolean> = { events: false, state: false };
  for (const part of ["events", "state"] as Part[]) {
    const op = o.plain.filter((m) => partOf(m) === part), up = un.plain.filter((m) => partOf(m) === part);
    if (!op.length || !has(up[0])) continue;           // لا مقياس منه للقسم، أو لا صفّ منه في الاتحاد
    if (sameSet(op, up)) { present[part] = true; continue; } // نفس bool_or حرفياً
    present[part] = op.some((m) => {
      const w = (ENGINE_SHAPE[m] as { witness: "count" | "nonnull" | string[] }).witness;
      if (w === "count") return Number(u[m] ?? 0) > 0;
      if (w === "nonnull") return u[m] !== null && u[m] !== undefined;
      return w.some((x) => Number(u[x] ?? 0) > 0);
    });
  }
  if (!present.events && !present.state) return {};     // المحرّك وحده: لا صفّ
  const out: Totals = {};
  for (const m of o.plain) if (present[partOf(m)]) out[m] = u[m] ?? null;
  // النسبة: مقامها وبسطها من events — إن غاب جزؤها وحده كان المقام null فالنسبة null
  for (const r of o.ratios) out[r] = present.events ? u[r] ?? null : null;
  return out;
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

const totalsOnce = cache((metricsKey: string, from: string, to: string, filtersKey: string, today: string) =>
  engineTotals(metricsKey.split(","), { from, to }, JSON.parse(filtersKey) as Record<string, unknown>, today)
);

// مجاميع الفترة لمقاييس `own` كما لو طُلبت وحدها — من طلب الاتحاد (own ∪ shareWith)
// المشترك مع أيّ قسمٍ في نفس التحميل يطلب نفس الاتحاد. إن تعذّر الاستخراج الدقيق
// (canShare) تُطلب وحدها كما كانت.
export async function engineTotalsShared(
  own: string[], shareWith: string[], range: DateRange, filters: Record<string, unknown>, today: string
): Promise<Result<Totals>> {
  const union = metricsUnion(own, shareWith);
  if (!shareWith.length || !canShare(own, union)) return engineTotals(own, range, filters, today);
  const r = await totalsOnce(union.join(","), range.from, range.to, stableJson(filters), today);
  return r.ok ? ok(projectTotals(own, union, r.data)) : r;
}

// الفترة الحالية والسابقة معاً — بالتوازي.
// shareCurrentWith: مقاييس يطلبها قسمٌ آخر لنفس الفترة الحالية، فيُطلب الاتحاد مرةً
// واحدة ويُستخرج لكلٍّ ما كان سيراه وحده (F2). الفترة السابقة لا يطلبها غير المؤشّرات.
export async function engineCompare(
  metrics: string[], range: DateRange, previous: DateRange | null,
  filters: Record<string, unknown>, today: string, shareCurrentWith: string[] = []
): Promise<Result<{ cur: Totals; prev: Totals | null }>> {
  const [cur, prev] = await Promise.all([
    engineTotalsShared(metrics, shareCurrentWith, range, filters, today),
    previous ? engineTotals(metrics, previous, filters, today) : Promise.resolve(null),
  ]);
  if (!cur.ok) return cur;
  return ok({ cur: cur.data, prev: prev && prev.ok ? prev.data : null });
}

// سلسلة زمنية مملوءة بأصفار للأيام الصامتة (المحرّك لا يُرجع بُعداً بلا حدث)
export async function engineSeries(
  metrics: string[], range: DateRange, filters: Record<string, unknown>,
  grain: Grain, today: string, weekStartDow = 6
): Promise<Result<{ key: string; metrics: Totals }[]>> {
  return guard("engineSeries", async () => {
    const r = await reportQuery({
      metrics, groupBy: [grain], range, filters, basis: "event", state: stateModeFor(range, today),
    });
    if (r.error) return fail(r.error);
    const idx = new Map(r.rows.map((row) => [row.dims[grain] ?? "", row.metrics]));
    return ok(bucketKeys(range, grain, weekStartDow).map((k) => ({ key: k, metrics: idx.get(k) ?? {} })));
  });
}

// تجزئة على بُعدٍ واحد (مشروع، مصدر، سبب خسارة…)
export async function engineBy(
  metrics: string[], dim: string, range: DateRange, filters: Record<string, unknown>, today: string
): Promise<Result<EngineRow[]>> {
  return guard("engineBy", async () => {
    const r = await reportQuery({
      metrics, groupBy: [dim], range, filters, basis: "event", state: stateModeFor(range, today),
    });
    if (r.error) return fail(r.error);
    return ok(r.rows);
  });
}

// ===== المال (112) =====

export const getMoney = cache(async (today: string): Promise<Result<MoneyOverview>> => {
  const r = await rpc<RawOverview>("money_overview", { p_today: today });
  return r.ok ? ok(toMoneyOverview(r.data ?? {})) : r;
});

export type PeriodPnl = { income: number; expense: number; net: number };

// الدخل والصرف لفترة من ميزان الحسابات — هو نفسه مصدر «قائمة الدخل».
// الصفوف حسابات الدليل (عشرات) لا قيود، فالجمع هنا لا يقترب من حدّ ١٠٠٠.
export async function getPeriodPnl(range: DateRange): Promise<Result<PeriodPnl>> {
  const r = await rpc<{ type: string; debit: number; credit: number }[]>("account_balances", {
    p_from: range.from, p_to: range.to,
  });
  if (!r.ok) return r;
  let income = 0, expense = 0;
  for (const a of r.data ?? []) {
    if (a.type === "revenue") income += Number(a.credit) - Number(a.debit);
    else if (a.type === "expense") expense += Number(a.debit) - Number(a.credit);
  }
  return ok({ income, expense, net: income - expense });
}

// ===== لوحة التحكم (182) =====

export type UnitsRow = {
  project_id: string | null; project_name: string;
  total: number; available: number; reserved: number; sold: number; blocked: number;
  active_reservations: number; available_value: number; sold_list_value: number;
};

export const getUnits = cache(async (projectId: string | null): Promise<Result<UnitsRow[]>> => {
  const r = await rpc<UnitsRow[]>("dashboard_units", { p_project_id: projectId });
  if (!r.ok) return r;
  return ok((r.data ?? []).map((u) => ({
    ...u,
    total: Number(u.total), available: Number(u.available), reserved: Number(u.reserved),
    sold: Number(u.sold), blocked: Number(u.blocked), active_reservations: Number(u.active_reservations),
    available_value: Number(u.available_value), sold_list_value: Number(u.sold_list_value),
  })));
});

export type ActivityRow = {
  at: string; kind: string; subtype: string;
  entity: string; entity_id: string | null;
  client_id: string | null; client_name: string | null;
  project_id: string | null; project_name: string | null;
  actor_name: string | null; amount: number | null; detail: string | null;
};

export async function getActivity(limit: number, projectId: string | null): Promise<Result<ActivityRow[]>> {
  return rpc<ActivityRow[]>("dashboard_activity", { p_limit: limit, p_project_id: projectId, p_before: null });
}

export type Attention = {
  sale_requests_pending: number; reservations_expiring: number; reservations_expired: number;
  broker_requests_open: number; broker_requests_supervisor: number; broker_leads_expiring: number;
  approvals_pending: number; leaves_pending: number; inventory_low: number; tasks_overdue: number;
};

export const getAttention = cache(async (projectId: string | null): Promise<Result<Attention>> =>
  rpc<Attention>("dashboard_attention", { p_project_id: projectId })
);

export type MySummary = {
  has_employee: boolean;
  leads_open: number; leads_total: number; leads_hot: number; leads_new_month: number; followups_due: number;
  reservations_active: number; sales_month: number; sales_total: number;
  tasks_open: number; tasks_overdue: number; tasks_today: number; tasks_done_today: number;
  commission_total: number; commission_month: number; commission_unpaid: number;
};

export const getMySummary = cache(async (): Promise<Result<MySummary>> => rpc<MySummary>("dashboard_my_summary"));

// ===== لوحات هذا الشخص (184) =====
//
// إن لم تكن 184 مطبّقة (أو فشل الاستدعاء) نعود إلى الدور وحده — كما
// كانت اللوحة — فلا تتعطّل الصفحة الأولى للنظام بسبب هجرة.
export const getMyViews = cache(async (role: string): Promise<ViewsInfo> => {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("my_dashboard_views");
    if (error) {
      console.error("[dashboard] my_dashboard_views:", error.message);
      return toViewsInfo(null, role);
    }
    return toViewsInfo(data, role);
  } catch {
    return toViewsInfo(null, role);
  }
});

export type PersonRow = {
  user_id: string; name: string; email: string; role: string; role_name: string;
  position_title: string | null; status: string | null;
  auto_views: string[]; override_views: string[] | null; mismatch: boolean; position_role_name: string | null;
};

export async function getDashboardPeople(): Promise<Result<PersonRow[]>> {
  return rpc<PersonRow[]>("dashboard_people");
}

// ===== قوائم المُرشِّحات (RLS تحدّد ما يُعرض) =====

export type Option = { id: string; name: string };

// F3: نفس قراءة getDimLabels ومتابعاتي (projects-lookup) — مرةً واحدة لكل طلب
export const getProjectOptions = cache(async (): Promise<Option[]> => (await getProjectsLookup()).rows);

export const getSourceOptions = cache(async (): Promise<Option[]> => {
  const supabase = await createClient();
  const { data } = await supabase.from("crm_sources").select("id, name").eq("is_active", true).order("sort_order");
  return (data ?? []) as Option[];
});

// ===== الوساطة (130) =====

export type BrokerPerfRow = {
  company_id: string; company_name: string; is_active: boolean;
  leads: number; requests: number; reservations: number; sales: number;
  conversion_rate: number | null; sales_value: number; commission: number; rank: number;
};

export async function getBrokerPerformance(range: DateRange, projectId: string | null): Promise<Result<BrokerPerfRow[]>> {
  return rpc<BrokerPerfRow[]>("broker_performance", { p_from: range.from, p_to: range.to, p_project: projectId });
}

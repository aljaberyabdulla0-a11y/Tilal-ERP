import { trimDecimalString } from "@/lib/decimal";

// ============================================================
// خطط الدفع وحاسبة الأقساط (sql/232) — أداة عرض للمبيعات.
//
// لا حساب هنا: الأقساط والتواريخ والتقريب كلها في
// payment_plan_quote() بالقاعدة، والواجهة تعرض ما يعود منها.
// ولا شيء من هذا يمرّ بالمحاسبة (sql/056): لا قيد ولا تحصيل.
// ============================================================

export const PLAN_STATUSES = ["مسودة", "بانتظار الاعتماد", "معتمدة", "موقوفة", "مؤرشفة"] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const PLAN_STATUS_COLORS: Record<string, string> = {
  "مسودة": "bg-gray-100 text-gray-700",
  "بانتظار الاعتماد": "bg-amber-100 text-amber-700",
  "معتمدة": "bg-green-100 text-green-700",
  "موقوفة": "bg-red-100 text-red-700",
  "مؤرشفة": "bg-slate-100 text-slate-500",
};

export type Anchor = "contract" | "structure" | "handover" | "fixed_date";

export const ANCHOR_LABELS: Record<Anchor, string> = {
  contract: "من تاريخ العقد",
  structure: "عند إنجاز الهيكل",
  handover: "عند الاستلام",
  fixed_date: "تاريخ محدد",
};

export type ComponentType = {
  code: string;
  name_ar: string;
  name_en: string | null;
  anchors: Anchor[];
  default_anchor: Anchor;
  repeats: boolean;
  default_interval_months: number | null;
  default_offset_months: number;
  phase: "any" | "before_handover" | "after_handover";
  sort_order: number;
  active: boolean;
};

export type PaymentPlan = {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  currency: string;
  rounding_unit: number;
  effective_from: string | null;
  effective_until: string | null;
  status: PlanStatus;
  is_default: boolean;
  structure_after_months: number | null;
  structure_date: string | null;
  handover_after_months: number | null;
  handover_date: string | null;
  status_reason: string | null;
  created_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type PlanComponent = {
  id: string;
  plan_id: string;
  type_code: string;
  sequence: number;
  label: string | null;
  percentage: string; // نصّ عشري كما في القاعدة (حتى 24 منزلة) — لا float (234)
  installment_count: number;
  interval_months: number | null;
  anchor: Anchor;
  offset_months: number;
  start_date: string | null;
  is_required: boolean;
  enabled: boolean;
  notes: string | null;
  fills_remainder: boolean; // يأخذ باقي الـ 100٪ — النسبة تُحسب في القاعدة (233)
};

export type PlanIssue = {
  component_id: string | null;
  sequence: number | null;
  type_name: string | null;
  message: string;
};

export type QuoteRow = {
  nr: number;
  component_id: string;
  type_code: string;
  type_name: string;
  label: string;
  index: number;
  of: number;
  percentage: string;          // نسبة القسط للعرض (18 منزلة، نصّاً — 234)
  percentage_exact?: string;   // 24 منزلة من payment_plan_shares
  fills_remainder?: boolean;
  anchor: Anchor;
  due_date: string | null;
  estimated: boolean;
  due_label: string | null;
  status: string;
  exact_amount: number;
  amount: number;
  rounding_diff?: number;  // المبلغ − الدقيق (235)
  group_last?: boolean;    // آخر قسط في مجموعته — يحمل فرق تقريبها
  is_required: boolean;
};

export type QuoteTotal = {
  type_code: string;
  type_name: string;
  count: number;
  percentage: string; // حصّة المجموعة للعرض (9 منازل)
  percentage_exact?: string;
  amount: number;          // المخصَّص لها = مجموع أقساطها
  exact_amount?: number;   // السعر × حصّتها ÷ 100
  rounding_diff?: number;  // المخصَّص − الدقيق
};

export type Quote = {
  plan: {
    id: string;
    name: string;
    status: string;
    currency: string;
    rounding_unit: number;
    project: string | null;
    description?: string | null;
  };
  base_price: number;
  discount: number;
  contract_price: number;
  contract_date: string;
  structure_date?: string | null;
  handover_date?: string | null;
  issues: PlanIssue[];
  warnings: string[];
  rows: QuoteRow[];
  totals: QuoteTotal[];
  total_percentage: string | null;
  total_amount: number | null;
  installments_count: number;
  remaining: number;
  rounding_adjustment: number;
  total_percentage_exact?: string | null; // الدقيق (للتدقيق)؛ total_percentage «100» ضمن السماحية
  tolerance?: string;
};

// ===== عرض =====

export function formatAmount(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 });
}

// النسبة تُعرض كما جاءت نصّاً بلا أصفار زائدة ولا تحويل إلى float (234):
// 0.452380952380952381 تبقى كاملة، و 13.000 ← 13
export function formatPct(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return `${trimDecimalString(value)}٪`;
}

// يوم/شهر/سنة — كما يقرؤها الزبون العراقي
export function formatDueDate(iso: string | null): string {
  if (!iso) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

// تاريخ اليوم في بغداد — قيمة افتراضية لحقل تاريخ العقد
export function baghdadToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baghdad",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

// نصّ الخطأ القادم من القاعدة بلا بادئات تقنية
export function dbMessage(err: { message?: string } | null | undefined): string {
  return (err?.message ?? "تعذّر إكمال العملية").replace(/^.*?ERROR:\s*/, "");
}

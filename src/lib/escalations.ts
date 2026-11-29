// ============================================================
// محرّك التصعيد (sql/231) — أنواع وأدوات العرض.
//
// القاعدة تقرّر كل شيء: من يرى (esc_my_visible_case_ids)، ومن يتصرّف
// (esc_actor)، ومتى يُصعَّد (esc_tick كل 15 دقيقة). الواجهة تعرض فقط.
// ============================================================
import { BAGHDAD_TZ } from "@/lib/time";

export type EscCase = {
  id: string;
  case_type: string;
  type_label: string | null;
  title: string;
  link: string | null;
  status: string;
  status_label: string | null;
  owner_employee_id: string | null;
  owner_name: string | null;
  department_id: string | null;
  department_name: string | null;
  priority: string | null;
  severity: string | null;
  due_at: string;
  source_due_at: string;
  current_level: number;
  current_level_label: string | null;
  cycle: number;
  stage_deadline_at: string | null;
  hold_until: string | null;
  exhausted: boolean;
  is_legacy: boolean;
  opened_at: string;
  resolved_at: string | null;
  resolution: string | null;
  // في «يحتاج إجرائي»
  my_deadline?: string | null;
  my_level?: number;
  my_label?: string;
  near?: boolean;
};

export type EscBoard = {
  me: {
    employee_id: string | null;
    is_admin: boolean;
    sees_all: boolean;
    enabled: boolean;
    near_hours: number;
    top_level: number;
    now: string;
  };
  mine: EscCase[];
  inbox: EscCase[];
  team: EscCase[];
  people: { employee_id: string; name: string; open: number; overdue: number; escalated: number }[];
  no_action: { employee_id: string; name: string; label: string; n: number; last_at: string }[];
  departments: {
    department_id: string | null;
    name: string;
    open: number;
    escalated: number;
    at_top: number;
    done30: number;
    ontime30: number;
    legacy: number;
  }[];
  top: EscCase[];
  kpi: { open: number; escalated: number; done30: number; ontime30: number; before_escalation30: number; legacy: number };
};

export type EscEscalation = {
  id: string;
  cycle: number;
  level: number;
  label: string;
  via: string;
  to_name: string;
  to_title: string | null;
  reason: string;
  escalated_at: string;
  deadline_at: string | null;
  acted_at: string | null;
  outcome: "open" | "acted" | "no_action" | "superseded" | "resolved";
  closed_at: string | null;
  hours: number;
  viewed_at: string | null;
};

export type EscAction = {
  id: string;
  cycle: number;
  level: number;
  role: "owner" | "holder" | "chain" | "admin";
  type: string;
  label: string;
  actor_name: string;
  note: string;
  new_due_at: string | null;
  target_name: string | null;
  delay_reason: string | null;
  stopped: boolean;
  at: string;
};

export type EscEvent = {
  id: number;
  cycle: number | null;
  level: number | null;
  event: string;
  from: string | null;
  to: string | null;
  actor: string | null;
  detail: Record<string, unknown>;
  at: string;
};

export type EscChainRow = {
  level: number;
  label: string;
  name: string | null;
  title: string | null;
  via: string;
  skip: "nobody" | "same_person" | null;
};

export type EscActionType = {
  code: string;
  label: string;
  description: string | null;
  requires_new_due: boolean;
  requires_target: boolean;
  requires_reason: boolean;
  stops: boolean;
};

export type EscDetail = {
  case: EscCase & {
    created_by_name: string | null;
    source_created_at: string | null;
    source_table: string;
    cycle_started_at: string;
    stage_started_at: string | null;
    acted_level: number | null;
    delay_reason: string | null;
    delay_reason_label: string | null;
    late_hours: number | null;
  };
  escalations: EscEscalation[];
  actions: EscAction[];
  events: EscEvent[];
  chain: EscChainRow[];
  my: { role: EscAction["role"] | null; level: number | null; can_act: boolean };
  action_types: EscActionType[];
  delay_reasons: { code: string; label: string }[];
  min_note_chars: number;
};

// لون شارة الحالة — المفاتيح من esc_statuses
export const ESC_STATUS_STYLE: Record<string, string> = {
  pending: "bg-gray-100 text-gray-700",
  due_soon: "bg-amber-100 text-amber-800",
  overdue: "bg-orange-100 text-orange-800",
  escalated: "bg-red-100 text-red-800",
  in_progress: "bg-blue-100 text-blue-800",
  rescheduled: "bg-indigo-100 text-indigo-800",
  blocked: "bg-purple-100 text-purple-800",
  completed: "bg-green-100 text-green-800",
  cancelled: "bg-gray-100 text-gray-500",
};

export const ESC_OUTCOME_LABEL: Record<EscEscalation["outcome"], string> = {
  open: "بانتظار إجرائه",
  acted: "تصرّف",
  no_action: "لم يتخذ إجراءً",
  superseded: "تصرّف غيره",
  resolved: "أُغلق المصدر",
};

export const ESC_OUTCOME_STYLE: Record<EscEscalation["outcome"], string> = {
  open: "bg-amber-100 text-amber-800",
  acted: "bg-green-100 text-green-800",
  no_action: "bg-red-100 text-red-800",
  superseded: "bg-gray-100 text-gray-600",
  resolved: "bg-blue-100 text-blue-800",
};

export const ESC_ROLE_LABEL: Record<string, string> = {
  owner: "صاحب المهمة",
  holder: "صُعِّدت إليه",
  chain: "في خط الإدارة",
  admin: "المدير العام",
};

export const ESC_EVENT_LABEL: Record<string, string> = {
  created: "فُتحت الحالة",
  status: "تغيّرت الحالة",
  notice: "أُرسل إشعار",
  viewed: "شوهد الإشعار",
  opened: "فُتحت صفحة الحالة",
  escalated: "صُعِّدت",
  chain_skip: "تُخطّي مستوى",
  exhausted: "استُنفدت المستويات",
  no_recipient: "لا أحد للتصعيد إليه",
  action: "سُجّل إجراء",
  escalation_stopped: "توقّف التصعيد",
  late_action: "إجراء متأخر",
  hold_expired: "انتهت المهلة الجديدة",
  rescheduled: "أُعيدت الجدولة",
  source_due_changed: "تغيّر الموعد في المصدر",
  owner_changed: "تغيّر صاحبها",
  reassigned: "أُعيد توزيعها",
  bumped: "قُفز إلى مستوى أعلى",
};

export const ESC_VIA_LABEL: Record<string, string> = {
  line_manager: "المدير المباشر",
  manager_of_previous: "مدير المستوى السابق",
  project_supervisor: "مشرف المشروع",
  department_head: "مدير القسم",
  parent_department_head: "مدير القسم الأعلى",
  general_manager: "المدير العام",
  role: "حسب الدور",
  employee: "موظف محدّد",
  fallback: "المسار البديل",
};

export function viaLabel(v: string): string {
  const fb = v.endsWith(" (بديل)");
  const key = fb ? v.slice(0, -" (بديل)".length) : v;
  return (ESC_VIA_LABEL[key] ?? key) + (fb ? " — بديل" : "");
}

// «مُصعَّدة إلى: المشرف المباشر»
export function statusText(c: Pick<EscCase, "status" | "status_label" | "current_level" | "current_level_label" | "exhausted">): string {
  if (c.status === "escalated" && c.current_level_label) {
    return `مُصعَّدة إلى ${c.current_level_label}${c.exhausted ? " (آخر مستوى)" : ""}`;
  }
  return c.status_label ?? c.status;
}

const fmt = new Intl.DateTimeFormat("ar-IQ-u-nu-latn", {
  timeZone: BAGHDAD_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function escTime(ts: string | null | undefined): string {
  if (!ts) return "—";
  return fmt.format(new Date(ts));
}

// «بعد 3 س» / «منذ 2 ي» نسبةً إلى لحظة مرجعية (now من القاعدة)
export function relHours(ts: string | null | undefined, nowIso: string): string {
  if (!ts) return "";
  const h = (new Date(ts).getTime() - new Date(nowIso).getTime()) / 3_600_000;
  const abs = Math.abs(h);
  const txt = abs < 1 ? `${Math.max(1, Math.round(abs * 60))} د` : abs < 48 ? `${Math.round(abs)} س` : `${Math.round(abs / 24)} ي`;
  return h >= 0 ? `بعد ${txt}` : `منذ ${txt}`;
}

export function onTimeRate(done: number, onTime: number): string {
  if (!done) return "—";
  return `${Math.round((onTime / done) * 100)}%`;
}

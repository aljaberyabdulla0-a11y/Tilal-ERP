import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/auth";
import EscalationSettings, { EscConfig } from "./escalation-settings";

// إعدادات محرّك التصعيد (sql/231) — للمدير العام. لا رقم ثابت في الكود:
// التسلسل لكل قسم، والمهل لكل مرحلة ونوع وقسم وأولوية وخطورة، والعطل.
// كل تغيير يدخل audit_log (audit_row).
export default async function EscalationSettingsPage() {
  if (!(await isAdmin())) redirect("/dashboard");
  const supabase = await createClient();
  const [settings, chain, rules, types, actions, reasons, holidays, statuses, depts, emps] = await Promise.all([
    supabase.from("esc_settings").select("*").eq("id", 1).maybeSingle(),
    supabase.from("esc_chain_levels").select("*").order("level"),
    supabase.from("esc_sla_rules").select("*").order("stage"),
    supabase.from("esc_case_types").select("*").order("sort_order"),
    supabase.from("esc_action_types").select("*").order("sort_order"),
    supabase.from("esc_delay_reasons").select("*").order("sort_order"),
    supabase.from("company_holidays").select("*").order("holiday_date"),
    supabase.from("esc_statuses").select("*").order("sort_order"),
    supabase.from("departments").select("id, code, name_ar, parent_id, manager_id").eq("status", "نشط").order("sort_order"),
    supabase.from("employees").select("id, full_name, job_title, department_id, manager_id").eq("status", "active").order("full_name"),
  ]);

  const cfg: EscConfig = {
    settings: settings.data as EscConfig["settings"],
    chain: (chain.data ?? []) as EscConfig["chain"],
    rules: (rules.data ?? []) as EscConfig["rules"],
    types: (types.data ?? []) as EscConfig["types"],
    actions: (actions.data ?? []) as EscConfig["actions"],
    reasons: (reasons.data ?? []) as EscConfig["reasons"],
    holidays: (holidays.data ?? []) as EscConfig["holidays"],
    statuses: (statuses.data ?? []) as EscConfig["statuses"],
    departments: (depts.data ?? []) as EscConfig["departments"],
    employees: (emps.data ?? []) as EscConfig["employees"],
  };

  return (
    <main className="min-h-screen bg-gray-50">
      <header className="flex items-center gap-3 border-b bg-white px-6 py-4 shadow-sm">
        <Link href="/dashboard/settings" className="text-sm text-gray-500 hover:text-brand-700">← الإعدادات</Link>
        <h1 className="text-xl font-bold text-brand-700">التسلسل الإداري ومهل التصعيد</h1>
      </header>
      <section className="p-6">
        {cfg.settings ? <EscalationSettings cfg={cfg} /> : <p className="text-gray-500">لم تُطبَّق هجرة 231 بعد.</p>}
      </section>
    </main>
  );
}

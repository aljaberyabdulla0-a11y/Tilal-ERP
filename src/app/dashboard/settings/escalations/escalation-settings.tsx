"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { ESC_VIA_LABEL, viaLabel } from "@/lib/escalations";

type Settings = {
  enabled: boolean;
  timezone: string;
  general_manager_employee_id: string | null;
  gm_department_code: string;
  fallback_employee_id: string | null;
  open_horizon_hours: number;
  digest_threshold: number;
  min_note_chars: number;
  max_cycles_before_bump: number;
  near_escalation_hours: number;
  legacy_cutoff_at: string | null;
  go_live_at: string | null;
};
type ChainLevel = {
  id: string; department_id: string | null; level: number; label_ar: string; resolver: string;
  resolver_arg: string | null; fallback_resolver: string | null; fallback_arg: string | null; is_active: boolean;
};
type Rule = {
  id: string; case_type: string | null; subtype: string | null; department_id: string | null; priority: string | null;
  severity: string | null; stage: number; hours: number; business_hours: boolean; reminder_hours: number | null;
  is_active: boolean; note: string | null;
};
type CaseType = { code: string; label_ar: string; module: string; max_level: number; notify_due_soon: boolean; is_active: boolean; description: string | null };
type ActionType = { code: string; label_ar: string; description: string | null; for_owner: boolean; min_level: number; stops_escalation: boolean; is_active: boolean; sort_order: number };
type Reason = { code: string; label_ar: string; is_active: boolean; sort_order: number };
type Holiday = { holiday_date: string; name_ar: string };
type Status = { code: string; label_ar: string; is_system: boolean };
type Dept = { id: string; code: string; name_ar: string; parent_id: string | null; manager_id: string | null };
type Emp = { id: string; full_name: string; job_title: string | null; department_id: string | null; manager_id: string | null };

export type EscConfig = {
  settings: Settings | null;
  chain: ChainLevel[];
  rules: Rule[];
  types: CaseType[];
  actions: ActionType[];
  reasons: Reason[];
  holidays: Holiday[];
  statuses: Status[];
  departments: Dept[];
  employees: Emp[];
};

const RESOLVERS = Object.keys(ESC_VIA_LABEL).filter((k) => k !== "fallback");
const STAGE_LABEL = (s: number) => (s === -1 ? "قبل الاستحقاق (تذكير)" : s === 0 ? "مهلة صاحب المهمة بعد الموعد" : `مهلة المستوى ${s}`);

export default function EscalationSettings({ cfg }: { cfg: EscConfig }) {
  const router = useRouter();
  const supabase = createClient();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const deptName = (id: string | null) => (id ? cfg.departments.find((d) => d.id === id)?.name_ar ?? "؟" : "الافتراضي لكل الأقسام");
  const empName = (id: string | null) => (id ? cfg.employees.find((e) => e.id === id)?.full_name ?? "؟" : "—");

  async function save(entity: string, data: Record<string, unknown>) {
    setMsg(null);
    const { error } = await supabase.rpc("esc_admin_save", { p_entity: entity, p_data: data });
    if (error) setMsg({ ok: false, text: error.message });
    else { setMsg({ ok: true, text: "حُفظ." }); router.refresh(); }
  }
  async function remove(entity: string, key: string) {
    if (!confirm("حذف هذا العنصر؟")) return;
    setMsg(null);
    const { error } = await supabase.rpc("esc_admin_remove", { p_entity: entity, p_key: key });
    if (error) setMsg({ ok: false, text: error.message });
    else { setMsg({ ok: true, text: "حُذف." }); router.refresh(); }
  }

  const s = cfg.settings!;
  const chainDepts = Array.from(new Set(cfg.chain.map((c) => c.department_id ?? "")));

  return (
    <div className="space-y-8">
      {msg && (
        <div className={`sticky top-16 z-10 rounded-lg p-3 text-sm ${msg.ok ? "bg-green-50 text-green-800" : "bg-red-50 text-red-800"}`}>{msg.text}</div>
      )}

      {/* عام */}
      <Card title="عام" desc={`المنطقة الزمنية ${s.timezone}. ساعات العمل وأيامه من «أوقات الدوام» في الإعدادات العامة.${s.go_live_at ? " بدأ التشغيل " + new Date(s.go_live_at).toLocaleString("ar-IQ") : ""}`}>
        <SettingsForm s={s} employees={cfg.employees} onSave={(d) => save("settings", d)} />
      </Card>

      {/* التسلسل */}
      <Card title="التسلسل الإداري" desc="القسم بلا تسلسل خاص يرث أقرب قسم أعلى له تسلسل، وإلا الافتراضي. المستوى الذي لا يُحلّ إلى أحد، أو يُحلّ إلى صاحب الحالة، أو إلى شخص سبق في مستوى أدنى، يُتخطّى ويُسجَّل.">
        {chainDepts.map((d) => (
          <div key={d || "default"} className="mb-4">
            <h3 className="mb-2 text-sm font-semibold text-gray-700">{deptName(d || null)}</h3>
            <table className="w-full text-sm">
              <thead className="text-gray-500"><tr><th className="p-2 text-start">المستوى</th><th className="p-2 text-start">الاسم</th><th className="p-2 text-start">يُحلّ إلى</th><th className="p-2 text-start">البديل</th><th className="p-2" /></tr></thead>
              <tbody>
                {cfg.chain.filter((c) => (c.department_id ?? "") === d).map((c) => (
                  <tr key={c.id} className={`border-t ${c.is_active ? "" : "opacity-50"}`}>
                    <td className="p-2">{c.level}</td>
                    <td className="p-2">{c.label_ar}</td>
                    <td className="p-2">{viaLabel(c.resolver)}{c.resolver === "employee" ? `: ${empName(c.resolver_arg)}` : c.resolver_arg ? `: ${c.resolver_arg}` : ""}</td>
                    <td className="p-2 text-gray-500">{c.fallback_resolver ? viaLabel(c.fallback_resolver) : "—"}</td>
                    <td className="p-2 text-end">
                      <button type="button" onClick={() => save("chain_level", { id: c.id, is_active: !c.is_active })} className="text-xs text-brand-600 underline">{c.is_active ? "تعطيل" : "تفعيل"}</button>
                      <button type="button" onClick={() => remove("chain_level", c.id)} className="ms-3 text-xs text-red-600 underline">حذف</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        <ChainForm departments={cfg.departments} employees={cfg.employees} onSave={(d) => save("chain_level", d)} />
        <ChainPreview employees={cfg.employees} departments={cfg.departments} />
      </Card>

      {/* المهل */}
      <Card title="المهل (SLA)" desc="لكل مرحلة قاعدة. الأدقّ يغلب: النوع، ثم النوع الفرعي، ثم القسم الأقرب، ثم الأولوية، ثم الخطورة. المستوى بلا قاعدة يأخذ قاعدة أعلى مستوى أدنى منه. «ساعات عمل» تستثني الإجازات الأسبوعية والعطل.">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="text-gray-500"><tr>
              <th className="p-2 text-start">المرحلة</th><th className="p-2 text-start">النطاق</th><th className="p-2">ساعات</th>
              <th className="p-2">ساعات عمل</th><th className="p-2">تذكير كل</th><th className="p-2" />
            </tr></thead>
            <tbody>
              {cfg.rules.map((r) => (
                <RuleRow key={r.id} r={r} scope={[
                  r.case_type ? cfg.types.find((t) => t.code === r.case_type)?.label_ar ?? r.case_type : null,
                  r.subtype, r.department_id ? deptName(r.department_id) : null, r.priority, r.severity,
                ].filter(Boolean).join(" · ") || "الافتراضي"} onSave={(d) => save("sla_rule", d)} onRemove={() => remove("sla_rule", r.id)} />
              ))}
            </tbody>
          </table>
        </div>
        <RuleForm types={cfg.types} departments={cfg.departments} onSave={(d) => save("sla_rule", d)} />
      </Card>

      {/* الأنواع */}
      <Card title="أنواع الحالات" desc="كل نوع يأتي من وحدة (المهام، CRM، …). «أعلى مستوى» سقف التصعيد لهذا النوع.">
        <table className="w-full text-sm">
          <thead className="text-gray-500"><tr><th className="p-2 text-start">النوع</th><th className="p-2">الوحدة</th><th className="p-2">أعلى مستوى</th><th className="p-2">تذكير قبل الموعد</th><th className="p-2">مفعّل</th></tr></thead>
          <tbody>
            {cfg.types.map((t) => (
              <tr key={t.code} className="border-t">
                <td className="p-2">{t.label_ar}<div className="text-xs text-gray-400">{t.description}</div></td>
                <td className="p-2 text-center text-gray-500">{t.module}</td>
                <td className="p-2 text-center">
                  <select defaultValue={t.max_level} onChange={(e) => save("case_type", { code: t.code, max_level: Number(e.target.value) })} className="rounded border px-2 py-1">
                    {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </td>
                <td className="p-2 text-center"><input type="checkbox" defaultChecked={t.notify_due_soon} onChange={(e) => save("case_type", { code: t.code, notify_due_soon: e.target.checked })} /></td>
                <td className="p-2 text-center"><input type="checkbox" defaultChecked={t.is_active} onChange={(e) => save("case_type", { code: t.code, is_active: e.target.checked })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {/* الإجراءات والأسباب */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="أنواع الإجراء" desc="الإجراء الموقِف يوقف التصعيد إذا سجّله صاحب المستوى الحالي أو من فوقه.">
          <ul className="divide-y text-sm">
            {cfg.actions.map((a) => (
              <li key={a.code} className={`flex items-center justify-between py-2 ${a.is_active ? "" : "opacity-50"}`}>
                <span>{a.label_ar} <span className="text-xs text-gray-400">{a.for_owner ? "لصاحب المهمة" : `من المستوى ${a.min_level}`}{a.stops_escalation ? " · يوقف التصعيد" : ""}</span></span>
                <button type="button" onClick={() => save("action_type", { code: a.code, label_ar: a.label_ar, description: a.description, min_level: a.min_level, sort_order: a.sort_order, is_active: !a.is_active })} className="text-xs text-brand-600 underline">{a.is_active ? "تعطيل" : "تفعيل"}</button>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="أسباب التأخير">
          <ul className="divide-y text-sm">
            {cfg.reasons.map((r) => (
              <li key={r.code} className={`flex items-center justify-between py-2 ${r.is_active ? "" : "opacity-50"}`}>
                <span>{r.label_ar}</span>
                <button type="button" onClick={() => save("delay_reason", { ...r, is_active: !r.is_active })} className="text-xs text-brand-600 underline">{r.is_active ? "تعطيل" : "تفعيل"}</button>
              </li>
            ))}
          </ul>
          <InlineAdd placeholder="سبب جديد" onAdd={(label) => save("delay_reason", { code: "r_" + Date.now().toString(36), label_ar: label })} />
        </Card>
      </div>

      {/* العطل */}
      <Card title="العطل الرسمية" desc="لا تُحتسب من مهل ساعات العمل.">
        <ul className="divide-y text-sm">
          {cfg.holidays.map((h) => (
            <li key={h.holiday_date} className="flex items-center justify-between py-2">
              <span>{h.holiday_date} — {h.name_ar}</span>
              <button type="button" onClick={() => remove("holiday", h.holiday_date)} className="text-xs text-red-600 underline">حذف</button>
            </li>
          ))}
        </ul>
        <HolidayForm onSave={(d) => save("holiday", d)} />
      </Card>
    </div>
  );
}

function Card({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border bg-white p-5 shadow-sm">
      <h2 className="text-lg font-bold text-gray-800">{title}</h2>
      {desc && <p className="mb-4 mt-1 text-sm text-gray-500">{desc}</p>}
      {children}
    </div>
  );
}

function EmpSelect({ value, onChange, employees, none = "—" }: { value: string; onChange: (v: string) => void; employees: Emp[]; none?: string }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
      <option value="">{none}</option>
      {employees.map((e) => <option key={e.id} value={e.id}>{e.full_name}{e.job_title ? ` — ${e.job_title}` : ""}</option>)}
    </select>
  );
}

function SettingsForm({ s, employees, onSave }: { s: Settings; employees: Emp[]; onSave: (d: Record<string, unknown>) => void }) {
  const [v, setV] = useState({
    enabled: s.enabled,
    general_manager_employee_id: s.general_manager_employee_id ?? "",
    fallback_employee_id: s.fallback_employee_id ?? "",
    gm_department_code: s.gm_department_code,
    digest_threshold: s.digest_threshold,
    min_note_chars: s.min_note_chars,
    max_cycles_before_bump: s.max_cycles_before_bump,
    near_escalation_hours: s.near_escalation_hours,
    open_horizon_hours: s.open_horizon_hours,
    legacy_cutoff_at: s.legacy_cutoff_at ? s.legacy_cutoff_at.slice(0, 10) : "",
  });
  const num = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: Number(e.target.value) });
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); onSave({ ...v, legacy_cutoff_at: v.legacy_cutoff_at ? `${v.legacy_cutoff_at}T00:00:00+03:00` : "" }); }}
      className="grid gap-4 text-sm md:grid-cols-3"
    >
      <label className="flex items-center gap-2 md:col-span-3">
        <input type="checkbox" checked={v.enabled} onChange={(e) => setV({ ...v, enabled: e.target.checked })} />
        <span className="font-medium">المحرّك مفعّل</span>
        <span className="text-xs text-gray-500">(إيقافه يوقف كل إشعار وتصعيد فوراً ويُبقي السجلّ)</span>
      </label>
      <label>المدير العام<EmpSelect value={v.general_manager_employee_id} onChange={(x) => setV({ ...v, general_manager_employee_id: x })} employees={employees} none={`مدير قسم ${v.gm_department_code}`} /></label>
      <label>المسار البديل (حالة لا أحد فوق صاحبها)<EmpSelect value={v.fallback_employee_id} onChange={(x) => setV({ ...v, fallback_employee_id: x })} employees={employees} none="المدير العام" /></label>
      <label>رمز قسم الإدارة العليا<input value={v.gm_department_code} onChange={(e) => setV({ ...v, gm_department_code: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>إشعار ملخّص عند (حالة دفعةً واحدة)<input type="number" min={2} value={v.digest_threshold} onChange={num("digest_threshold")} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>أقل طول لملاحظة الإجراء<input type="number" min={0} value={v.min_note_chars} onChange={num("min_note_chars")} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>بعد كم إعادة جدولة يبدأ التصعيد ممّن تصرّف<input type="number" min={1} value={v.max_cycles_before_bump} onChange={num("max_cycles_before_bump")} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>«اقترب التصعيد» قبل (ساعة)<input type="number" min={0} value={v.near_escalation_hours} onChange={num("near_escalation_hours")} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>فتح حالة للمهمة قبل موعدها بـ (ساعة)<input type="number" min={1} value={v.open_horizon_hours} onChange={num("open_horizon_hours")} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>خروق CRM قبل هذا التاريخ إرث بلا تصعيد<input type="date" value={v.legacy_cutoff_at} onChange={(e) => setV({ ...v, legacy_cutoff_at: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <div className="md:col-span-3"><button className="rounded-lg bg-brand-600 px-5 py-2 font-semibold text-white">حفظ</button></div>
    </form>
  );
}

function ChainForm({ departments, employees, onSave }: { departments: Dept[]; employees: Emp[]; onSave: (d: Record<string, unknown>) => void }) {
  const [v, setV] = useState({ department_id: "", level: 1, label_ar: "", resolver: "line_manager", resolver_arg: "", fallback_resolver: "", fallback_arg: "" });
  const argInput = (key: "resolver_arg" | "fallback_arg", resolver: string) =>
    resolver === "employee" ? (
      <EmpSelect value={v[key]} onChange={(x) => setV({ ...v, [key]: x })} employees={employees} />
    ) : resolver === "role" ? (
      <input value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} placeholder="رمز الدور مثل supervisor" className="mt-1 w-full rounded-lg border px-3 py-2" />
    ) : null;
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(v); }} className="mt-4 grid gap-3 rounded-xl border border-dashed p-4 text-sm md:grid-cols-4">
      <h3 className="font-semibold text-gray-700 md:col-span-4">إضافة مستوى (أو استبدال مستوى قائم بنفس الرقم يُرفض — عدّله بحذفه ثم إضافته)</h3>
      <label>القسم
        <select value={v.department_id} onChange={(e) => setV({ ...v, department_id: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2">
          <option value="">الافتراضي لكل الأقسام</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name_ar}</option>)}
        </select>
      </label>
      <label>المستوى<input type="number" min={1} max={9} value={v.level} onChange={(e) => setV({ ...v, level: Number(e.target.value) })} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>الاسم<input required value={v.label_ar} onChange={(e) => setV({ ...v, label_ar: e.target.value })} placeholder="مدير المبيعات العام" className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>يُحلّ إلى
        <select value={v.resolver} onChange={(e) => setV({ ...v, resolver: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2">
          {RESOLVERS.map((r) => <option key={r} value={r}>{ESC_VIA_LABEL[r]}</option>)}
        </select>
        {argInput("resolver_arg", v.resolver)}
      </label>
      <label>البديل إن لم يوجد أحد
        <select value={v.fallback_resolver} onChange={(e) => setV({ ...v, fallback_resolver: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2">
          <option value="">—</option>
          {RESOLVERS.map((r) => <option key={r} value={r}>{ESC_VIA_LABEL[r]}</option>)}
        </select>
        {argInput("fallback_arg", v.fallback_resolver)}
      </label>
      <div className="flex items-end"><button className="rounded-lg bg-brand-600 px-4 py-2 font-semibold text-white">إضافة</button></div>
    </form>
  );
}

function ChainPreview({ employees, departments }: { employees: Emp[]; departments: Dept[] }) {
  const supabase = createClient();
  const [emp, setEmp] = useState("");
  const [dept, setDept] = useState("");
  const [rows, setRows] = useState<{ level: number; label: string; name: string | null; via: string; skip: string | null }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function run() {
    setErr(null);
    const { data, error } = await supabase.rpc("esc_chain_preview", { p_employee: emp, p_department: dept || null });
    if (error) setErr(error.message);
    else setRows(data as typeof rows);
  }
  return (
    <div className="mt-4 rounded-xl bg-gray-50 p-4 text-sm">
      <h3 className="mb-2 font-semibold text-gray-700">اختبر التسلسل لموظف</h3>
      <div className="grid gap-3 md:grid-cols-3">
        <EmpSelect value={emp} onChange={setEmp} employees={employees} none="اختر موظفاً" />
        <select value={dept} onChange={(e) => setDept(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
          <option value="">قسم الموظف نفسه</option>
          {departments.map((d) => <option key={d.id} value={d.id}>مهمة في: {d.name_ar}</option>)}
        </select>
        <button type="button" disabled={!emp} onClick={run} className="mt-1 rounded-lg border bg-white px-4 py-2 disabled:opacity-50">اعرض المسار</button>
      </div>
      {err && <p className="mt-2 text-red-700">{err}</p>}
      {rows && (
        <ol className="mt-3 space-y-1">
          {rows.map((r) => (
            <li key={r.level}>{r.level}. {r.label} — {r.name ?? <span className="text-gray-400">يُتخطّى ({r.skip === "same_person" ? "الشخص نفسه" : "لا أحد"})</span>} <span className="text-xs text-gray-400">({viaLabel(r.via)})</span></li>
          ))}
        </ol>
      )}
    </div>
  );
}

function RuleRow({ r, scope, onSave, onRemove }: { r: Rule; scope: string; onSave: (d: Record<string, unknown>) => void; onRemove: () => void }) {
  const [hours, setHours] = useState(r.hours);
  const [rem, setRem] = useState(r.reminder_hours ?? "");
  return (
    <tr className={`border-t ${r.is_active ? "" : "opacity-50"}`}>
      <td className="p-2">{STAGE_LABEL(r.stage)}</td>
      <td className="p-2 text-gray-600">{scope}{r.note ? <div className="text-xs text-gray-400">{r.note}</div> : null}</td>
      <td className="p-2 text-center"><input type="number" min={0} step="0.5" value={hours} onChange={(e) => setHours(Number(e.target.value))} className="w-20 rounded border px-2 py-1" /></td>
      <td className="p-2 text-center"><input type="checkbox" defaultChecked={r.business_hours} onChange={(e) => onSave({ id: r.id, business_hours: e.target.checked })} /></td>
      <td className="p-2 text-center"><input type="number" min={0} step="0.5" value={rem} onChange={(e) => setRem(e.target.value === "" ? "" : Number(e.target.value))} placeholder="—" className="w-20 rounded border px-2 py-1" /></td>
      <td className="whitespace-nowrap p-2 text-end">
        <button type="button" onClick={() => onSave({ id: r.id, hours, reminder_hours: rem === "" ? "" : rem })} className="text-xs text-brand-600 underline">حفظ</button>
        <button type="button" onClick={() => onSave({ id: r.id, is_active: !r.is_active })} className="ms-3 text-xs text-gray-600 underline">{r.is_active ? "تعطيل" : "تفعيل"}</button>
        <button type="button" onClick={onRemove} className="ms-3 text-xs text-red-600 underline">حذف</button>
      </td>
    </tr>
  );
}

function RuleForm({ types, departments, onSave }: { types: CaseType[]; departments: Dept[]; onSave: (d: Record<string, unknown>) => void }) {
  const [v, setV] = useState({ case_type: "", department_id: "", priority: "", severity: "", subtype: "", stage: 1, hours: 8, business_hours: true, reminder_hours: "", note: "" });
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave(v); }} className="mt-4 grid gap-3 rounded-xl border border-dashed p-4 text-sm md:grid-cols-5">
      <h3 className="font-semibold text-gray-700 md:col-span-5">قاعدة جديدة</h3>
      <label>النوع<select value={v.case_type} onChange={(e) => setV({ ...v, case_type: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2"><option value="">أي نوع</option>{types.map((t) => <option key={t.code} value={t.code}>{t.label_ar}</option>)}</select></label>
      <label>القسم<select value={v.department_id} onChange={(e) => setV({ ...v, department_id: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2"><option value="">أي قسم</option>{departments.map((d) => <option key={d.id} value={d.id}>{d.name_ar}</option>)}</select></label>
      <label>الأولوية<input value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value })} placeholder="عاجلة / متوسطة / عادية" className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>الخطورة<input value={v.severity} onChange={(e) => setV({ ...v, severity: e.target.value })} placeholder="حرجة / عالية …" className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>النوع الفرعي<input value={v.subtype} onChange={(e) => setV({ ...v, subtype: e.target.value })} placeholder="مثل task_type" className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>المرحلة<select value={v.stage} onChange={(e) => setV({ ...v, stage: Number(e.target.value) })} className="mt-1 w-full rounded-lg border px-3 py-2">{[-1, 0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{STAGE_LABEL(n)}</option>)}</select></label>
      <label>الساعات<input type="number" min={0} step="0.5" value={v.hours} onChange={(e) => setV({ ...v, hours: Number(e.target.value) })} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label>تذكير كل (ساعة)<input type="number" min={0} step="0.5" value={v.reminder_hours} onChange={(e) => setV({ ...v, reminder_hours: e.target.value })} className="mt-1 w-full rounded-lg border px-3 py-2" /></label>
      <label className="flex items-end gap-2 pb-2"><input type="checkbox" checked={v.business_hours} onChange={(e) => setV({ ...v, business_hours: e.target.checked })} />ساعات عمل</label>
      <div className="flex items-end"><button className="rounded-lg bg-brand-600 px-4 py-2 font-semibold text-white">إضافة</button></div>
    </form>
  );
}

function HolidayForm({ onSave }: { onSave: (d: Record<string, unknown>) => void }) {
  const [date, setDate] = useState("");
  const [name, setName] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSave({ holiday_date: date, name_ar: name }); setDate(""); setName(""); }} className="mt-3 flex flex-wrap gap-2 text-sm">
      <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="rounded-lg border px-3 py-2" />
      <input required value={name} onChange={(e) => setName(e.target.value)} placeholder="اسم العطلة" className="rounded-lg border px-3 py-2" />
      <button className="rounded-lg bg-brand-600 px-4 py-2 font-semibold text-white">إضافة</button>
    </form>
  );
}

function InlineAdd({ placeholder, onAdd }: { placeholder: string; onAdd: (v: string) => void }) {
  const [v, setV] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (v.trim()) { onAdd(v.trim()); setV(""); } }} className="mt-3 flex gap-2 text-sm">
      <input value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} className="flex-1 rounded-lg border px-3 py-2" />
      <button className="rounded-lg border px-4 py-2">إضافة</button>
    </form>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import PaymentQuoteView from "@/components/payment-quote-view";
import {
  ANCHOR_LABELS,
  Anchor,
  ComponentType,
  PaymentPlan,
  PlanComponent,
  PlanIssue,
  Quote,
  baghdadToday,
  dbMessage,
  formatDueDate,
  formatPct,
} from "@/lib/payment-plans";
import {
  PCT_MAX_DECIMALS,
  add,
  cmp,
  decFromInt,
  decimalsOf,
  divInt,
  isDecimalString,
  mulInt,
  normalizeDecimalInput,
  parseDec,
  sign,
  sub,
  toDecString,
} from "@/lib/decimal";

// ============================================================
// محرّر خطة الدفع (sql/232).
//
// المسودّة وحدها تُكتب: الحرّاس في القاعدة يرفضون أي تعديل على
// معتمدة، فالحقول هنا تُقفل لتطابق ذلك لا لتصنعه. والتحقق الذي
// يُعتدّ به هو payment_plan_issues بعد الحفظ؛ مجموع النِّسب الظاهر
// أثناء الكتابة مؤشّر فقط.
// ============================================================

// النسبة نصٌّ كما كتبها المستخدم أو قرأتها القاعدة (::text): لا تمرّ برقم JS
// عشري (float) فتفقد منازلها، وتُرسل نصّاً فتحفظها القاعدة كما هي — حتى 24
// منزلة، وما زاد يرفضه قيد القاعدة لا يقرّبه (234).
type Row = Omit<PlanComponent, "id" | "plan_id" | "sequence" | "notes" | "percentage"> & {
  id?: string;
  key: string;
  percentage: string;
};

// للعرض فقط: نسبة القسط المحسوبة تلقائياً تُعرض بـ 18 منزلة، والمرسَلة 24
const DISPLAY_DECIMALS = 18;

type EventMode = "none" | "months" | "date";

let seq = 0;
const newKey = () => `n${++seq}`;

function toRow(c: PlanComponent): Row {
  return {
    id: c.id,
    key: c.id,
    type_code: c.type_code,
    label: c.label,
    percentage: String(c.percentage),
    installment_count: c.installment_count,
    interval_months: c.interval_months,
    anchor: c.anchor,
    offset_months: c.offset_months,
    start_date: c.start_date,
    is_required: c.is_required,
    enabled: c.enabled,
    fills_remainder: c.fills_remainder ?? false,
  };
}

export default function PlanEditor({
  plan,
  components,
  types,
  issues: initialIssues,
  canEdit,
  canApprove,
}: {
  plan: PaymentPlan;
  components: PlanComponent[];
  types: ComponentType[];
  issues: PlanIssue[];
  canEdit: boolean;
  canApprove: boolean;
}) {
  const router = useRouter();
  const supabase = createClient();
  const draft = plan.status === "مسودة";
  const editable = draft && canEdit;
  const typeOf = (code: string) => types.find((t) => t.code === code);

  // ===== حقول الخطة =====
  const [name, setName] = useState(plan.name);
  const [description, setDescription] = useState(plan.description ?? "");
  const [currency, setCurrency] = useState(plan.currency);
  const [rounding, setRounding] = useState(String(plan.rounding_unit));
  const [from, setFrom] = useState(plan.effective_from ?? "");
  const [until, setUntil] = useState(plan.effective_until ?? "");
  const [structMode, setStructMode] = useState<EventMode>(
    plan.structure_date ? "date" : plan.structure_after_months != null ? "months" : "none",
  );
  const [structMonths, setStructMonths] = useState(String(plan.structure_after_months ?? ""));
  const [structDate, setStructDate] = useState(plan.structure_date ?? "");
  const [handMode, setHandMode] = useState<EventMode>(
    plan.handover_date ? "date" : plan.handover_after_months != null ? "months" : "none",
  );
  const [handMonths, setHandMonths] = useState(String(plan.handover_after_months ?? ""));
  const [handDate, setHandDate] = useState(plan.handover_date ?? "");

  // ===== العناصر =====
  const [rows, setRows] = useState<Row[]>(components.map(toRow));
  const [removed, setRemoved] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [issues, setIssues] = useState<PlanIssue[]>(initialIssues);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  // ===== المعاينة =====
  const [samplePrice, setSamplePrice] = useState("100000000");
  const [sampleDate, setSampleDate] = useState(baghdadToday());
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteErr, setQuoteErr] = useState<string | null>(null);

  const touch = () => setDirty(true);

  const refreshPreview = useCallback(async () => {
    const price = Number(samplePrice.replace(/,/g, ""));
    if (!price || price <= 0) return;
    const { data, error } = await supabase.rpc("payment_plan_quote", {
      p_plan: plan.id,
      p_base_price: price,
      p_discount: 0,
      p_contract_date: sampleDate || null,
    });
    if (error) {
      setQuote(null);
      setQuoteErr(dbMessage(error));
    } else {
      setQuoteErr(null);
      setQuote(data as Quote);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan.id, samplePrice, sampleDate]);

  useEffect(() => {
    const t = setTimeout(refreshPreview, 300);
    return () => clearTimeout(t);
  }, [refreshPreview]);

  function update(key: string, patch: Partial<Row>) {
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
    touch();
  }

  function addRow(code: string) {
    const t = typeOf(code);
    if (!t) return;
    setRows((rs) => [
      ...rs,
      {
        key: newKey(),
        type_code: t.code,
        label: null,
        percentage: t.repeats ? "1" : "10",
        installment_count: t.repeats ? 12 : 1,
        interval_months: t.default_interval_months,
        anchor: t.default_anchor,
        offset_months: t.default_offset_months,
        start_date: null,
        is_required: true,
        enabled: true,
        fills_remainder: false,
      },
    ]);
    touch();
  }

  // «الباقي تلقائياً» لدفعة واحدة: اختيارها يُلغي غيرها
  function setRemainder(key: string, on: boolean) {
    setRows((rs) => rs.map((r) => ({ ...r, fills_remainder: r.key === key ? on : on ? false : r.fills_remainder })));
    touch();
  }

  function removeRow(key: string) {
    const r = rows.find((x) => x.key === key);
    if (r?.id) setRemoved((ids) => [...ids, r.id!]);
    setRows((rs) => rs.filter((x) => x.key !== key));
    touch();
  }

  function move(key: string, dir: -1 | 1) {
    setRows((rs) => {
      const i = rs.findIndex((r) => r.key === key);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= rs.length) return rs;
      const copy = [...rs];
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });
    touch();
  }

  const intOrNull = (s: string) => (s.trim() === "" ? null : Math.trunc(Number(s)));

  async function save() {
    // تحقّق قبل الإرسال: لا تقريب ولا اقتطاع — المدخل يُقبل كما هو أو يُرفض
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.fills_remainder) continue;
      const v = r.percentage.trim();
      if (!isDecimalString(v)) return setErr(`الدفعة #${i + 1}: النسبة «${v || "فارغة"}» ليست رقماً صالحاً`);
      if (decimalsOf(v) > PCT_MAX_DECIMALS)
        return setErr(`الدفعة #${i + 1}: الحد الأقصى ${PCT_MAX_DECIMALS} منزلة عشرية — النسبة فيها ${decimalsOf(v)}`);
    }
    setBusy(true);
    setErr(null);
    const { error: e1 } = await supabase
      .from("payment_plans")
      .update({
        name: name.trim(),
        description: description.trim() || null,
        currency: currency.trim().toUpperCase() || "IQD",
        rounding_unit: Number(rounding) || 1000,
        effective_from: from || null,
        effective_until: until || null,
        structure_after_months: structMode === "months" ? intOrNull(structMonths) : null,
        structure_date: structMode === "date" ? structDate || null : null,
        handover_after_months: handMode === "months" ? intOrNull(handMonths) : null,
        handover_date: handMode === "date" ? handDate || null : null,
      })
      .eq("id", plan.id);
    if (e1) return fail(e1);

    if (removed.length) {
      const { error } = await supabase.from("payment_plan_components").delete().in("id", removed);
      if (error) return fail(error);
    }

    // الترتيب على الشاشة هو التسلسل؛ القيد الفريد مؤجَّل فتبادل المواقع في طلب واحد يمرّ
    const payload = rows.map((r, i) => {
      const t = typeOf(r.type_code);
      return {
        ...(r.id ? { id: r.id } : {}),
        plan_id: plan.id,
        type_code: r.type_code,
        sequence: i + 1,
        label: r.label?.trim() || null,
        // دفعة الباقي: القاعدة تحسب نسبتها من الحصص وتتجاهل هذا الحقل،
        // فيُحفظ فيه التقدير للمرجع فقط (وقيمة صالحة لقيد > 0)
        percentage: r.fills_remainder ? remainderStored : r.percentage.trim(),
        fills_remainder: r.fills_remainder,
        installment_count: Math.trunc(Number(r.installment_count)) || 1,
        interval_months: t?.repeats || Number(r.installment_count) > 1 ? r.interval_months : null,
        anchor: r.anchor,
        offset_months: Math.trunc(Number(r.offset_months)) || 0,
        start_date: r.anchor === "fixed_date" ? r.start_date || null : null,
        is_required: r.is_required,
        enabled: r.enabled,
      };
    });
    const existing = payload.filter((p) => "id" in p);
    const fresh = payload.filter((p) => !("id" in p));
    if (existing.length) {
      const { error } = await supabase.from("payment_plan_components").upsert(existing);
      if (error) return fail(error);
    }
    if (fresh.length) {
      const { error } = await supabase.from("payment_plan_components").insert(fresh);
      if (error) return fail(error);
    }

    await afterChange();
  }

  async function afterChange() {
    const { data } = await supabase.rpc("payment_plan_issues", { p_plan: plan.id });
    setIssues((data ?? []) as PlanIssue[]);
    setRemoved([]);
    setDirty(false);
    setBusy(false);
    refreshPreview();
    router.refresh();
  }

  function fail(e: { message?: string }) {
    setErr(dbMessage(e));
    setBusy(false);
  }

  async function transition(to: string, needsReason = false) {
    if (dirty) return setErr("احفظ التعديلات أولاً.");
    if (needsReason && !reason.trim()) return setErr("اكتب السبب في الحقل أدناه أولاً.");
    if (!window.confirm(`نقل الخطة إلى «${to}»؟`)) return;
    setBusy(true);
    setErr(null);
    const { error } = await supabase.rpc("payment_plan_transition", {
      p_plan: plan.id,
      p_to: to,
      p_reason: reason.trim() || null,
    });
    if (error) return fail(error);
    setReason("");
    await afterChange();
  }

  async function toggleDefault() {
    setBusy(true);
    const { error } = await supabase
      .from("payment_plans")
      .update({ is_default: !plan.is_default })
      .eq("id", plan.id);
    if (error) return fail(error);
    await afterChange();
  }

  async function removePlan() {
    if (!window.confirm("حذف هذه المسودّة نهائياً؟")) return;
    setBusy(true);
    const { error } = await supabase.from("payment_plans").delete().eq("id", plan.id);
    if (error) return fail(error);
    router.push(`/dashboard/projects/${plan.project_id}/payment-plans`);
  }

  // مؤشّر أثناء الكتابة — بحساب عشري دقيق (BigInt) لا float (234). الحكم
  // لـ payment_plan_issues بعد الحفظ، والحصص الدقيقة في payment_plan_shares.
  const ZERO = decFromInt(0);
  const HUNDRED = decFromInt(100);
  const countOf = (r: Row) => Math.max(1, Math.trunc(Number(r.installment_count) || 1));
  const fixedShare = (r: Row) => mulInt(parseDec(r.percentage) ?? ZERO, countOf(r));
  const fixedTotal = rows.filter((r) => r.enabled && !r.fills_remainder).map(fixedShare).reduce(add, ZERO);
  const remRow = rows.find((r) => r.enabled && r.fills_remainder);
  const remShare = sub(HUNDRED, fixedTotal);
  const remUnit = remRow && sign(remShare) > 0 ? divInt(remShare, countOf(remRow)) : null;
  // دفعة الباقي: القاعدة تتجاهل percentage لها؛ يُحفظ التقدير بـ 24 منزلة للمرجع
  const remainderStored =
    remUnit && cmp(remUnit, HUNDRED) <= 0 ? toDecString(remUnit, PCT_MAX_DECIMALS) : "1";
  const shareOf = (r: Row): string =>
    toDecString(r.fills_remainder ? (r.enabled ? remShare : ZERO) : fixedShare(r));
  const liveTotalDec = remRow ? add(fixedTotal, remShare) : fixedTotal;
  const liveTotal = toDecString(liveTotalDec);
  const totalIsExact = cmp(liveTotalDec, HUNDRED) === 0;

  const card = "rounded-2xl bg-white p-5 shadow-sm";
  const input =
    "w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-sm focus:border-brand-500 focus:outline-none disabled:bg-gray-50 disabled:text-gray-500";
  const btn =
    "rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 transition hover:bg-gray-100 disabled:opacity-50";
  const primary =
    "rounded-lg bg-brand-600 px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50";

  const actions: { label: string; to: string; reason?: boolean; tone?: "primary" | "danger" }[] = [];
  if (plan.status === "مسودة" && canEdit) actions.push({ label: "إرسال للاعتماد", to: "بانتظار الاعتماد", tone: "primary" });
  if (plan.status === "بانتظار الاعتماد") {
    if (canApprove) actions.push({ label: "اعتماد", to: "معتمدة", tone: "primary" });
    if (canEdit || canApprove) actions.push({ label: "إرجاع إلى مسودة", to: "مسودة", reason: canApprove && !canEdit });
  }
  if (plan.status === "معتمدة" && canApprove) actions.push({ label: "إيقاف", to: "موقوفة", reason: true, tone: "danger" });
  if (plan.status === "موقوفة" && canApprove) {
    actions.push({ label: "إعادة الاعتماد", to: "معتمدة", tone: "primary" });
    actions.push({ label: "إرجاع إلى مسودة للتعديل", to: "مسودة" });
  }
  if (["مسودة", "معتمدة", "موقوفة"].includes(plan.status) && canApprove)
    actions.push({ label: "أرشفة", to: "مؤرشفة", reason: true, tone: "danger" });

  return (
    <div className="space-y-5">
      {/* الحالة والإجراءات */}
      <div className={card}>
        <div className="flex flex-wrap items-center gap-2">
          {actions.map((a) => (
            <button
              key={a.to + a.label}
              disabled={busy}
              onClick={() => transition(a.to, a.reason)}
              className={
                a.tone === "primary"
                  ? primary
                  : a.tone === "danger"
                  ? "rounded-lg border border-red-300 px-3 py-1.5 text-sm font-medium text-red-700 transition hover:bg-red-50 disabled:opacity-50"
                  : btn
              }
            >
              {a.label}
            </button>
          ))}
          {plan.status !== "مؤرشفة" && (canEdit || canApprove) && (
            <button disabled={busy} onClick={toggleDefault} className={btn}>
              {plan.is_default ? "إلغاء «الافتراضية»" : "★ جعلها الافتراضية"}
            </button>
          )}
          {draft && canEdit && !plan.approved_at && (
            <button disabled={busy} onClick={removePlan} className="ms-auto text-sm text-red-600 hover:underline">
              حذف المسودّة
            </button>
          )}
        </div>
        {actions.some((a) => a.reason) && (
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="السبب (مطلوب للإيقاف والأرشفة والإرجاع)"
            className={input + " mt-3"}
          />
        )}
        <p className="mt-3 text-xs text-gray-500">
          {plan.status === "مسودة" && "مسودة — لا تظهر للمبيعات. احفظ ثم أرسلها للاعتماد."}
          {plan.status === "بانتظار الاعتماد" && "بانتظار الاعتماد — مقفلة للتعديل ولا تظهر للمبيعات بعد."}
          {plan.status === "معتمدة" &&
            `معتمدة${plan.approved_at ? ` في ${formatDueDate(plan.approved_at)}` : ""} — تظهر في حاسبة كل وحدة في المشروع، ونِسبها مقفلة.`}
          {plan.status === "موقوفة" && `موقوفة — مخفيّة عن المبيعات. ${plan.status_reason ?? ""}`}
          {plan.status === "مؤرشفة" && `مؤرشفة. ${plan.status_reason ?? ""}`}
        </p>
        {err && <p className="mt-2 rounded-lg bg-red-50 p-2 text-sm text-red-700">{err}</p>}
      </div>

      {/* بيانات الخطة */}
      <div className={card}>
        <h2 className="mb-3 text-sm font-bold text-gray-700">بيانات الخطة</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="اسم الخطة">
            <input disabled={!editable} value={name} onChange={(e) => (setName(e.target.value), touch())} className={input} />
          </Field>
          <Field label="العملة">
            <input disabled={!editable} value={currency} dir="ltr" onChange={(e) => (setCurrency(e.target.value), touch())} className={input} />
          </Field>
          <Field label="التقريب لأقرب">
            <select disabled={!editable} value={rounding} onChange={(e) => (setRounding(e.target.value), touch())} className={input}>
              {["1", "250", "1000", "5000", "10000", "100000"].map((v) => (
                <option key={v} value={v}>
                  {Number(v).toLocaleString("en-US")}
                </option>
              ))}
              {!["1", "250", "1000", "5000", "10000", "100000"].includes(String(Number(rounding))) && (
                <option value={rounding}>{rounding}</option>
              )}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="تسري من">
              <input type="date" disabled={!editable} value={from} onChange={(e) => (setFrom(e.target.value), touch())} className={input} />
            </Field>
            <Field label="حتى">
              <input type="date" disabled={!editable} value={until} onChange={(e) => (setUntil(e.target.value), touch())} className={input} />
            </Field>
          </div>
          <div className="sm:col-span-2 lg:col-span-4">
            <Field label="الوصف (يظهر لموظف المبيعات)">
              <textarea
                disabled={!editable}
                rows={2}
                value={description}
                onChange={(e) => (setDescription(e.target.value), touch())}
                className={input}
              />
            </Field>
          </div>
          <EventField
            label="موعد إنجاز الهيكل المتوقع"
            disabled={!editable}
            mode={structMode}
            months={structMonths}
            date={structDate}
            onMode={(m) => (setStructMode(m), touch())}
            onMonths={(v) => (setStructMonths(v), touch())}
            onDate={(v) => (setStructDate(v), touch())}
            input={input}
          />
          <EventField
            label="موعد الاستلام المتوقع"
            disabled={!editable}
            mode={handMode}
            months={handMonths}
            date={handDate}
            onMode={(m) => (setHandMode(m), touch())}
            onMonths={(v) => (setHandMonths(v), touch())}
            onDate={(v) => (setHandDate(v), touch())}
            input={input}
          />
        </div>
      </div>

      {/* الدفعات */}
      <div className={card}>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-bold text-gray-700">الدفعات</h2>
          <span
            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
              totalIsExact ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
            }`}
            title="مجموع (النسبة × العدد) — مؤشّر قبل الحفظ"
          >
            المجموع <span dir="ltr">{formatPct(liveTotal)}</span>
          </span>
          {editable && (
            <select
              value=""
              onChange={(e) => e.target.value && addRow(e.target.value)}
              className="ms-auto rounded-lg border border-gray-300 px-3 py-1.5 text-sm"
            >
              <option value="">+ إضافة دفعة…</option>
              {types
                .filter((t) => t.active)
                .map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.name_ar}
                  </option>
                ))}
            </select>
          )}
        </div>
        <p className="mb-3 text-xs text-gray-500">
          النسبة = نسبة <b>القسط الواحد</b> من السعر التعاقدي. مثال: 0.5٪ × 24 قسطاً = 12٪ من السعر.
          الإزاحة = عدد الأشهر من شرط الاستحقاق حتى أول قسط. إن لم يُقسم الباقي
          بالتساوي (مثل 19٪ على 42 قسطاً) فعلّم «الباقي تلقائياً» على تلك الدفعة: يحسب النظام
          نسبة القسط بالدقّة الكاملة ويبقى المجموع 100٪ بالضبط.
        </p>

        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-gray-400">لا دفعات بعد.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="text-xs text-gray-500">
                <tr>
                  <th className="px-1.5 py-2 text-start">#</th>
                  <th className="px-1.5 py-2 text-start">النوع / التسمية</th>
                  <th className="px-1.5 py-2 text-start">النسبة للقسط ٪</th>
                  <th className="px-1.5 py-2 text-start">العدد</th>
                  <th className="px-1.5 py-2 text-start">كل (شهر)</th>
                  <th className="px-1.5 py-2 text-start">شرط الاستحقاق</th>
                  <th className="px-1.5 py-2 text-start">الإزاحة (شهر)</th>
                  <th className="px-1.5 py-2 text-start">الإسهام</th>
                  <th className="px-1.5 py-2 text-start" title="يأخذ باقي الـ 100٪ وتُحسب نسبة قسطه تلقائياً">الباقي تلقائياً</th>
                  <th className="px-1.5 py-2 text-start">مفعّلة</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const t = typeOf(r.type_code);
                  const rowIssues = issues.filter((x) => x.component_id && x.component_id === r.id);
                  return (
                    <tr key={r.key} className={`border-t border-gray-100 align-top ${rowIssues.length ? "bg-red-50/50" : ""}`}>
                      <td className="px-1.5 py-2 text-gray-400">{i + 1}</td>
                      <td className="px-1.5 py-2">
                        <p className="font-medium text-gray-800">{t?.name_ar ?? r.type_code}</p>
                        <input
                          disabled={!editable}
                          value={r.label ?? ""}
                          placeholder="تسمية اختيارية"
                          onChange={(e) => update(r.key, { label: e.target.value })}
                          className={input + " mt-1"}
                        />
                        {rowIssues.map((x, k) => (
                          <p key={k} className="mt-1 text-xs text-red-700">{x.message}</p>
                        ))}
                      </td>
                      <td className="w-56 px-1.5 py-2">
                        {r.fills_remainder ? (
                          <p className="rounded-lg bg-brand-50 px-2 py-1.5 text-xs text-brand-700" dir="ltr" title="تُحسب في القاعدة بالدقّة الكاملة">
                            <span className="break-all">
                              {remUnit ? formatPct(toDecString(remUnit, DISPLAY_DECIMALS)) : "—"}
                            </span>
                            <span className="block text-[10px] text-gray-500" dir="rtl">تلقائياً</span>
                          </p>
                        ) : (
                          <>
                            <input
                              disabled={!editable}
                              inputMode="decimal"
                              dir="ltr"
                              value={r.percentage}
                              onChange={(e) => update(r.key, { percentage: normalizeDecimalInput(e.target.value) })}
                              title={r.percentage}
                              spellCheck={false}
                              autoComplete="off"
                              className={input + " font-mono text-xs"}
                            />
                            {r.percentage !== "" && !isDecimalString(r.percentage) && (
                              <p className="mt-1 text-[10px] text-red-700">رقم غير صالح</p>
                            )}
                            {decimalsOf(r.percentage) > PCT_MAX_DECIMALS && (
                              <p className="mt-1 text-[10px] text-red-700">
                                الحد الأقصى {PCT_MAX_DECIMALS} منزلة عشرية (المدخل {decimalsOf(r.percentage)}) — لن يُحفظ
                              </p>
                            )}
                          </>
                        )}
                      </td>
                      <td className="w-20 px-1.5 py-2">
                        <input
                          disabled={!editable || !t?.repeats}
                          inputMode="numeric"
                          dir="ltr"
                          value={r.installment_count}
                          onChange={(e) => update(r.key, { installment_count: e.target.value as unknown as number })}
                          className={input}
                        />
                      </td>
                      <td className="w-20 px-1.5 py-2">
                        <input
                          disabled={!editable || !t?.repeats}
                          inputMode="numeric"
                          dir="ltr"
                          value={r.interval_months ?? ""}
                          onChange={(e) =>
                            update(r.key, { interval_months: e.target.value === "" ? null : Number(e.target.value) })
                          }
                          className={input}
                        />
                      </td>
                      <td className="w-40 px-1.5 py-2">
                        <select
                          disabled={!editable}
                          value={r.anchor}
                          onChange={(e) => update(r.key, { anchor: e.target.value as Anchor })}
                          className={input}
                        >
                          {(t?.anchors ?? [r.anchor]).map((a) => (
                            <option key={a} value={a}>
                              {ANCHOR_LABELS[a]}
                            </option>
                          ))}
                        </select>
                        {r.anchor === "fixed_date" && (
                          <input
                            type="date"
                            disabled={!editable}
                            value={r.start_date ?? ""}
                            onChange={(e) => update(r.key, { start_date: e.target.value || null })}
                            className={input + " mt-1"}
                          />
                        )}
                      </td>
                      <td className="w-20 px-1.5 py-2">
                        <input
                          disabled={!editable}
                          inputMode="numeric"
                          dir="ltr"
                          value={r.offset_months}
                          onChange={(e) => update(r.key, { offset_months: e.target.value as unknown as number })}
                          className={input}
                        />
                      </td>
                      <td className="px-1.5 py-2 text-gray-600" dir="ltr">
                        {formatPct(shareOf(r))}
                      </td>
                      <td className="px-1.5 py-2">
                        <input
                          type="checkbox"
                          disabled={!editable || !t?.repeats}
                          checked={r.fills_remainder}
                          onChange={(e) => setRemainder(r.key, e.target.checked)}
                          title={t?.repeats ? "يأخذ باقي الـ 100٪" : "للأقساط المتكرّرة فقط"}
                        />
                      </td>
                      <td className="px-1.5 py-2">
                        <input
                          type="checkbox"
                          disabled={!editable}
                          checked={r.enabled}
                          onChange={(e) => update(r.key, { enabled: e.target.checked })}
                        />
                      </td>
                      <td className="whitespace-nowrap px-1.5 py-2">
                        {editable && (
                          <>
                            <button type="button" onClick={() => move(r.key, -1)} className="px-1 text-gray-400 hover:text-gray-700" aria-label="أعلى">▲</button>
                            <button type="button" onClick={() => move(r.key, 1)} className="px-1 text-gray-400 hover:text-gray-700" aria-label="أسفل">▼</button>
                            <button type="button" onClick={() => removeRow(r.key)} className="px-1 text-red-500 hover:text-red-700" aria-label="حذف">✕</button>
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {editable && (
          <div className="mt-4 flex items-center gap-3">
            <button disabled={busy || !dirty} onClick={save} className={primary}>
              {busy ? "جارٍ الحفظ…" : "حفظ"}
            </button>
            {dirty && <span className="text-xs text-amber-700">تعديلات غير محفوظة</span>}
          </div>
        )}

        {issues.length > 0 ? (
          <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">
            <p className="mb-1 font-bold">أخطاء تمنع الاعتماد (بعد آخر حفظ):</p>
            <ul className="list-disc space-y-0.5 ps-5">
              {issues.map((x, k) => (
                <li key={k}>
                  {x.type_name && <b>{x.type_name}{x.sequence ? ` (#${x.sequence})` : ""}: </b>}
                  {x.message}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          rows.length > 0 &&
          !dirty && <p className="mt-4 text-sm text-green-700">✓ الخطة سليمة: مجموع الالتزامات 100٪.</p>
        )}
      </div>

      {/* المعاينة */}
      <div className={card}>
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <h2 className="text-sm font-bold text-gray-700">معاينة على سعر افتراضي</h2>
          <Field label="السعر (د.ع)">
            <input dir="ltr" inputMode="decimal" value={samplePrice} onChange={(e) => setSamplePrice(e.target.value)} className={input} />
          </Field>
          <Field label="تاريخ العقد">
            <input type="date" value={sampleDate} onChange={(e) => setSampleDate(e.target.value)} className={input} />
          </Field>
          {dirty && <span className="text-xs text-amber-700">المعاينة لآخر نسخة محفوظة.</span>}
        </div>
        {quoteErr && <p className="text-sm text-red-700">{quoteErr}</p>}
        {quote && <PaymentQuoteView quote={quote} />}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-gray-500">{label}</span>
      {children}
    </label>
  );
}

function EventField({
  label,
  disabled,
  mode,
  months,
  date,
  onMode,
  onMonths,
  onDate,
  input,
}: {
  label: string;
  disabled: boolean;
  mode: EventMode;
  months: string;
  date: string;
  onMode: (m: EventMode) => void;
  onMonths: (v: string) => void;
  onDate: (v: string) => void;
  input: string;
}) {
  return (
    <div className="sm:col-span-1 lg:col-span-2">
      <span className="mb-1 block text-xs text-gray-500">{label}</span>
      <div className="flex gap-2">
        <select disabled={disabled} value={mode} onChange={(e) => onMode(e.target.value as EventMode)} className={input + " w-40"}>
          <option value="none">غير محدد (عند الحدث)</option>
          <option value="months">بعد عدد أشهر من العقد</option>
          <option value="date">تاريخ ثابت</option>
        </select>
        {mode === "months" && (
          <input disabled={disabled} dir="ltr" inputMode="numeric" value={months} onChange={(e) => onMonths(e.target.value)} placeholder="أشهر" className={input} />
        )}
        {mode === "date" && (
          <input type="date" disabled={disabled} value={date} onChange={(e) => onDate(e.target.value)} className={input} />
        )}
      </div>
    </div>
  );
}

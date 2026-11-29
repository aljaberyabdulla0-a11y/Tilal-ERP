"use client";

import { useMemo, useState } from "react";
import {
  Quote,
  formatAmount,
  formatDueDate,
  formatPct,
} from "@/lib/payment-plans";

// ============================================================
// عرض جدول الأقساط كما أعادته payment_plan_quote (sql/232).
//
// لا يحسب شيئاً: الملخص والأقساط والمجاميع كلها من القاعدة. ما
// يفعله هنا تصفية وترتيب للعرض وطباعة — فما يراه الزبون على الورق
// هو ما حسبته القاعدة بالضبط.
// ============================================================
export default function PaymentQuoteView({
  quote,
  printHref,
}: {
  quote: Quote;
  printHref?: string; // صفحة طباعة مستقلة؛ وإلا تُطبع الصفحة الحالية
}) {
  const [type, setType] = useState<string>("");
  const [sort, setSort] = useState<"plan" | "date">("plan");

  const rows = useMemo(() => {
    const list = quote.rows.filter((r) => !type || r.type_code === type);
    if (sort === "date") {
      // ما ينتظر حدثاً بلا تاريخ يأتي آخراً، بترتيب الخطة
      return [...list].sort((a, b) => {
        if (a.due_date && b.due_date) return a.due_date.localeCompare(b.due_date) || a.nr - b.nr;
        if (a.due_date) return -1;
        if (b.due_date) return 1;
        return a.nr - b.nr;
      });
    }
    return list;
  }, [quote.rows, type, sort]);

  const cur = quote.plan.currency === "IQD" ? "د.ع" : quote.plan.currency;
  const hasEstimated = quote.rows.some((r) => r.estimated);

  if (quote.issues.length > 0) {
    return (
      <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
        <p className="mb-2 font-bold">لا يمكن احتساب هذه الخطة:</p>
        <ul className="list-disc space-y-1 ps-5">
          {quote.issues.map((i, k) => (
            <li key={k}>
              {i.type_name && <b>{i.type_name}{i.sequence ? ` (#${i.sequence})` : ""}: </b>}
              {i.message}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  return (
    <div className="space-y-4" id="payment-quote">
      {quote.warnings.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          {quote.warnings.map((w, k) => (
            <p key={k}>⚠️ {w}</p>
          ))}
        </div>
      )}

      {/* الملخص */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="السعر التعاقدي" value={`${formatAmount(quote.contract_price)} ${cur}`} strong />
        <Stat label="عدد الدفعات" value={String(quote.installments_count)} />
        <Stat label="مجموع الجدول" value={`${formatAmount(quote.total_amount)} ${cur}`} />
        <Stat
          label="المتبقّي غير المجدول"
          value={`${formatAmount(quote.remaining)} ${cur}`}
          tone={Number(quote.remaining) === 0 ? "ok" : "bad"}
        />
      </div>
      {Number(quote.discount) > 0 && (
        <p className="text-xs text-gray-500">
          السعر الأساسي {formatAmount(quote.base_price)} − الخصم {formatAmount(quote.discount)} ={" "}
          {formatAmount(quote.contract_price)} {cur}
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border border-gray-200">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              <th className="px-3 py-2 text-start">نوع الدفعة</th>
              <th className="px-3 py-2 text-start">العدد</th>
              <th className="px-3 py-2 text-start">النسبة الكلية</th>
              <th className="px-3 py-2 text-start">المبلغ الكلي ({cur})</th>
              <th className="px-3 py-2 text-start" title="المخصَّص للمجموعة − قيمتها الدقيقة (السعر × حصّتها)">
                فرق التقريب
              </th>
            </tr>
          </thead>
          <tbody>
            {quote.totals.map((t) => (
              <tr key={t.type_code} className="border-t border-gray-100">
                <td className="px-3 py-2 font-medium text-gray-800">{t.type_name}</td>
                <td className="px-3 py-2" dir="ltr">{t.count}</td>
                <td className="px-3 py-2" dir="ltr">{formatPct(t.percentage)}</td>
                <td className="px-3 py-2 font-semibold" dir="ltr">{formatAmount(t.amount)}</td>
                <td className="px-3 py-2 text-xs text-gray-500" dir="ltr">{formatSigned(t.rounding_diff)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-gray-200 bg-gray-50 font-bold">
              <td className="px-3 py-2">المجموع</td>
              <td className="px-3 py-2" dir="ltr">{quote.installments_count}</td>
              <td className="px-3 py-2" dir="ltr">{formatPct(quote.total_percentage)}</td>
              <td className="px-3 py-2" dir="ltr">{formatAmount(quote.total_amount)}</td>
              <td className="px-3 py-2 text-xs text-gray-500" dir="ltr" title={quote.total_percentage_exact ? `مجموع النسب الدقيق ${quote.total_percentage_exact}٪` : undefined}>
                {formatSigned(quote.rounding_adjustment)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* أدوات الجدول */}
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <select
          value={type}
          onChange={(e) => setType(e.target.value)}
          className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm"
          aria-label="تصفية حسب نوع الدفعة"
        >
          <option value="">كل الدفعات</option>
          {quote.totals.map((t) => (
            <option key={t.type_code} value={t.type_code}>
              {t.type_name}
            </option>
          ))}
        </select>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as "plan" | "date")}
          className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm"
          aria-label="الترتيب"
        >
          <option value="plan">بترتيب الخطة</option>
          <option value="date">حسب تاريخ الاستحقاق</option>
        </select>
        {printHref ? (
          <a
            href={printHref}
            target="_blank"
            rel="noopener"
            className="ms-auto rounded-lg bg-brand-600 px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-brand-700"
          >
            طباعة / PDF
          </a>
        ) : (
          <button
            type="button"
            onClick={() => window.print()}
            className="ms-auto rounded-lg bg-brand-600 px-4 py-1.5 text-sm font-semibold text-white transition hover:bg-brand-700"
          >
            طباعة / PDF
          </button>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-gray-200">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-xs text-gray-500">
            <tr>
              <th className="px-3 py-2 text-start">#</th>
              <th className="px-3 py-2 text-start">الدفعة</th>
              <th className="px-3 py-2 text-start">النسبة</th>
              <th className="px-3 py-2 text-start">تاريخ الاستحقاق</th>
              <th className="px-3 py-2 text-start">المبلغ ({cur})</th>
              <th className="px-3 py-2 text-start">الحالة</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.nr} className="border-t border-gray-100 break-inside-avoid">
                <td className="px-3 py-1.5 text-gray-400" dir="ltr">{r.nr}</td>
                <td className="px-3 py-1.5 text-gray-800">
                  {r.label}
                  {r.of > 1 && <span className="text-xs text-gray-400"> ({r.index}/{r.of})</span>}
                </td>
                <td className="px-3 py-1.5" dir="ltr">{formatPct(r.percentage)}</td>
                <td className="px-3 py-1.5">
                  {r.due_date ? (
                    <span dir="ltr">
                      {formatDueDate(r.due_date)}
                      {r.estimated && <span className="text-amber-600"> *</span>}
                    </span>
                  ) : (
                    <span className="text-gray-500">{r.due_label}</span>
                  )}
                </td>
                <td className="px-3 py-1.5 font-semibold" dir="ltr">{formatAmount(r.amount)}</td>
                <td className="px-3 py-1.5">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] ${
                      r.status === "مجدول" ? "bg-blue-50 text-blue-700" : "bg-amber-50 text-amber-700"
                    }`}
                  >
                    {r.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="space-y-1 text-xs text-gray-500">
        {hasEstimated && <p>* تاريخ تقديري مبنيّ على الموعد المتوقع للهيكل أو الاستلام، ويتحدّد عند وقوع الحدث.</p>}
        <p>
          كل قسط مقرّب لأقرب {formatAmount(quote.plan.rounding_unit)} {cur}. لكل دفعة مبلغ مخصَّص
          (مقرّباً، وآخر دفعة في الخطة تأخذ باقي السعر)، وآخر قسط فيها يحمل فرق تقريبها — فمجموع الجدول
          يساوي السعر التعاقدي بالضبط، وكل فرق ظاهر في عمود «فرق التقريب».
        </p>
        <p>جدول توضيحي لطريقة الدفع وليس عقداً ولا فاتورة. الشروط النهائية في عقد المطوّر.</p>
      </div>
    </div>
  );
}

// فرق تقريب بإشارته: +12,345 / −19,523.81 / 0
function formatSigned(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  const n = Number(v);
  if (n === 0) return "0";
  return `${n > 0 ? "+" : "−"}${formatAmount(Math.abs(n))}`;
}

function Stat({
  label,
  value,
  strong,
  tone,
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: "ok" | "bad";
}) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-3">
      <p className="text-xs text-gray-500">{label}</p>
      <p
        dir="ltr"
        className={`mt-1 text-end font-bold ${strong ? "text-lg text-brand-700" : "text-gray-800"} ${
          tone === "ok" ? "text-green-700" : tone === "bad" ? "text-red-700" : ""
        }`}
      >
        {value}
      </p>
    </div>
  );
}

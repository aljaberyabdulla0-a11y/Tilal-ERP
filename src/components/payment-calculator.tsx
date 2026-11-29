"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import PaymentQuoteView from "@/components/payment-quote-view";
import { Quote, baghdadToday, dbMessage, formatAmount } from "@/lib/payment-plans";
import { isDecimalString, normalizeDecimalInput } from "@/lib/decimal";

// ============================================================
// حاسبة الدفع على صفحة الوحدة (sql/232).
//
// موظف المبيعات يختار خطة معتمدة، ويعدّل السعر والخصم وتاريخ العقد
// للمعاينة، فيرى الجدول فوراً ويطبعه للزبون. لا يغيّر نِسب الخطة —
// تلك في المسودّة وحدها — ولا يُحفظ شيء: المعاينة عرضٌ لا التزام.
// الحساب كلّه في payment_plan_quote بالقاعدة.
// ============================================================
export default function PaymentCalculator({
  unitId,
  projectId,
  unitPrice,
  plans,
  canManage,
}: {
  unitId: string;
  projectId: string | null;
  unitPrice: number | null;
  plans: { id: string; name: string; is_default: boolean; description: string | null }[];
  canManage: boolean;
}) {
  const supabase = createClient();
  const [planId, setPlanId] = useState(
    plans.find((p) => p.is_default)?.id ?? plans[0]?.id ?? "",
  );
  const [price, setPrice] = useState(unitPrice ? String(unitPrice) : "");
  const [discount, setDiscount] = useState("");
  const [date, setDate] = useState(baghdadToday());
  const [quote, setQuote] = useState<Quote | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // المبالغ نصّاً إلى القاعدة (NUMERIC) — لا تمرّ برقم JS (235)
  const dec = (s: string) => normalizeDecimalInput(s);
  const positive = (s: string) => isDecimalString(s) && !/^0*(\.0*)?$/.test(s);

  useEffect(() => {
    if (!planId) return;
    const base = dec(price);
    const disc = dec(discount);
    if (!positive(base) || (disc !== "" && !isDecimalString(disc))) {
      setQuote(null);
      setErr(unitPrice ? null : "سعر الوحدة غير مسجَّل — أدخل السعر المتفق عليه للمعاينة.");
      return;
    }
    // تأخير قصير: لا نسأل القاعدة مع كل ضغطة مفتاح
    const t = setTimeout(async () => {
      setBusy(true);
      const { data, error } = await supabase.rpc("payment_plan_quote", {
        p_plan: planId,
        p_base_price: base,
        p_discount: disc || "0",
        p_contract_date: date || null,
      });
      setBusy(false);
      if (error) {
        setQuote(null);
        setErr(dbMessage(error));
      } else {
        setErr(null);
        setQuote(data as Quote);
      }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, price, discount, date]);

  if (plans.length === 0) {
    return (
      <p className="py-4 text-center text-sm text-gray-400">
        لا توجد خطة دفع معتمدة لهذا المشروع.
        {canManage && projectId && (
          <>
            {" "}
            <Link href={`/dashboard/projects/${projectId}/payment-plans`} className="text-brand-700 underline">
              إعداد خطط الدفع
            </Link>
          </>
        )}
      </p>
    );
  }

  const selected = plans.find((p) => p.id === planId);
  const printHref =
    quote && quote.issues.length === 0
      ? `/dashboard/units/${unitId}/payment-quote?` +
        new URLSearchParams({
          plan: planId,
          price: dec(price),
          ...(discount ? { discount: dec(discount) } : {}),
          date,
        }).toString()
      : undefined;

  const input = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none";

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-xs text-gray-500">خطة الدفع</span>
          <select value={planId} onChange={(e) => setPlanId(e.target.value)} className={input}>
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.is_default ? " ★" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-gray-500">السعر الأساسي (د.ع)</span>
          <input
            inputMode="decimal"
            dir="ltr"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder={unitPrice ? formatAmount(unitPrice) : "أدخل السعر"}
            className={input}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-gray-500">الخصم (د.ع) — للمعاينة</span>
          <input
            inputMode="decimal"
            dir="ltr"
            value={discount}
            onChange={(e) => setDiscount(e.target.value)}
            placeholder="0"
            className={input}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-gray-500">تاريخ توقيع العقد المتوقع</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={input} />
        </label>
        {selected?.description && (
          <p className="self-end text-xs text-gray-500 sm:col-span-3">{selected.description}</p>
        )}
      </div>

      {err && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{err}</p>
      )}
      {busy && !quote && <p className="py-6 text-center text-sm text-gray-400">جارٍ الاحتساب…</p>}
      {quote && (
        <div className={busy ? "opacity-60 transition" : "transition"}>
          <PaymentQuoteView quote={quote} printHref={printHref} />
        </div>
      )}
    </div>
  );
}

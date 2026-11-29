import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getUnit } from "@/lib/estate";
import PaymentQuoteView from "@/components/payment-quote-view";
import { Quote, dbMessage, formatAmount, formatDueDate } from "@/lib/payment-plans";
import { isDecimalString, normalizeDecimalInput } from "@/lib/decimal";

// ============================================================
// جدول الدفع للطباعة — صفحة مستقلة تُفتح من حاسبة الوحدة.
//
// المعطيات في الرابط (الخطة، السعر، الخصم، التاريخ) والحساب يُعاد
// في القاعدة عند فتحها، فما يُطبع هو ناتج payment_plan_quote لا نسخة
// من المتصفّح. والسياسة نفسها تحكم: خطة لا يراها السائل لا تُطبع.
// ============================================================
export default async function PaymentQuotePrintPage({
  params,
  searchParams,
}: {
  params: { id: string };
  searchParams: { plan?: string; price?: string; discount?: string; date?: string };
}) {
  const unit = await getUnit(params.id);
  if (!unit) notFound();

  const supabase = await createClient();
  // السعر والخصم نصّاً إلى القاعدة (NUMERIC) — لا يمرّان برقم JS (235)
  const priceIn = normalizeDecimalInput(String(searchParams.price ?? unit.price ?? ""));
  const discIn = normalizeDecimalInput(String(searchParams.discount ?? "0"));
  const price = isDecimalString(priceIn) ? priceIn : null;
  const discount = isDecimalString(discIn) ? discIn : "0";
  const { data, error } = searchParams.plan
    ? await supabase.rpc("payment_plan_quote", {
        p_plan: searchParams.plan,
        p_base_price: price,
        p_discount: discount,
        p_contract_date: searchParams.date || null,
      })
    : { data: null, error: { message: "لم تُحدَّد خطة الدفع" } };
  const quote = data as Quote | null;

  const lines: [string, string][] = [
    ["المشروع", unit.project || "—"],
    ["الوحدة", unit.unit_code || "—"],
    ["الموقع", unit.node_path || "—"],
    ["النوع", unit.unit_type],
    ["المساحة", unit.space_m2 ? `${formatAmount(unit.space_m2)} م²` : "—"],
  ];
  if (quote) {
    lines.push(
      ["خطة الدفع", quote.plan.name],
      ["تاريخ العقد المفترض", formatDueDate(quote.contract_date)],
      ["تاريخ الإصدار", formatDueDate(new Date().toISOString())],
    );
  }

  return (
    <main className="min-h-screen bg-white p-6 print:p-0">
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="flex items-center justify-between print:hidden">
          <Link href={`/dashboard/units/${unit.id}`} className="text-sm text-gray-500 hover:text-brand-700">
            ← الوحدة
          </Link>
        </div>

        <header className="border-b pb-4">
          <h1 className="text-xl font-bold text-brand-700">جدول الدفع المقترح</h1>
          <dl className="mt-3 grid grid-cols-2 gap-x-8 gap-y-1 text-sm sm:grid-cols-3">
            {lines.map(([k, v]) => (
              <div key={k} className="flex gap-2">
                <dt className="text-gray-500">{k}:</dt>
                <dd className="font-medium text-gray-800">{v}</dd>
              </div>
            ))}
          </dl>
        </header>

        {quote ? (
          <PaymentQuoteView quote={quote} />
        ) : (
          <p className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            {dbMessage(error)}
          </p>
        )}
      </div>
    </main>
  );
}

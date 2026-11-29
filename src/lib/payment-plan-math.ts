import {
  Dec,
  add,
  cmp,
  decFromInt,
  divInt,
  mulInt,
  parseDec,
  sign,
  sub,
  toDecString,
} from "@/lib/decimal";

// ============================================================
// حساب نِسب خطة الدفع في الواجهة — الدالة المركزية الوحيدة (235).
//
// نسخة طبق الأصل من القاعدة: payment_plan_shares (الحصص والباقي)
// و payment_plan_issues (المجموع ضمن السماحية). المحرّر يعرض منها
// المؤشّر والإسهام ونسبة «الباقي»؛ والحكم النهائي للقاعدة بعد الحفظ،
// بالسماحية نفسها — فلا تقبل الواجهة ما ترفضه القاعدة ولا العكس.
//
// لا Number ولا parseFloat ولا toFixed: كل شيء Dec (BigInt) من decimal.ts.
// ============================================================

// = payment_plan_pct_tolerance() في sql/235 — اختبارٌ يقارن الرقمين.
// 10⁻⁹ نقطة مئوية: تقبل تمثيل النسب الدورية بـ 12 منزلة فأكثر، وترفض
// الأخطاء الحقيقية (0.4524 × 42 = 100.0008٪). أثرها ≤ السعر × 10⁻¹¹.
export const PCT_TOLERANCE = "0.000000001";

// الحصص والمجاميع تُعرض بـ 9 منازل بلا أصفار: 19.0000000000000008 ← «19»
export const SHARE_DISPLAY_DECIMALS = 9;
// نسبة القسط المحسوبة («الباقي») تُعرض بـ 18 منزلة كما في الحاسبة
export const UNIT_DISPLAY_DECIMALS = 18;
// ما يُحفظ لدفعة «الباقي» للمرجع (القاعدة تتجاهله) = حدّ الإدخال
export const UNIT_STORE_DECIMALS = 24;

export type PlanRowInput = {
  percentage: string;       // كما أُدخل، نصّاً
  installment_count: number | string;
  enabled: boolean;
  fills_remainder: boolean;
};

export type PlanShares = {
  shares: Dec[];            // حصّة كل صفّ بترتيبه (0 للمعطّل)
  total: Dec;               // مجموع الحصص الدقيق
  totalExact: string;       // نصّاً بالدقّة الكاملة
  totalDisplay: string;     // «100» متى كان ضمن السماحية، وإلا الدقيق
  withinTolerance: boolean;
  remainder: Dec | null;    // حصّة دفعة «الباقي» إن وُجدت
  remainderUnit: Dec | null;// نسبة قسطها (null إن لم يبقَ شيء)
  invalidRows: number[];    // صفوف نسبتها ليست رقماً صالحاً
};

const ZERO = decFromInt(0);
const HUNDRED = decFromInt(100);
const TOL = parseDec(PCT_TOLERANCE)!;

const countOf = (r: PlanRowInput) => {
  const n = Math.trunc(Number(r.installment_count));
  return Number.isFinite(n) && n >= 1 ? n : 1;
};

const absDec = (a: Dec): Dec => (sign(a) < 0 ? sub(ZERO, a) : a);

export function withinTolerance(total: Dec): boolean {
  return cmp(absDec(sub(total, HUNDRED)), TOL) <= 0;
}

// = payment_plan_shares: الحصّة = النسبة × العدد، و«الباقي» = 100 − البقية المفعّلة
export function computePlanShares(rows: PlanRowInput[]): PlanShares {
  const invalidRows: number[] = [];
  const fixed = rows.map((r, i) => {
    if (!r.enabled || r.fills_remainder) return ZERO;
    const p = parseDec(r.percentage);
    if (p === null) {
      invalidRows.push(i);
      return ZERO;
    }
    return mulInt(p, countOf(r));
  });
  const fixedTotal = fixed.reduce(add, ZERO);
  const remIdx = rows.findIndex((r) => r.enabled && r.fills_remainder);
  const remainder = remIdx >= 0 ? sub(HUNDRED, fixedTotal) : null;
  const remainderUnit =
    remainder !== null && sign(remainder) > 0 ? divInt(remainder, countOf(rows[remIdx])) : null;
  const shares = fixed.map((s, i) => (i === remIdx && remainder !== null ? remainder : s));
  const total = remainder !== null ? add(fixedTotal, remainder) : fixedTotal;
  const ok = withinTolerance(total);
  return {
    shares,
    total,
    totalExact: toDecString(total, 30),
    totalDisplay: ok ? "100" : toDecString(total, 30),
    withinTolerance: ok,
    remainder,
    remainderUnit,
    invalidRows,
  };
}

// حصّة للعرض: 9 منازل بلا أصفار — القيمة الدقيقة لا تُمسّ
export const shareDisplay = (s: Dec): string => toDecString(s, SHARE_DISPLAY_DECIMALS);

// ما يُحفظ في percentage لدفعة «الباقي» (مرجع فقط — القاعدة تحسبها بنفسها)
export function remainderStoredValue(unit: Dec | null): string {
  return unit !== null && cmp(unit, HUNDRED) <= 0 ? toDecString(unit, UNIT_STORE_DECIMALS) : "1";
}

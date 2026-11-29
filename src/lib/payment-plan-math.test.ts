import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toDecString } from "./decimal";
import {
  PCT_TOLERANCE,
  PlanRowInput,
  computePlanShares,
  remainderStoredValue,
  shareDisplay,
} from "./payment-plan-math";

const row = (percentage: string, installment_count = 1, extra: Partial<PlanRowInput> = {}): PlanRowInput => ({
  percentage,
  installment_count,
  enabled: true,
  fills_remainder: false,
  ...extra,
});

const BASE = [row("13"), row("18"), row("20"), row("1", 30)];

describe("payment-plan-math — الدالة المركزية في الواجهة (235)", () => {
  it("السماحية = payment_plan_pct_tolerance() في sql/235 (نسخة واحدة في الطرفين)", () => {
    const sql = readFileSync(join(__dirname, "../../sql/235_payment_plan_tolerance.sql"), "utf8");
    const m = sql.match(/payment_plan_pct_tolerance\(\)\s*returns numeric[^$]*\$\$\s*select\s+([0-9.]+)::numeric/);
    expect(m?.[1]).toBe(PCT_TOLERANCE);
  });

  it("الإلزامي: 13 + 18 + 20 + 1×30 + 0.4523809523809524×42 ⇒ «100٪»", () => {
    const r = computePlanShares([...BASE, row("0.4523809523809524", 42)]);
    expect(r.withinTolerance).toBe(true);
    expect(r.totalDisplay).toBe("100");
    expect(r.totalExact).toBe("100.0000000000000008");
    expect(shareDisplay(r.shares[4])).toBe("19");
    expect(toDecString(r.shares[4], 30)).toBe("19.0000000000000008");
  });

  it("float يعطي رقماً مختلفاً عن الدقيق — والحساب هنا لا يمرّ به", () => {
    // float يعطي «19» و«100» — يُخفي الانحراف لا يُظهره؛ الدقيق 19.0000000000000008.
    // فرقم 100.0000000000000008 الذي ظهر للمستخدم من الحساب الدقيق في القاعدة، لا من float.
    expect(String(0.4523809523809524 * 42)).not.toBe("19.0000000000000008");
    const r = computePlanShares([row("0.4523809523809524", 42)]);
    expect(toDecString(r.shares[0], 30)).toBe("19.0000000000000008");
  });

  it("19٪ على 42 بالباقي تلقائياً: 100 بالضبط ونسبة القسط بـ 24 منزلة", () => {
    const r = computePlanShares([...BASE, row("1", 42, { fills_remainder: true })]);
    expect(r.totalExact).toBe("100");
    expect(toDecString(r.remainder!, 30)).toBe("19");
    expect(remainderStoredValue(r.remainderUnit)).toBe("0.452380952380952380952381");
    expect(toDecString(r.remainderUnit!, 18)).toBe("0.452380952380952381");
  });

  it("7٪ على 36 و 11٪ على 24 بـ 16 منزلة ⇒ «100٪»", () => {
    const a = computePlanShares([row("93"), row("0.1944444444444444", 36)]);
    expect(a.withinTolerance && a.totalDisplay).toBe("100");
    expect(shareDisplay(a.shares[1])).toBe("7");
    const b = computePlanShares([row("89"), row("0.4583333333333333", 24)]);
    expect(b.withinTolerance && b.totalDisplay).toBe("100");
    expect(shareDisplay(b.shares[1])).toBe("11");
  });

  it("18 منزلة ⇒ «100٪» والدقيق محفوظ", () => {
    const r = computePlanShares([row("89"), row("0.458333333333333333", 24)]);
    expect(r.totalDisplay).toBe("100");
    expect(r.totalExact).toBe("99.999999999999999992");
  });

  it("الأخطاء الحقيقية لا تُخفى: 0.4524×42 ⇒ 100.0008، و 0.45238×42 ⇒ 99.99996", () => {
    const a = computePlanShares([...BASE, row("0.4524", 42)]);
    expect(a.withinTolerance).toBe(false);
    expect(a.totalDisplay).toBe("100.0008");
    const b = computePlanShares([...BASE, row("0.45238", 42)]);
    expect(b.withinTolerance).toBe(false);
    expect(b.totalDisplay).toBe("99.99996");
  });

  it("حدّ السماحية: 10⁻⁹ مقبول و 1.02×10⁻⁹ مرفوض (كما في 235b)", () => {
    expect(computePlanShares([row("50.0000000005"), row("50.0000000005")]).withinTolerance).toBe(true);
    const r = computePlanShares([row("50.00000000051"), row("50.00000000051")]);
    expect(r.withinTolerance).toBe(false);
    expect(r.totalDisplay).toBe("100.00000000102");
  });

  it("المعطّل لا يُحسب، والمدخل غير الصالح يُعلَّم لا يُخمَّن", () => {
    const r = computePlanShares([row("50"), row("50", 1, { enabled: false }), row("abc")]);
    expect(r.totalExact).toBe("50");
    expect(r.invalidRows).toEqual([2]);
  });

  it("الباقي صفر أو سالب ⇒ لا نسبة قسط، ويُحفظ مرجع صالح", () => {
    const r = computePlanShares([row("100"), row("1", 12, { fills_remainder: true })]);
    expect(r.remainderUnit).toBeNull();
    expect(remainderStoredValue(r.remainderUnit)).toBe("1");
  });
});

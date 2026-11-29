import { describe, expect, it } from "vitest";
import {
  PCT_MAX_DECIMALS,
  add,
  decFromInt,
  decimalsOf,
  divInt,
  mulInt,
  normalizeDecimalInput,
  parseDec,
  sub,
  toDecString,
  trimDecimalString,
} from "./decimal";

// 234 — النِّسب في الواجهة تُحسب بلا float ولا تُقطع
describe("decimal — دقّة النسب (234)", () => {
  const ACC = "0.452380952380952381";

  it("قيمة القبول تمرّ كاملة: نصّ ← Dec ← نصّ", () => {
    const d = parseDec(ACC)!;
    expect(toDecString(d)).toBe(ACC);
    expect(decimalsOf(ACC)).toBe(18);
  });

  it("float يقطعها — ولهذا لا نستعمله", () => {
    expect(String(Number(ACC))).not.toBe(ACC);
  });

  it("× 42 بدقّة كاملة: 19.000000000000000002 (لا 19.000000000000004)", () => {
    expect(toDecString(mulInt(parseDec(ACC)!, 42))).toBe("19.000000000000000002");
  });

  it("الباقي: 100 − 81 = 19 ثم ÷ 42 إلى 24 منزلة", () => {
    const fixed = [parseDec("13")!, parseDec("18")!, parseDec("20")!, mulInt(parseDec("1")!, 30)].reduce(add);
    const rem = sub(decFromInt(100), fixed);
    expect(toDecString(rem)).toBe("19");
    expect(toDecString(divInt(rem, 42), 24)).toBe("0.452380952380952380952381");
    expect(toDecString(divInt(rem, 42), 18)).toBe(ACC);
  });

  it("0.1 + 0.2 = 0.3 بالضبط (float يعطي 0.30000000000000004)", () => {
    expect(toDecString(add(parseDec("0.1")!, parseDec("0.2")!))).toBe("0.3");
  });

  it("لا أصفار زائدة في العرض", () => {
    expect(toDecString(parseDec("13.000000000000")!)).toBe("13");
    expect(trimDecimalString("13.000000000000")).toBe("13");
    expect(trimDecimalString("0.4500")).toBe("0.45");
    expect(trimDecimalString("100")).toBe("100");
  });

  it("اللصق: أرقام عربية وفاصلة عربية وعلامة ٪ ومسافات", () => {
    expect(normalizeDecimalInput("٠٫٤٥٢٣٨٠٩٥٢٣٨٠٩٥٢٣٨١")).toBe(ACC);
    expect(normalizeDecimalInput(" 0.452380952380952381 ٪")).toBe(ACC);
    expect(normalizeDecimalInput("۱۹")).toBe("19");
  });

  it("المدخل غير الصالح يُرفض لا يُخمَّن", () => {
    expect(parseDec("abc")).toBeNull();
    expect(parseDec("1.2.3")).toBeNull();
    expect(parseDec("-5")).toBeNull();
    expect(parseDec("")).toBeNull();
  });

  it("حدّ الإدخال 24 منزلة، والداخلي أوسع منه", () => {
    expect(PCT_MAX_DECIMALS).toBe(24);
    const s24 = "0." + "1".repeat(24);
    expect(toDecString(parseDec(s24)!, 24)).toBe(s24);
  });
});

// ============================================================
// حساب عشري دقيق للنِّسب في الواجهة (234) — بلا JavaScript float.
//
// الرقم نصٌّ يُحوَّل إلى عدد صحيح كبير (BigInt) مضروباً في 10^SCALE،
// فالجمع والطرح والضرب في عدد صحيح دقيقة تماماً، والقسمة تُقرَّب
// نصفاً إلى الأعلى عند المنزلة SCALE وحدها. المرجع النهائي يبقى
// القاعدة (payment_plan_shares)؛ هذا لما تعرضه الواجهة قبل الحفظ.
//
// لا مكتبة عشرية في المشروع، ولا حاجة لاعتماد جديد لأربع عمليات.
// ============================================================

export const PCT_MAX_DECIMALS = 24; // = قيد القاعدة scale(percentage) ≤ 24
const SCALE = 30;                   // داخلياً أوسع من حدّ الإدخال
const ZERO = BigInt(0);
// 10^n بلا عامل ** (هدف TypeScript في المشروع أقدم من es2016)
const pow10 = (n: number): bigint => BigInt("1" + "0".repeat(n));
const FACTOR = pow10(SCALE);

export type Dec = bigint;

// الأرقام العربية والفاصلة العربية تُقبل عند اللصق: «٠٫٤٥» ← «0.45»
export function normalizeDecimalInput(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/[٫,]/g, ".")
    .replace(/[\s٬_]/g, "")
    .replace(/[٪%]/g, "");
}

const DEC_RE = /^\d+(\.\d+)?$|^\.\d+$/;

export function isDecimalString(s: string): boolean {
  return DEC_RE.test(s.trim());
}

export function decimalsOf(s: string): number {
  const t = s.trim();
  const i = t.indexOf(".");
  return i < 0 ? 0 : t.length - i - 1;
}

// نصّ ← Dec. يرفض ما ليس رقماً عشرياً موجباً، ويرفض ما يتجاوز SCALE منزلة
export function parseDec(s: string | number | null | undefined): Dec | null {
  if (s === null || s === undefined) return null;
  const t = String(s).trim();
  if (!isDecimalString(t)) return null;
  const [i = "0", f = ""] = t.split(".");
  if (f.length > SCALE) return null;
  return BigInt(i || "0") * FACTOR + BigInt((f + "0".repeat(SCALE)).slice(0, SCALE) || "0");
}

export const decFromInt = (n: number): Dec => BigInt(Math.trunc(n)) * FACTOR;
export const mulInt = (a: Dec, n: number): Dec => a * BigInt(Math.trunc(n));
export const add = (a: Dec, b: Dec): Dec => a + b;
export const sub = (a: Dec, b: Dec): Dec => a - b;
export const isZero = (a: Dec): boolean => a === ZERO;
export const sign = (a: Dec): number => (a > ZERO ? 1 : a < ZERO ? -1 : 0);
export const cmp = (a: Dec, b: Dec): number => (a > b ? 1 : a < b ? -1 : 0);

// قسمة على عدد صحيح موجب، مقرّبة نصفاً إلى الأعلى عند المنزلة SCALE
export function divInt(a: Dec, n: number): Dec {
  const d = BigInt(Math.trunc(n));
  if (d <= ZERO) throw new Error("divInt: divisor must be positive");
  const neg = a < ZERO;
  const abs = neg ? -a : a;
  const q = (abs * BigInt(2) + d) / (d * BigInt(2));
  return neg ? -q : q;
}

// Dec ← نصّ بلا أصفار زائدة، مقرّباً إلى digits منزلة (نصفاً إلى الأعلى)
export function toDecString(a: Dec, digits: number = PCT_MAX_DECIMALS): string {
  const drop = SCALE - Math.min(Math.max(digits, 0), SCALE);
  let v = a < ZERO ? -a : a;
  if (drop > 0) {
    const m = pow10(drop);
    v = (v + m / BigInt(2)) / m;
  }
  const keep = SCALE - drop;
  const s = v.toString().padStart(keep + 1, "0");
  const ip = keep ? s.slice(0, -keep) : s;
  const fp = keep ? s.slice(-keep).replace(/0+$/, "") : "";
  const out = fp ? `${ip}.${fp}` : ip;
  return a < ZERO && out !== "0" ? `-${out}` : out;
}

// نصّ عشري للعرض بلا أصفار زائدة ولا تحويل إلى float: «13.000» ← «13»
export function trimDecimalString(s: string | number | null | undefined): string {
  if (s === null || s === undefined || s === "") return "";
  const t = String(s).trim();
  if (!t.includes(".")) return t;
  return t.replace(/0+$/, "").replace(/\.$/, "");
}

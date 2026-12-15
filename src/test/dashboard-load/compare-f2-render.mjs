// مقارنة عرض F2 قبل/بعد: node src/test/dashboard-load/compare-f2-render.mjs <dir> [before] [after]
// يقارن النصّ المعروض وأخطاء الأقسام لكل (بيانات|دور|فترة)، ويعدّ crm_report_query.
import fs from "node:fs";
import path from "node:path";

const [dir, b = "before", a = "after"] = process.argv.slice(2);
const load = (l) => JSON.parse(fs.readFileSync(path.join(dir, `${l}-f2-render.json`), "utf8"));
const B = load(b), A = load(a);
const keys = Array.from(new Set([...Object.keys(B), ...Object.keys(A)])).sort();
let same = 0;
const diffs = [], rq = {};
for (const k of keys) {
  const x = B[k], y = A[k];
  if (!x || !y) { diffs.push(`${k}: missing in ${x ? a : b}`); continue; }
  const role = k.split("|")[1];
  (rq[role] ??= new Set()).add(`${x.rq}→${y.rq}`);
  if (x.text === y.text && JSON.stringify(x.errors) === JSON.stringify(y.errors)) { same++; continue; }
  let i = 0;
  while (i < x.text.length && x.text[i] === y.text[i]) i++;
  diffs.push(`${k}: first difference at ${i}\n   ${b}: …${x.text.slice(Math.max(0, i - 120), i + 120)}\n   ${a}: …${y.text.slice(Math.max(0, i - 120), i + 120)}`);
}
console.log(`renders: ${keys.length}  identical: ${same}  different: ${diffs.length}`);
console.log("crm_report_query per load:", Object.fromEntries(Object.entries(rq).map(([r, s]) => [r, [...s].join(", ")])));
for (const d of diffs.slice(0, 10)) console.log(d);
process.exit(diffs.length ? 1 : 0);

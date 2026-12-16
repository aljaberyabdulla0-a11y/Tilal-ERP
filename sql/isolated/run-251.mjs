// ============================================================
// تشغيل 251 في بيئة معزولة (PGlite في الذاكرة، بلا شبكة).   npm run test:sql251
//
//   1) الفحص المسبق: بلا 237، وبلا 246 ⇒ توقّف واضح
//   2) بنية الإنتاج + 237 + 246 + 249 + 250، ثم 251 ⇒ 251b ⇒ ROLLBACK_OK، و237b و250b ما زالتا تنجحان
//   3) لم يُضَف إلى المخطّط إلا ثلاث دوالّ
//   4) إعادة 251 (بنهايات CRLF)، ثم 251r مرّتين = ما قبلها، ثم 251 من جديد
// ============================================================
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const sqlDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.resolve(sqlDir, p), "utf8").replace(/\r/g, "");
const db = new PGlite();
let step = 0;
const ok = (s) => console.log(`${String(++step).padStart(2, "0")}  ✓ ${s}`);
const die = (s) => { console.error(`\n✗ ${s}`); process.exit(1); };

async function message(sql) {
  try { await db.exec(sql); } catch (e) { await db.exec("rollback"); return String(e.message); }
  return "(بلا استثناء)";
}
async function passes(label, sql) {
  const m = await message(sql);
  if (!m.startsWith("ROLLBACK_OK")) die(`${label}: ${m}`);
  ok(`${label}: ${m.slice(0, 160)}`);
}
const schema = async () => (await db.query(`select x from (
  select 'fn:'||p.oid::regprocedure::text||':'||md5(replace(pg_get_functiondef(p.oid), chr(13), ''))||':'||coalesce(p.proacl::text,'')||':'||p.proowner::regrole::text x
    from pg_proc p where p.pronamespace='public'::regnamespace
  union all select 'col:'||a.attrelid::regclass::text||'.'||a.attname||':'||format_type(a.atttypid,a.atttypmod) from pg_attribute a join pg_class c on c.oid=a.attrelid
    where c.relnamespace='public'::regnamespace and c.relkind in ('r','v') and a.attnum>0 and not a.attisdropped
  union all select 'pol:'||tablename||'.'||policyname||':'||cmd||':'||coalesce(qual,'')||':'||coalesce(with_check,'') from pg_policies where schemaname='public'
  union all select 'trg:'||pg_get_triggerdef(t.oid) from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal and c.relnamespace='public'::regnamespace
  union all select 'grant:'||table_name||':'||grantee||':'||privilege_type from information_schema.role_table_grants where table_schema='public'
  union all select 'page:'||to_jsonb(p)::text from public.social_agent_pages p
) s order by x`)).rows.map((r) => r.x);
const diff = (a, b) => { const A = new Set(a), B = new Set(b); return [...a.filter((x) => !B.has(x)), ...b.filter((x) => !A.has(x))]; };
const same = (label, a, b) => { const d = diff(a, b); if (d.length) die(`${label}:\n  ${d.slice(0, 10).join("\n  ")}`); ok(`${label}: ${b.length} عنصراً متطابقة`); };
// آخر نتيجة في الملفّ = ما يراه المالك في SQL Editor
const verdict = (label, results) => {
  const row = results.at(-1).rows[0] ?? {};
  const bad = Object.entries(row).filter(([k, v]) => v !== true && k !== "الوكيل متوقّف");
  if (bad.length || Object.keys(row).length === 0) die(`${label}: ${JSON.stringify(row)}`);
  ok(`${label}: ${JSON.stringify(row)}`);
};

const M251 = read("251_ai_pages.sql"), T251 = read("251b_ai_pages_tests.sql"), R251 = read("251r_ai_pages_rollback.sql");

for (const f of ["isolated/clone_base.sql", "235s_social_agent_core.sql", "235t_social_agent_pages.sql", "isolated/clone_seed.sql", "isolated/clone_marketing.sql"]) await db.exec(read(f));
const bare = await message(M251);
if (!bare.includes("طبّق 237 أولاً")) die(`251 بلا 237: ${bare}`);
ok("251 بلا 237 ⇒ توقّف واضح");
await db.exec(`begin;\n${read("237_ai_foundation.sql")}\ncommit;`);
const no246 = await message(M251);
if (!no246.includes("126 و246")) die(`251 بلا 246: ${no246}`);
ok("251 بلا 246 ⇒ توقّف واضح");
for (const f of ["246_meta_candidate_integration.sql", "249_ai_thread_active_account.sql", "250_ai_page_instructions.sql"]) await db.exec(read(f));
const before = await schema();

verdict("251 (الملفّ حرفاً بمعاملته)", await db.exec(M251));
await passes("251b", T251);
await passes("237b بعد 251", read("237b_ai_foundation_tests.sql"));
await passes("250b بعد 251", read("250b_ai_page_instructions_tests.sql"));
const after = await schema();
const changed = diff(before, after).map((x) => /^fn:(\w+)\(/.exec(x)?.[1] ?? x).sort();
if (changed.join() !== "ai_page_add,ai_page_set_active,ai_pages_guard") die(`251 غيّرت غير المقصود:\n  ${changed.join("\n  ")}`);
ok("251 أضافت ثلاث دوالّ فقط؛ الجداول والسياسات والمحفّزات والصفحات كما هي");

verdict("إعادة 251 (بنهايات CRLF)", await db.exec(M251.replace(/\n/g, "\r\n")));
same("بعد الإعادة = أوّل تطبيق", after, await schema());
verdict("251r", await db.exec(R251));
same("بعد 251r = قبل 251", before, await schema());
verdict("251r ثانيةً", await db.exec(R251));
await db.exec(M251);
await passes("251 بعد التراجع ⇒ 251b", T251);
console.log("\nكل الخطوات نجحت.");
await db.close();

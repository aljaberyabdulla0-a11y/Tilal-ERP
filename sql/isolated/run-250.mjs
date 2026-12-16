// ============================================================
// تشغيل 250 في بيئة معزولة (PGlite في الذاكرة، بلا شبكة).   npm run test:sql250
//
//   1) بنية الإنتاج + 237 + 249
//   2) 250 ⇒ 250b ⇒ ROLLBACK_OK، و237b و249b ما زالتا تنجحان
//   3) لم يُضَف إلى المخطّط إلا دالّة واحدة
//   4) إعادة 250 (بنهايات CRLF)، ثم 250r مرّتين = ما قبلها، ثم 250 من جديد
//   5) الفحص المسبق: بلا محفّز التدقيق، وبلا 237 ⇒ توقّف بلا أثر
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

const M237 = read("237_ai_foundation.sql"), M249 = read("249_ai_thread_active_account.sql");
const M250 = read("250_ai_page_instructions.sql"), T250 = read("250b_ai_page_instructions_tests.sql"), R250 = read("250r_ai_page_instructions_rollback.sql");

for (const f of ["isolated/clone_base.sql", "235s_social_agent_core.sql", "235t_social_agent_pages.sql", "isolated/clone_seed.sql"]) await db.exec(read(f));
const bare = await message(M250);
if (!bare.includes("طبّق 237 أولاً")) die(`250 بلا 237: ${bare}`);
ok("250 بلا 237 ⇒ توقّف واضح");
await db.exec(`begin;\n${M237}\ncommit;`);
await db.exec(M249);
const s249 = await schema();

verdict("250 (الملفّ حرفاً بمعاملته)", await db.exec(M250));
await passes("250b", T250);
await passes("237b بعد 250", read("237b_ai_foundation_tests.sql"));
await passes("249b بعد 250", read("249b_ai_thread_active_account_tests.sql"));
const s250 = await schema();
const changed = diff(s249, s250);
if (changed.length !== 1 || !changed[0].startsWith("fn:ai_page_set_instructions(text,text,text):")) die(`250 غيّرت غير المقصود:\n  ${changed.join("\n  ")}`);
ok("250 أضافت دالّة واحدة فقط؛ الجداول والسياسات والمحفّزات والصفحات كما هي");

verdict("إعادة 250 (بنهايات CRLF)", await db.exec(M250.replace(/\n/g, "\r\n")));
same("بعد الإعادة = أوّل تطبيق", s250, await schema());
await passes("250b على نسخة CRLF", T250);
verdict("250r", await db.exec(R250));
same("بعد 250r = قبل 250", s249, await schema());
verdict("250r ثانيةً", await db.exec(R250));

await db.exec("alter table public.social_agent_pages disable trigger trg_audit_social_agent_pages");
const noAudit = await message(M250);
if (!noAudit.includes("محفّز تدقيق")) die(`250 بلا تدقيق: ${noAudit}`);
same("250 بلا محفّز التدقيق ⇒ توقّف بلا أثر", s249, await schema());
await db.exec("alter table public.social_agent_pages enable trigger trg_audit_social_agent_pages");
await db.exec(M250);
await passes("250 بعد التراجع ⇒ 250b", T250);
console.log("\nكل الخطوات نجحت.");
await db.close();

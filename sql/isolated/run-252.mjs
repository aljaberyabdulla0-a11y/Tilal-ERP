// ============================================================
// تشغيل 252 في بيئة معزولة (PGlite في الذاكرة، بلا شبكة).   npm run test:sql252
//
//   1) بنية الإنتاج + 237 + 246 + 249 + 250 + 251، ثم 252 ⇒ 252b ⇒ ROLLBACK_OK، واختبارات ما قبلها ما زالت تنجح
//   2) ما تغيّر من القائم: دالّتا الوضع وحدهما
//   3) إعادة 252 (بنهايات CRLF)، ثم 252r مرّتين = ما قبلها، ثم 252 من جديد
//   4) 252r ووكيلٌ يعمل بموافقة ⇒ يتوقّف، ولا يبدأ الإرسال
//   5) الفحص المسبق يرفض دالّة معدَّلة يدوياً، بلا أثر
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

const M252 = read("252_ai_replies.sql"), T252 = read("252b_ai_replies_tests.sql"), R252 = read("252r_ai_replies_rollback.sql");

for (const f of ["isolated/clone_base.sql", "235s_social_agent_core.sql", "235t_social_agent_pages.sql", "isolated/clone_seed.sql", "isolated/clone_marketing.sql"]) await db.exec(read(f));
await db.exec(`begin;\n${read("237_ai_foundation.sql").replace(/\n/g, "\r\n")}\ncommit;`);
for (const f of ["246_meta_candidate_integration.sql", "249_ai_thread_active_account.sql", "250_ai_page_instructions.sql", "251_ai_pages.sql"]) await db.exec(read(f));
await db.exec("update public.social_agent_settings set value = 'false' where key = 'enabled'; update public.ai_agents set status = 'stopped';");
const before = await schema();

verdict("252 (الملفّ حرفاً بمعاملته)", await db.exec(M252));
await passes("252b", T252);
// 237b يشترط أن supervised مرفوض: تغيّر عمداً هنا، فلا يُعاد
for (const t of ["249b_ai_thread_active_account_tests", "250b_ai_page_instructions_tests", "251b_ai_pages_tests"]) await passes(`${t.slice(0, 4)} بعد 252`, read(`${t}.sql`));
const after = await schema();
const gone = before.filter((x) => !new Set(after).has(x)).map((x) => /^fn:(\w+)\(/.exec(x)?.[1] ?? x).sort();
if (gone.join() !== "ai_agent_set_mode,ai_apply_runtime") die(`252 غيّرت غير المقصود:\n  ${gone.join("\n  ")}`);
ok("252 غيّرت من القائم دالّتي الوضع وحدهما؛ والباقي إضافات");

verdict("إعادة 252 (بنهايات CRLF)", await db.exec(M252.replace(/\n/g, "\r\n")));
same("بعد الإعادة = أوّل تطبيق", after, await schema());
await db.exec("update public.ai_agents set mode = 'supervised', status = 'running'; select public.ai_apply_runtime(id) from public.ai_agents;");
verdict("252r ووكيلٌ يعمل بموافقة", await db.exec(R252));
const st = (await db.query("select a.status, a.mode, (select value from public.social_agent_settings where key = 'enabled') v from public.ai_agents a")).rows[0];
if (st.status !== "stopped" || st.mode !== "autonomous" || st.v !== false) die(`بعد 252r: ${JSON.stringify(st)}`);
ok("بعد 252r الوكيل متوقّف، لا يرسل");
same("بعد 252r = قبل 252", before, await schema());
verdict("252r ثانيةً", await db.exec(R252));
await db.exec(M252);
await passes("252 بعد التراجع ⇒ 252b", T252);

await db.exec("create or replace function public.ai_apply_runtime(p_agent uuid) returns boolean language plpgsql security definer set search_path = public as $$ begin return false; end $$;");
const tampered = await schema();
for (const [name, sql] of [["252", M252], ["252r", R252]]) {
  const m = await message(sql);
  if (!m.includes("ليست نسخة 237 ولا 252")) die(`${name} على نسخة معدَّلة: ${m}`);
  same(`${name} يرفض نسخة معدَّلة بلا أثر`, tampered, await schema());
}
console.log("\nكل الخطوات نجحت.");
await db.close();

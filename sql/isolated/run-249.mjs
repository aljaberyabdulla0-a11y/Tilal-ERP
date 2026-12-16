// ============================================================
// تشغيل 249 في بيئة معزولة (PGlite في الذاكرة، بلا شبكة).   npm run test:sql249
//
//   1) بنية الإنتاج + 237 (بنهايات CRLF كما هي على الإنتاج)
//   2) 249b قبل الإصلاح ⇒ تُثبت الثغرة: المدير ومدير المتابعة المعطّلان يُقبلان في الدوالّ الأربع
//   3) 249 ⇒ 249b ⇒ ROLLBACK_OK، و237b كاملة ما زالت تنجح
//   4) لم يتغيّر في المخطّط إلا أجسام الدوالّ الأربع
//   5) إعادة 249، ثم 249r (= بصمة 237 حرفاً) مرّتين، ثم 249 من جديد
//   6) الفحص المسبق يرفض نسخة معدَّلة يدوياً، بلا أثر
//   7) 237r فوق 249 ⇒ بصمة ما قبل 237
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

async function exec(label, sql) {
  try { const r = await db.exec(sql); ok(label); return r; } catch (e) { die(`${label}: ${e.message}`); }
}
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
  union all select 'rp:'||role_code||'.'||module||':'||array_to_string(actions,',')||':'||scope from public.role_permissions
  union all select 'set:'||key||'='||value::text from public.social_agent_settings
) s order by x`)).rows.map((r) => r.x);
const diff = (a, b) => { const A = new Set(a), B = new Set(b); return [...a.filter((x) => !B.has(x)), ...b.filter((x) => !A.has(x))]; };
const same = (label, a, b) => { const d = diff(a, b); if (d.length) die(`${label}:\n  ${d.slice(0, 10).join("\n  ")}`); ok(`${label}: ${b.length} عنصراً متطابقة`); };
// آخر نتيجة في الملفّ = ما يراه المالك في SQL Editor
const verdict = (label, results) => {
  const row = results.at(-1).rows[0];
  const bad = Object.entries(row).filter(([k, v]) => v !== true && k !== "الوكيل متوقّف");
  if (bad.length || Object.keys(row).length !== 3) die(`${label}: ${JSON.stringify(row)}`);
  ok(`${label}: ${JSON.stringify(row)}`);
};

const M237 = read("237_ai_foundation.sql"), T237 = read("237b_ai_foundation_tests.sql"), R237 = read("237r_ai_foundation_rollback.sql");
const M249 = read("249_ai_thread_active_account.sql"), T249 = read("249b_ai_thread_active_account_tests.sql"), R249 = read("249r_ai_thread_active_account_rollback.sql");

for (const f of ["isolated/clone_base.sql", "235s_social_agent_core.sql", "235t_social_agent_pages.sql", "isolated/clone_seed.sql"]) await db.exec(read(f));
const s0 = await schema();
await exec("بنية الإنتاج + 237 (CRLF)", `begin;\n${M237.replace(/\n/g, "\r\n")}\ncommit;`);
const s237 = await schema();

// 2) الثغرة موجودة فعلاً قبل الإصلاح، وفي هذين الدورين وحدهما
const hole = await message(T249);
const accepted = [...hole.matchAll(/T1 ([^/\n]+)\/(\w+)\/(\d): قُبل$/gm)].map((m) => m.slice(1).join("/")).sort();
const expected = ["مدير معطّل", "مدير متابعة معطّل"].flatMap((w) => ["takeover", "release", "assign", "close"].flatMap((f) => [`${w}/${f}/1`, `${w}/${f}/2`])).sort();
if (JSON.stringify(accepted) !== JSON.stringify(expected)) die(`قبل 249: المقبولون غير المتوقّع: ${accepted.join(" ، ")}\n${hole}`);
if (/T1 [^\n]*(رُفض:|بلا أثر)|T3 /.test(hole)) die(`قبل 249: حساب فعّال رُفض: ${hole}`);
ok(`قبل 249 الثغرة مُثبتة: ${accepted.length} نداءً مقبولاً لحسابين معطّلين (مدير، مدير متابعة)`);

verdict("249 (الملفّ حرفاً بمعاملته)", await db.exec(M249));
await passes("249b", T249);
await passes("237b بعد 249", T237);
const s249 = await schema();
const changed = [...new Set(diff(s237, s249).map((x) => /^fn:(\w+)\(/.exec(x)?.[1] ?? x))].sort();
if (changed.join() !== "ai_thread_assign,ai_thread_close,ai_thread_release,ai_thread_takeover") die(`249 غيّرت غير المقصود: ${changed.join(", ")}`);
ok(`249 غيّرت أجسام أربع دوالّ فقط؛ المالك والصلاحيات والسياسات والبيانات كما هي`);

verdict("إعادة 249 (بنهايات CRLF)", await db.exec(M249.replace(/\n/g, "\r\n")));
same("بعد الإعادة = أوّل تطبيق", s249, await schema());
verdict("249r", await db.exec(R249));
same("بعد 249r = 237", s237, await schema());
verdict("249r ثانيةً", await db.exec(R249));
await db.exec(M249);
await passes("249 بعد التراجع ⇒ 249b", T249);

await db.exec(`create or replace function public.ai_thread_close(p_thread uuid, p_note text default null)
  returns jsonb language plpgsql security definer set search_path = public as $$ begin return null; end $$;`);
const tampered = await schema();
for (const [name, sql] of [["249", M249], ["249r", R249]]) {
  const m = await message(sql);
  if (!m.includes("ليست نسخة 237 ولا 249")) die(`${name} على نسخة معدَّلة: ${m}`);
  same(`${name} يرفض نسخة معدَّلة بلا أثر`, tampered, await schema());
}

await exec("237r فوق 249", `begin;\n${R237}\ncommit;`);
same("بعد 237r = ما قبل 237", s0, await schema());
const m = await message(M249);
if (!m.includes("مفقودة")) die(`249 بلا 237: ${m}`);
ok("249 بلا 237 ⇒ توقّف واضح");
console.log("\nكل الخطوات نجحت.");
await db.close();

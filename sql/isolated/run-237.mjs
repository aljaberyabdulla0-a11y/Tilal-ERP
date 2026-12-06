// ============================================================
// تشغيل 237 في بيئة معزولة (PGlite = Postgres 17 داخل Node، في الذاكرة، بلا شبكة).
//
//   npm run test:sql237
//
// الخطوات — كل خطوة تفشل تُوقف التشغيل بخروج ≠ 0:
//   1) البنية: clone_base.sql (نسخة بنية الإنتاج) ← 235s ← 235t (ملفّا الإنتاج حرفياً) ← clone_seed.sql
//   2) 235u على النسخة ⇒ SNAPSHOT_OK  (النسخة تطابق بصمات الإنتاج لجداول الـAgent)
//   3) بصمة شاملة للمخطّط public قبل 237
//   4) 237 ⇒ 235u يصير SNAPSHOT_DRIFT (متوقّع) ⇒ 237b ⇒ ROLLBACK_OK
//   5) 237 مرة ثانية (إعادة التطبيق آمنة) ⇒ 237b ⇒ ROLLBACK_OK
//   6) 237r ⇒ 235u ⇒ SNAPSHOT_OK ⇒ البصمة الشاملة = بصمة ما قبل 237 حرفاً (التراجع كامل)
//   7) 237r مرة ثانية (التراجع آمن التكرار) ⇒ البصمة نفسها
//   8) 237 بعد التراجع ⇒ 237b ⇒ ROLLBACK_OK (التقدّم بعد التراجع يعمل)
// ============================================================
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const sqlDir = path.resolve(here, "..");
const read = (p) => readFileSync(path.resolve(sqlDir, p), "utf8");

const db = new PGlite();
let step = 0;
const log = (s) => console.log(`${String(++step).padStart(2, "0")}  ${s}`);
const die = (s) => { console.error(`\n✗ ${s}`); process.exit(1); };

async function exec(label, sql) {
  try {
    await db.exec(sql);
    log(`✓ ${label}`);
  } catch (e) {
    die(`${label}: ${e.message}`);
  }
}

/** كتلة تنتهي باستثناء دائماً: نعيد رسالته ونتحقّق من بادئتها */
async function raises(label, sql, prefix) {
  try {
    await db.exec(sql);
  } catch (e) {
    const msg = String(e.message);
    if (!msg.startsWith(prefix)) die(`${label}: expected "${prefix}…", got: ${msg}`);
    log(`✓ ${label}: ${msg.length > 220 ? msg.slice(0, 220) + "…" : msg}`);
    return msg;
  }
  die(`${label}: finished without raising`);
}

// بصمة شاملة: كل ما في public من بنية وصلاحيات ومنشورات + صفوف الصلاحيات والإعدادات
const FINGERPRINT = `
select x from (
  select 'col:'||c.relname||'.'||a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull||':'||coalesce(pg_get_expr(d.adbin,d.adrelid),'') x
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
    left join pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum
   where n.nspname='public' and c.relkind in ('r','v','p')
  union all select 'rel:'||c.relname||':'||c.relkind::text||':rls='||c.relrowsecurity::text
    from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','v','p','S')
  union all select 'con:'||conrelid::regclass::text||'.'||conname||':'||pg_get_constraintdef(oid) from pg_constraint where connamespace='public'::regnamespace
  union all select 'idx:'||indexdef from pg_indexes where schemaname='public'
  union all select 'pol:'||tablename||'.'||policyname||':'||cmd||':'||array_to_string(roles,',')||':'||coalesce(qual,'')||':'||coalesce(with_check,'') from pg_policies where schemaname='public'
  union all select 'trg:'||t.tgrelid::regclass::text||'.'||t.tgname||':'||pg_get_triggerdef(t.oid)
    from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal and c.relnamespace='public'::regnamespace
  union all select 'fn:'||p.oid::regprocedure::text||':'||md5(pg_get_functiondef(p.oid))||':'||coalesce(p.proacl::text,'')
    from pg_proc p where p.pronamespace='public'::regnamespace
  union all select 'pub:'||pubname||'.'||schemaname||'.'||tablename from pg_publication_tables
  union all select 'grant:'||table_name||':'||grantee||':'||privilege_type from information_schema.role_table_grants where table_schema='public'
  union all select 'rp:'||role_code||'.'||module||':'||array_to_string(actions,',')||':'||scope from public.role_permissions
  union all select 'am:'||code||':'||enforced from public.app_modules
  union all select 'set:'||key||'='||value::text from public.social_agent_settings
  union all select 'rows:'||relname||'='||n_live_tup from pg_stat_user_tables where schemaname='public' and relname like 'social_agent_%'
) s order by x`;

async function fingerprint() {
  const res = await db.query(FINGERPRINT);
  return res.rows.map((r) => r.x).filter((x) => !x.startsWith("rows:"));
}

function compare(label, before, after, refName = "pre-237") {
  const a = new Set(before), b = new Set(after);
  const removed = before.filter((x) => !b.has(x));
  const added = after.filter((x) => !a.has(x));
  if (removed.length || added.length) {
    die(`${label}: schema differs from ${refName}\n  missing: ${removed.slice(0, 15).join("\n           ")}\n  extra:   ${added.slice(0, 15).join("\n           ")}`);
  }
  log(`✓ ${label}: ${after.length} schema items identical to ${refName}`);
}

const M237 = read("237_ai_foundation.sql");
const T237 = read("237b_ai_foundation_tests.sql");
const R237 = read("237r_ai_foundation_rollback.sql");
const SNAP = read("235u_social_agent_snapshot_check.sql");
const tx = (sql) => `begin;\n${sql}\ncommit;`;

const version = (await db.query("select version() v")).rows[0].v;
console.log(`PGlite — ${version.split(" on ")[0]}\n`);

await exec("clone_base.sql (production structure, no data)", read("isolated/clone_base.sql"));
await exec("235s_social_agent_core.sql (verbatim production migration)", read("235s_social_agent_core.sql"));
await exec("235t_social_agent_pages.sql (verbatim production migration)", read("235t_social_agent_pages.sql"));
await exec("clone_seed.sql (fake runtime rows)", read("isolated/clone_seed.sql"));
await raises("235u on clone (clone == production fingerprints)", SNAP, "SNAPSHOT_OK");
const before = await fingerprint();
log(`✓ fingerprint before 237: ${before.length} items`);

await exec("237 apply (one transaction)", tx(M237));
await raises("235u after 237 (drift expected)", SNAP, "SNAPSHOT_DRIFT");
const seeded = await db.query(`select (select count(*) from public.ai_activity_log) logs,
  (select count(*) from public.social_agent_threads where agent_id is not null) threads_backfilled,
  (select status from public.ai_agents where code='social-main') agent_status`);
log(`✓ backfill: ${JSON.stringify(seeded.rows[0])}`);
await raises("237b tests", T237, "ROLLBACK_OK");

await exec("237 re-apply (idempotent)", tx(M237));
await raises("237b tests after re-apply", T237, "ROLLBACK_OK");
const after237 = await fingerprint();

await exec("237r rollback", tx(R237));
await raises("235u after rollback", SNAP, "SNAPSHOT_OK");
compare("full schema after rollback", before, await fingerprint());
await exec("237r rollback again (idempotent)", tx(R237));
compare("full schema after second rollback", before, await fingerprint());

await exec("237 apply after rollback", tx(M237));
await raises("237b tests after rollback + re-apply", T237, "ROLLBACK_OK");
compare("schema after rollback + re-apply", after237, await fingerprint(), "first apply");

const added = after237.filter((x) => !new Set(before).has(x));
console.log(`\n237 adds ${added.length} schema items (see docs/AI_FOUNDATION_237.md). All steps passed.`);
await db.close();

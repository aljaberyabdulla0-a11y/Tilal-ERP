// ============================================================
// Runs 246 (Meta candidate integration) in an isolated environment: PGlite = Postgres 17 inside Node, in memory,
// with no network.
//
//   npm run test:sql246
//
// Steps. Any failing step stops the run with a non-zero exit:
//   1) Structure: clone_base ← 235s ← 235t ← clone_seed ← clone_marketing (the integration objects as on
//      production, with Vault and pg_net as stubs)
//   2) Fingerprint of the public schema before 246
//   3) 246 ⇒ additions only (no pre-existing item missing or changed) ⇒ 246b ⇒ ROLLBACK_OK
//   4) 246 again (re-applying is safe) ⇒ 246b ⇒ ROLLBACK_OK
//   5) Mutations: removing the guard (constraint / trigger / candidate-only check) ⇒ 246b must report FAILED
//   6) 246r ⇒ the fingerprint equals pre-246 exactly ⇒ 246r again ⇒ the same
//   7) 246 after the rollback ⇒ 246b ⇒ ROLLBACK_OK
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

/** A block that always ends in an exception: return its message and check the prefix */
async function raises(label, sql, prefix, mustContain) {
  try {
    await db.exec(sql);
  } catch (e) {
    const msg = String(e.message);
    if (!msg.startsWith(prefix)) die(`${label}: expected "${prefix}…", got: ${msg}`);
    if (mustContain && !msg.includes(mustContain)) die(`${label}: expected the message to contain "${mustContain}", got: ${msg}`);
    log(`✓ ${label}: ${msg.length > 240 ? msg.slice(0, 240) + "…" : msg}`);
    return msg;
  }
  die(`${label}: finished without raising`);
}

// The same full fingerprint as run-237: structure, permissions and functions of the public schema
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
  union all select 'grant:'||table_name||':'||grantee||':'||privilege_type from information_schema.role_table_grants where table_schema='public'
) s order by x`;

const fingerprint = async () => (await db.query(FINGERPRINT)).rows.map((r) => r.x);

function compare(label, before, after, refName) {
  const a = new Set(before), b = new Set(after);
  const removed = before.filter((x) => !b.has(x));
  const added = after.filter((x) => !a.has(x));
  if (removed.length || added.length) {
    die(`${label}: schema differs from ${refName}\n  missing: ${removed.slice(0, 15).join("\n           ")}\n  extra:   ${added.slice(0, 15).join("\n           ")}`);
  }
  log(`✓ ${label}: ${after.length} schema items identical to ${refName}`);
}

const M = read("246_meta_candidate_integration.sql");
const T = read("246b_meta_candidate_integration_tests.sql");
const R = read("246r_meta_candidate_integration_rollback.sql");
const tx = (sql) => `begin;\n${sql}\ncommit;`;

const version = (await db.query("select version() v")).rows[0].v;
console.log(`PGlite — ${version.split(" on ")[0]}\n`);

await exec("clone_base.sql (production structure, no data)", read("isolated/clone_base.sql"));
await exec("235s_social_agent_core.sql (verbatim production migration)", read("235s_social_agent_core.sql"));
await exec("235t_social_agent_pages.sql (verbatim production migration)", read("235t_social_agent_pages.sql"));
await exec("clone_seed.sql (fake runtime rows)", read("isolated/clone_seed.sql"));
await exec("clone_marketing.sql (integration objects as on production + Vault/pg_net stubs)", read("isolated/clone_marketing.sql"));
const before = await fingerprint();
log(`✓ fingerprint before 246: ${before.length} items`);

await exec("246 apply (one transaction)", tx(M));
const after = await fingerprint();
const missing = before.filter((x) => !new Set(after).has(x));
if (missing.length) die(`246 is not additive — pre-existing items changed or removed:\n  ${missing.join("\n  ")}`);
const added = after.filter((x) => !new Set(before).has(x));
log(`✓ 246 is additive only: 0 pre-existing items changed, ${added.length} added`);
await raises("246b tests", T, "ROLLBACK_OK");

await exec("246 re-apply (idempotent)", tx(M));
compare("schema after re-apply", after, await fingerprint(), "first apply");
await raises("246b tests after re-apply", T, "ROLLBACK_OK");

// Mutations: every guard must have a test that catches its removal (each one inside a transaction that is rolled back)
const mutate = async (label, sql, mustContain) => {
  await db.exec("begin;");
  await db.exec(sql);
  await raises(`mutation — ${label}`, T, "FAILED", mustContain);
  await db.exec("rollback;");
};
await mutate("without the CHECK candidate ⇒ inactive",
  "alter table public.mkt_integrations drop constraint mkt_integrations_candidate_inactive;", "T4.1b");
await mutate("without the is_candidate immutability trigger",
  "drop trigger trg_mkt_integrations_candidate_guard on public.mkt_integrations;", "T4.2");
await mutate("check function allowed on the current integration",
  M.slice(M.indexOf("create or replace function public.mkt_check_integration_token"), M.indexOf("-- ------------------------------------------------------------ 6)"))
    .replace("if not i.is_candidate or i.is_active then", "if false then"), "T6.2");
await mutate("creation without the manager check",
  M.slice(M.indexOf("create or replace function public.mkt_create_candidate_integration"), M.indexOf("-- ------------------------------------------------------------ 5)"))
    .replace("if not public.is_marketing_manager() then raise", "if false then raise"), "T2.1");
await mutate("the stale-token guard removed from the status",
  M.slice(M.indexOf("create or replace function public.mkt_integration_token_status"), M.indexOf("-- ------------------------------------------------------------ 7)"))
    .replace("elsif s.checked_set_at is null or s.checked_set_at is distinct from s.set_at or res is null then",
             "elsif s.checked_set_at is null or res is null then"), "T8.2");
await mutate("no pg_net cleanup (the request/reply with the token stays)",
  "create or replace function public.mkt_token_check_cleanup(p_req bigint) returns void language sql as 'select null';", "T12.1");
compare("schema after the mutations (rolled back)", after, await fingerprint(), "first apply");

// The rollback refuses while a candidate exists (it would lose its guard and could be activated)
await db.exec("begin;");
await db.exec("insert into public.mkt_integrations (provider, name, page_ref, is_candidate, is_active) values ('meta', 'مرشّح للتراجع', '424242424242', true, false);");
await raises("246r refuses while a candidate exists", R, "246r: a candidate integration exists");
await db.exec("rollback;");

await exec("246r rollback", tx(R));
compare("full schema after rollback", before, await fingerprint(), "pre-246");
await exec("246r rollback again (idempotent)", tx(R));
compare("full schema after second rollback", before, await fingerprint(), "pre-246");

await exec("246 apply after rollback", tx(M));
await raises("246b tests after rollback + re-apply", T, "ROLLBACK_OK");
compare("schema after rollback + re-apply", after, await fingerprint(), "first apply");

console.log(`\n246 adds ${added.length} schema items:\n  ${added.join("\n  ")}\nAll steps passed.`);
await db.close();

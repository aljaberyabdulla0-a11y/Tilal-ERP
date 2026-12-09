// ============================================================
// Runs 247 (project knowledge bank) in an isolated environment: PGlite = Postgres 17 inside Node, in memory,
// with no network.
//
//   npm run test:sql247
//
// Steps. Any failing step stops the run with a non-zero exit:
//   1) Structure: clone_base ← 235s ← 235t ← clone_seed ← clone_marketing ← clone_projects ← seed_247
//   2) Fingerprint of the public schema before 247
//   3) 247 ⇒ additions only (no pre-existing item missing or changed) ⇒ 247b ⇒ ROLLBACK_OK
//   4) 247 again (re-applying is safe, the copy from social_agent_kb is not doubled) ⇒ 247b ⇒ ROLLBACK_OK
//   5) Mutations: removing each guard ⇒ 247b must report FAILED with the matching case
//   6) 247r refuses while hand-written entries exist; 247r ⇒ fingerprint equals pre-247 ⇒ 247r again ⇒ the same
//   7) 247 after the rollback ⇒ 247b ⇒ ROLLBACK_OK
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

const M = read("247_project_knowledge.sql");
const T = read("247b_project_knowledge_tests.sql");
const R = read("247r_project_knowledge_rollback.sql");
const tx = (sql) => `begin;\n${sql}\ncommit;`;

const version = (await db.query("select version() v")).rows[0].v;
console.log(`PGlite — ${version.split(" on ")[0]}\n`);

await exec("clone_base.sql (production structure, no data)", read("isolated/clone_base.sql"));
await exec("235s_social_agent_core.sql (verbatim production migration)", read("235s_social_agent_core.sql"));
await exec("235t_social_agent_pages.sql (verbatim production migration)", read("235t_social_agent_pages.sql"));
await exec("clone_seed.sql (fake runtime rows)", read("isolated/clone_seed.sql"));
await exec("clone_marketing.sql (marketing permission functions as on production)", read("isolated/clone_marketing.sql"));
await exec("clone_projects.sql (units, payment plans, project RLS as on production)", read("isolated/clone_projects.sql"));
await exec("seed_247.sql (fake social_agent_kb rows to copy)", read("isolated/seed_247.sql"));
const before = await fingerprint();
log(`✓ fingerprint before 247: ${before.length} items`);

await exec("247 apply (one transaction)", tx(M));
const after = await fingerprint();
const missing = before.filter((x) => !new Set(after).has(x));
if (missing.length) die(`247 is not additive — pre-existing items changed or removed:\n  ${missing.join("\n  ")}`);
const added = after.filter((x) => !new Set(before).has(x));
log(`✓ 247 is additive only: 0 pre-existing items changed, ${added.length} added`);
await raises("247b tests", T, "ROLLBACK_OK");

const copied = async () => Number((await db.query("select count(*) n from public.project_knowledge")).rows[0].n);
const n1 = await copied();
await exec("247 re-apply (idempotent)", tx(M));
compare("schema after re-apply", after, await fingerprint(), "first apply");
if ((await copied()) !== n1) die(`re-apply doubled the copy: ${n1} → ${await copied()}`);
log(`✓ re-apply did not double the copy (${n1} entries)`);
await raises("247b tests after re-apply", T, "ROLLBACK_OK");

const fn = (start, end) => M.slice(M.indexOf(start), M.indexOf(end));
const mutate = async (label, sql, mustContain) => {
  await db.exec("begin;");
  await db.exec(sql);
  await raises(`mutation — ${label}`, T, "FAILED", mustContain);
  await db.exec("rollback;");
};
await mutate("read policy lets brokers see internal entries",
  `drop policy "p247 read" on public.project_knowledge;
   create policy "p247 read" on public.project_knowledge for select to authenticated using (
     (select public.my_account_active()) and ((is_active and (project_id is null or project_id in (select p.id from public.projects p)))
       or (select public.is_admin()) or (select public.is_marketing_manager())
       or project_id in (select s.id from public.my_supervised_projects() s)));`, "T2.3");
await mutate("read policy ignores the account status",
  `drop policy "p247 read" on public.project_knowledge;
   create policy "p247 read" on public.project_knowledge for select to authenticated using (
     (is_active and (for_agent or not (select public.is_broker())) and (project_id is null or project_id in (select p.id from public.projects p)))
       or (select public.is_admin()) or (select public.is_marketing_manager())
       or project_id in (select s.id from public.my_supervised_projects() s));`, "T2.6");
await mutate("anyone may write",
  "create or replace function public.project_knowledge_can_edit(p_project uuid) returns boolean language sql stable as 'select true';", "T3.1");
await mutate("the stamp lets created_by change",
  fn("create or replace function public.project_knowledge_stamp", "revoke all on function public.project_knowledge_stamp")
    .replace("new.created_by := old.created_by;", ""), "T4.2");
await mutate("the agent reads internal entries",
  fn("create or replace function public.agent_project_knowledge", "comment on function public.agent_project_knowledge")
    .replace("where k.is_active and k.for_agent", "where k.is_active"), "T8.3");
await mutate("the agent gets unit prices with the option off",
  fn("create or replace function public.agent_project_knowledge", "comment on function public.agent_project_knowledge")
    .replaceAll("public.project_kb_units_text(prj.id, prj.kb_agent_unit_prices)", "public.project_kb_units_text(prj.id, true)"), "T8.9");
await mutate("anyone may read the agent's knowledge",
  fn("create or replace function public.agent_project_knowledge", "comment on function public.agent_project_knowledge")
    .replace("and not coalesce(public.can_manage_lead_intake(), false) then", "and false then"), "T8.1");
compare("schema after the mutations (rolled back)", after, await fingerprint(), "first apply");

// The rollback refuses while hand-written entries exist (dropping the table would lose them)
await db.exec("begin;");
await db.exec("insert into public.project_knowledge (project_id, section, title, content) values (null, 'أخرى', 'مكتوب باليد', 'نصّ');");
await raises("247r refuses while hand-written entries exist", R, "247r:");
await db.exec("rollback;");

await exec("247r rollback", tx(R));
compare("full schema after rollback", before, await fingerprint(), "pre-247");
await exec("247r rollback again (idempotent)", tx(R));
compare("full schema after second rollback", before, await fingerprint(), "pre-247");

await exec("247 apply after rollback", tx(M));
await raises("247b tests after rollback + re-apply", T, "ROLLBACK_OK");
compare("schema after rollback + re-apply", after, await fingerprint(), "first apply");

console.log(`\n247 adds ${added.length} schema items:\n  ${added.join("\n  ")}\nAll steps passed.`);
await db.close();

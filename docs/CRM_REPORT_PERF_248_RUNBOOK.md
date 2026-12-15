# 248 — Production deployment runbook (crm_report_query performance, P1)

> Status: **prepared, NOT executed**. Nothing in this document has been run against production except the read-only
> checks marked "verified 2026-12-09". Every production command below is a proposal, to be run by the owner (or with the
> owner's explicit approval) at deployment time.
> Technical background and evidence: [CRM_REPORT_PERF_248.md](CRM_REPORT_PERF_248.md)

## 0. What gets deployed

| Role | File | SHA-256 (verify before pasting) |
|---|---|---|
| Executed on production (the only change) | `sql/248_crm_report_perf.sql` | `82876E480573A2808D3543FAFE7B8049C5B0590BAFBDE633C62646BC0B0C5E26` |
| On standby (rollback) | `sql/248r_crm_report_perf_rollback.sql` | `C4E845F7DF30D4D1A10180D3CD764F15B6CEE374D78DEA0DFB224A2FFABE643B` |
| Read-only verification (before and after) | `sql/248p_crm_report_perf_prod_readonly.sql` | `6307E713CD5D9D50E0D5AA5EF0252D6C1000880BC0F1669B3F38D8050958382F` |
| Read-only benchmark (before and after) | `sql/248q_crm_report_perf_prod_bench.sql` | `0F1F44B503F857C63F5995445553D1EF87E43572E33720CF203D83725326C53A` |

```powershell
Get-FileHash sql/248_crm_report_perf.sql, sql/248r_crm_report_perf_rollback.sql -Algorithm SHA256
```

**Not to be run on production:** `sql/248b_crm_report_perf_tests.sql`. It drops the index and swaps the function inside one
long transaction, which holds an ACCESS EXCLUSIVE lock on `crm_sla_breaches` for minutes and blocks every dashboard read
of the current state. It is the isolated-environment test only (`npm run test:sql248`).

Changes on production: one new index `crm_sla_breaches_client_idx (client_id, detected_at)` and a new body for
`crm_rq_from`. No data, RLS, grant, signature or frontend change. No deploy and no PostgREST schema reload are needed.

## 1. Pre-deployment audit (read-only, verified 2026-12-09 16:50 Baghdad)

| # | Check | Result |
|---|---|---|
| 1 | 248 not applied | `crm_rq_from` md5 = `de04b5fe…` (the original); `crm_sla_breaches_client_idx` does not exist. **PASS** |
| 2 | 247 status | Repo: `sql/247_*` committed (00ac7e9, b255f49 "applied"). Production: `project_knowledge` + 4 policies `p247 *` + `agent_project_knowledge(uuid[])` **exist**. So 247 **is applied**, even though `supabase_migrations` records 246 as the last entry (247 was applied outside migration history, as 246 was via the SQL Editor). 247 touches none of 248's objects. |
| 3 | No equivalent index | 5 indexes on `crm_sla_breaches`, none led by `client_id`; the name is free. **PASS** |
| 4 | Functions match what the rollback and tests assume | 41 functions on 248's path (crm_rq_from, crm_report_query, crm_state_as_of, crm_week_start, the RLS helpers, …) have the exact md5 of the isolated copy. `crm_rq_from` ACL `{postgres=X,service_role=X,authenticated=X}`, owner postgres, invoker, IMMUTABLE, no SET. **PASS** |
| 5 | Line-by-line review | See §9 (findings). No blocking defect in 248/248r. |
| 6 | Git | Branch `feat/project-knowledge-247`, HEAD `b255f49` (one commit ahead of `origin/main`, the 247 bookkeeping commit, unrelated to 248). Nothing of 248 committed or pushed. |
| 7 | Unrelated local changes | None. The only working-tree changes are 248's files and one line in `package.json` (`test:sql248`). |
| 8 | `sql/isolated/out/` | Untracked and **not git-ignored**. It must not be part of the release commit (stage files by name; see §8). |

## 2. Risk assessment

| Topic | Assessment |
|---|---|
| Table size | `crm_sla_breaches`: 4,353 rows, heap 1,032 kB, 2,096 kB with indexes (verified). About 170 new breaches/day and ~130 resolved/day (7-day average). |
| Index build lock | Plain `CREATE INDEX` takes a SHARE lock: **reads continue**; INSERT/UPDATE/DELETE on `crm_sla_breaches` wait until it finishes. Expected build time is **< 1 s (an estimate, not measured on production)** for ~1 MB. |
| Who writes to the table | Cron: `crm-sla-scan` (minute 5, 05–19 UTC), `esc-tick` (every 15 min: scan + escalation). User-triggered: `merge_clients` (merging cards) and `esc_record_action` → `esc_escalate`. A user doing one of these during the build waits for under a second. **No CRM data is changed.** |
| Lock queueing | If a long transaction holds a write lock on the table, `CREATE INDEX` would wait, and writers would queue behind it. Mitigation: `lock_timeout = 5s` in the apply (§4 step 3). On timeout the whole transaction aborts and nothing changes. |
| `crm_rq_from` replacement | `CREATE OR REPLACE` takes no table lock. Calls already running finish on the old text; new calls use the new one (it is called through EXECUTE, so no stale cached plan). |
| Plan cache | Building the index invalidates cached plans on `crm_sla_breaches`, so `crm_state_as_of` is replanned and can use the index straight away. |
| Write cost of the index | One more index entry per INSERT (~170/day). Updates to `resolved_at` and escalation columns do not touch its columns. Negligible. |
| Total duration | Estimate < 2 s for the whole migration, not measured on production. In the isolated environment the full apply took milliseconds. |
| Re-running | Safe: the pre-check accepts the original or the 248 md5; `create index if not exists`; same function text. Verified in isolation (identical schema after re-apply). |
| One transaction | Required and supported: everything is transactional (no CONCURRENTLY). The post-check reads a transaction-local setting written by the pre-check. |
| `CREATE INDEX CONCURRENTLY` | **Not compatible** with the migration as one transaction (it cannot run inside a transaction block). Not needed at this size. If ever wanted: run it alone first (§4 step 2b), then 248 sees the index and only adds the comment. |
| Maintenance window | **Not required.** Choose a low-traffic moment away from the cron minutes (:00, :05, :15, :30, :45 and the 23:00 Baghdad daily snapshot). Proposal: **22:38 Baghdad (19:38 UTC)**. |
| Effect on sales users | Only the < 1 s write wait above, plus faster dashboards afterwards. If the timeouts were caused by something other than these three paths, they will not disappear (see §6 A7). |
| Load of the verification itself | 248p/248q run the **old** form for comparison, so on Micro they cost real CPU: admin ≈ 75 s (248p) and ≈ 45 s (248q). On 2026-12-09 they ran 12:35–12:42 UTC with no timeouts during that window (the 4 timeouts at 13:10 UTC were 29 min later and on unrelated queries). Run them at the same quiet moment, one identity at a time. |

## 3. Baseline to compare against (production, 2026-12-09)

| Measure | Admin | Supervisor | Employee |
|---|---|---|---|
| crm_state_as_of(null) | 2,082 ms · 276,394 hit | 905 ms · 47,612 hit | 420 ms · 21,883 hit |
| Snapshot path (old → new inline) | 199 → 10.8 ms · 5,895 → 900 hit | 1,318 → 83 ms · 5,949 → 954 hit | 3,625 → 18.7 ms · 5,948 → 953 hit |
| Week 7 days (old → new inline) | 9,301 → 493 ms | 1,644 → 93 ms | 617 → 38 ms |
| Week 30 days (old → new inline) | > 70 s → 1,193 ms | 27,107 → 216 ms | 10,969 → 88 ms |
| Full call: KPI current | 1,991 ms · 275,323 hit | 944 ms | 426 ms |
| Full call: KPI previous | 568 ms | 1,710 ms | **8,231 ms** |
| Full call: week 7 days | **10,055 ms** | 1,688 ms | 716 ms |

- `crm_report_query` statement timeouts (57014) in the logs: 2 (06→07 Dec), 4 (07→08 Dec, one 18-second burst), 0 (08→09 Dec).
- `pg_stat_statements` (since 2026-12-01 09:00 UTC): crm_report_query calls = 183, mean 1,247 ms, max 7,535 ms. Cancelled statements are not recorded there.
- Security fingerprint (§5 query Q2): policies `9017b247…` (737), tables RLS+ACL `e9830313…`, functions except crm_rq_from `d555bf68…` (952), indexes except the new one `69c8ca95…` (742). **Re-take it in step 1**: any later deploy changes it legitimately.

## 4. Execution runbook

All SQL runs in the Supabase SQL Editor (as postgres), as the owner has done since 246. Each step: command → expected →
PASS/FAIL → action on failure.

### Step 1 — Pre-deployment checks (T−10 min, read-only)

Command: §5 **Q1** (pre-flight gate) and **Q2** (security fingerprint). Save Q2's output (it is compared in step 5).

Expected: `g1 = de04b5fe135cce3f0347496d3bab8cdb`, `g2 = {postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|postgres`,
`g3 = crm_report_query=ce6a8262… crm_state_as_of=fde765b8… crm_week_start=fa3380cc…`, `g4 = true`, `g5 = 0`, `g6 = 5`,
`g7` around 4–6k, `g8 = 0`, `g9 = 0`.

PASS: all equal. FAIL: any of g1–g6 differs → **stop**, do not apply: the database is not what 248 was tested against.
g8/g9 > 0 → wait 5 minutes and re-check; if it persists, find the session (`pg_stat_activity`) before going on.

Also `Get-FileHash` (§0): the hashes must match.

### Step 2 — Backup of the current definitions (read-only)

Command: §5 **Q3**. Save the output with the deployment notes.

Expected: the `crm_rq_from` definition identical to section 1 of `248r` (its md5 was already checked in Q1), and 5
index definitions on `crm_sla_breaches`. No data backup is needed: 248 changes no data. Note the time of the latest
automatic backup shown in the dashboard (Database → Backups) for the record.

PASS: output saved. FAIL: not applicable (read-only).

### Step 2b — (Optional) build the index without a write lock

Only if the owner wants zero write blocking. Run **alone** (not in a transaction, the editor must not wrap it):

```sql
create index concurrently if not exists crm_sla_breaches_client_idx on public.crm_sla_breaches (client_id, detected_at);
```

Expected: success; `select indisvalid from pg_index where indexrelid = 'public.crm_sla_breaches_client_idx'::regclass` → `true`.
FAIL (an error or `indisvalid = false`): `drop index concurrently if exists public.crm_sla_breaches_client_idx;` and
skip this step (use the plain path in step 3). Note: an index built here has no comment until step 3 adds it. If step 3
is then not run, 248r will **not** drop this index (by design); it would have to be dropped by hand.

### Step 3 — Apply 248 alone, in one transaction

Paste into the SQL Editor exactly (the whole of `sql/248_crm_report_perf.sql` between the two lines):

```sql
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
-- ↓↓↓ the full contents of sql/248_crm_report_perf.sql ↓↓↓

-- ↑↑↑ end of 248 ↑↑↑
commit;
```

Expected: success, no rows. Duration: about a second (estimate).

PASS: success. FAIL:
- `55P03 lock_timeout` → nothing was applied (the transaction is aborted). Wait 5–10 minutes and retry from step 1.
- `248: crm_rq_from on the database differs …` → someone changed the function after step 1: **stop** and review.
- `248: the attributes/permissions of crm_rq_from changed …` → aborted, nothing applied: **stop**, report the message.
- Any other error → nothing applied (one transaction). Do not retry blindly: save the message and review.

Alternative (only if the owner wants it recorded in `supabase_migrations`): `apply_migration` with name
`248_crm_report_perf` and the file contents prefixed by `set local lock_timeout = '5s';` (no begin/commit: the tool wraps it).

### Step 4 — Verify the index

```sql
select x.indexdef, obj_description(('public.' || x.indexname)::regclass, 'pg_class') as comment, i.indisvalid, i.indisready,
       (select count(*) from pg_indexes where schemaname = 'public' and tablename = 'crm_sla_breaches') as sla_index_count
  from pg_indexes x join pg_index i on i.indexrelid = ('public.' || x.indexname)::regclass
 where x.schemaname = 'public' and x.indexname = 'crm_sla_breaches_client_idx';
```

Expected: `CREATE INDEX crm_sla_breaches_client_idx ON public.crm_sla_breaches USING btree (client_id, detected_at)`,
comment starting with `248:`, `true, true`, count = 6.
PASS: as expected. FAIL: no row, or not valid → roll back (§6 trigger R1).

### Step 5 — Verify `crm_rq_from` and that nothing else changed

Command: §5 **Q1** again, plus **Q2**.

Expected: `g1 = c6a06f633f6787a6b59439fface43311`; `g2` **unchanged**; `g3` unchanged; `g4 = false`; `g5 = 1`; `g6 = 6`.
Q2: **all four md5 values identical to step 1** (policies, tables RLS+ACL, functions except crm_rq_from, indexes except
the new one), counts unchanged (`index_count` + 1 compared with step 1).

PASS: as expected. FAIL: any difference in Q2 → stop and roll back (§6 R2): something besides 248 changed.

### Step 6 — Results equivalence on real data (read-only)

Command: `248p` for each identity (one call each, employee → supervisor → admin):

```sql
set tilal248p.who = 'employee';   -- then 'supervisor', then 'admin'
-- + the full contents of sql/248p_crm_report_perf_prod_readonly.sql
```

Expected: `ROLLBACK_OK | 248p <who> [crm_rq_from: 248 (after apply)] … 15 cases identical` (17 if a gap day appears in the
last 120 days). Each run compares every row of the old and new FROM under that identity's RLS.
PASS: ROLLBACK_OK for all three. FAIL: `FAILED | … old N rows / new M rows` → roll back (§6 R3). `unknown version` →
stop. `statement timeout` → re-run that identity later (it runs the old form, see §2 "Load").

### Step 7 — The three roles: permissions and visible scope

Covered by step 6 (each identity under its own RLS) plus a scope check on the row counts: every count must be > 0 and
ordered admin > supervisor > employee (on 2026-12-09: snap_prev 1,956 / 321 / 135; week_7 4,811 / 848 / 272).
Then a manual smoke test in the browser, as one admin, one supervisor and one employee: open the executive dashboard,
change the period (current, previous, 7-day and 30-day weekly), and confirm the cards and charts load with no error toast.
PASS: counts ordered and > 0, and the dashboard loads for all three. FAIL: an error toast or empty widgets → check the
logs (step 10). If it comes from crm_report_query → roll back (§6 R4).

### Step 8 — Production benchmark (read-only)

Command: `248q` for each identity:

```sql
set tilal248q.who = 'employee';   -- then 'supervisor', then 'admin'
-- + the full contents of sql/248q_crm_report_perf_prod_bench.sql
```

Expected: the label `[248 (after apply), SLA index present]`. The lines marked `[before only]` now measure the after state.

### Step 9 — Compare with the baseline (§3) and the SLA index

Compare 248q with §3 against the targets in §7. To show the SLA index is actually used:

```sql
select idx_scan from pg_stat_user_indexes where indexrelname = 'crm_sla_breaches_client_idx';  -- note the value
-- run 248q for admin (or open the admin dashboard on "current"), then again:
select idx_scan from pg_stat_user_indexes where indexrelname = 'crm_sla_breaches_client_idx';  -- must have grown
```

PASS: the targets in §7 that can be measured now are met, and idx_scan grows. FAIL: a measure is worse than the
baseline → do not roll back automatically; repeat the measurement (it varies with cache and load) and decide by
buffers. Roll back only if results differ (step 6) or errors appear.

### Step 10 — Monitoring (first hour, then day 1 and day 7)

Timeouts and errors around reporting (Logs Explorer or `query_logs`, 24-hour windows):

```sql
select toStartOfHour(timestamp) h, count() n,
       countIf(log_attributes['parsed.query'] ilike '%crm_report_query%') rq
  from logs
 where source = 'postgres_logs' and event_message ilike '%statement timeout%'
 group by h order by h;
```

```sql
select timestamp, event_message, log_attributes['parsed.query'] q
  from logs
 where source = 'postgres_logs' and log_attributes['parsed.error_severity'] = 'ERROR'
   and (event_message ilike '%crm_%' or log_attributes['parsed.query'] ilike '%crm_report_query%')
 order by timestamp desc limit 50;
```

pg_stat_statements, without resetting it (compute the mean of the increase since the value noted at deployment):

```sql
select calls, total_exec_time, mean_exec_time, max_exec_time
  from extensions.pg_stat_statements
 where query ilike '%crm_report_query%' and query not ilike '%explain%' and query not ilike '%pg_stat_statements%';
```

PASS: no new error that mentions crm_rq_from or crm_report_query; crm_report_query timeouts = 0 (see A7).
FAIL: new errors from these functions → roll back (§6 R4).

## 5. Queries referenced above

**Q1 — pre-flight gate (read-only)**

```sql
select
  (select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure) as g1_rq_from_md5,
  (select coalesce(proacl::text, '') || '|' || proowner::regrole::text from pg_proc where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure) as g2_rq_from_acl_owner,
  (select string_agg(proname || '=' || md5(replace(prosrc, E'\r', '')), ' ' order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('crm_report_query', 'crm_state_as_of', 'crm_week_start')) as g3_dependencies,
  to_regclass('public.crm_sla_breaches_client_idx') is null as g4_name_free,
  (select count(*) from pg_index i where i.indrelid = 'public.crm_sla_breaches'::regclass
      and i.indkey[0] = (select attnum from pg_attribute where attrelid = 'public.crm_sla_breaches'::regclass and attname = 'client_id')) as g5_indexes_leading_client_id,
  (select count(*) from pg_indexes where schemaname = 'public' and tablename = 'crm_sla_breaches') as g6_sla_index_count,
  (select count(*) from public.crm_sla_breaches) as g7_sla_rows,
  (select count(*) from pg_stat_activity where backend_type = 'client backend' and state <> 'idle' and pid <> pg_backend_pid()
      and xact_start < now() - interval '30 seconds') as g8_long_transactions,
  (select count(*) from pg_locks where relation = 'public.crm_sla_breaches'::regclass and pid <> pg_backend_pid()) as g9_sla_locks,
  (select idx_scan from pg_stat_user_indexes where indexrelname = 'crm_sla_breaches_client_idx') as g10_new_index_scans;
```

**Q2 — security fingerprint (read-only)**

```sql
select
  (select md5(string_agg(tablename || '.' || policyname || ':' || permissive || ':' || cmd || ':' || array_to_string(roles, ',') || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by tablename, policyname))
     from pg_policies where schemaname = 'public') as policies,
  (select count(*) from pg_policies where schemaname = 'public') as policy_count,
  (select md5(string_agg(c.relname || ':' || c.relrowsecurity || ':' || c.relforcerowsecurity || ':' || coalesce(c.relacl::text, ''), '|' order by c.relname))
     from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'p', 'm')) as tables_rls_acl,
  (select md5(string_agg(p.oid::regprocedure::text || ':' || md5(p.prosrc) || ':' || p.prosecdef || ':' || coalesce(p.proconfig::text, '') || ':' || coalesce(p.proacl::text, ''), '|' order by p.oid::regprocedure::text))
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname <> 'crm_rq_from') as functions_except_rq_from,
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace) as function_count,
  (select md5(string_agg(indexdef, '|' order by indexname)) from pg_indexes where schemaname = 'public' and indexname <> 'crm_sla_breaches_client_idx') as indexes_except_new,
  (select count(*) from pg_indexes where schemaname = 'public') as index_count;
```

**Q3 — backup of the current definitions (read-only)**

```sql
select 'function' as kind, pg_get_functiondef('public.crm_rq_from(text,text,boolean,text)'::regprocedure) as definition,
       (select coalesce(proacl::text, '') || '|' || proowner::regrole::text from pg_proc where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure) as acl_owner
union all
select 'index', indexdef, coalesce(obj_description(('public.' || indexname)::regclass, 'pg_class'), '')
  from pg_indexes where schemaname = 'public' and tablename = 'crm_sla_breaches';
```

## 6. Rollback procedure (do not run unless a trigger fires)

**Triggers**
- R1: the index is missing or invalid after step 3.
- R2: the security fingerprint (Q2) differs beyond the expected items.
- R3: 248p reports any difference.
- R4: new errors from crm_report_query or crm_rq_from in the logs or the dashboard.

A benchmark that is worse but has identical results is not a rollback trigger by itself (re-measure first).

**What 248r does (reviewed line by line)**
1. Refuses unless `crm_rq_from` is the 248 version or the original (an unknown third version is never overwritten).
   Captures the ACL and owner.
2. Restores `crm_rq_from` to the original definition verbatim (md5 `de04b5fe…`, the same text as production on 2026-12-09).
3. Drops `crm_sla_breaches_client_idx` **only if** its comment starts with `248:` and its definition is exactly
   `(client_id, detected_at)` on `crm_sla_breaches`. Any other index, including one with the same name made by hand, is
   left alone with a NOTICE. No other index is mentioned in the file.
4. Verifies the md5, the attributes, and that the ACL and owner are unchanged.

It contains no GRANT/REVOKE, no policy statement and no DML. In isolation: the full schema after rollback is identical to
the state before 248 (1,480 items), it is idempotent, and it refuses a third version.

**Steps**
1. Q1 → `g1` must be `c6a06f63…` (or `de04b5fe…` if already rolled back). Anything else → stop, do not run 248r.
2. Paste into the SQL Editor:

   ```sql
   begin;
   set local lock_timeout = '5s';
   -- ↓↓↓ the full contents of sql/248r_crm_report_perf_rollback.sql ↓↓↓

   -- ↑↑↑ end of 248r ↑↑↑
   commit;
   ```

   The DROP INDEX takes a brief ACCESS EXCLUSIVE lock on `crm_sla_breaches` (it blocks reads for milliseconds).
   `lock_timeout` keeps it from queueing behind a long transaction. On `55P03`, retry after a few minutes.
3. Verify: Q1 → `g1 = de04b5fe…`, `g4 = true`, `g6 = 5`. Q2 → identical to step 1's output (except `index_count` = the
   step 1 value). Then 248p (employee) → `[crm_rq_from: original (before 248)] … identical`.
4. If 248r stops with `neither 248 nor the original` → do not force anything. Save the current definition (Q3) and review.

## 7. Post-deployment acceptance criteria

248 counts as accepted only when **every** "must" below is measured as met. Executing the SQL without errors is not
acceptance. No target is considered met before it is measured.

| # | Criterion | Target | How it is measured | When |
|---|---|---|---|---|
| A1 | Identical results before/after | 248p: ROLLBACK_OK for admin, supervisor and employee | Step 6 | must, T+0 |
| A2 | RLS and permissions unchanged | Q2 identical to step 1; crm_rq_from ACL unchanged | Step 5 | must, T+0 |
| A3 | All three roles OK | Row counts > 0 and ordered; dashboard loads for 3 real users | Step 7 | must, T+0 |
| A4 | Snapshot path improved | Index Scan on `crm_snapshot_rows_date_idx`; ≤ 1,500 hit per role (baseline old 5,900) | 248q | must, T+0 |
| A5 | 7- and 30-day series improved | Week 7 days ≤ 1,000 ms for admin (old 9,301); week 30 days ≤ 3,000 ms for admin (old > 70 s) | 248q | must, T+0 |
| A6 | Calls over 8 s gone in the measured cases | Admin full weekly 7 days < 2,000 ms (old 10,055); employee KPI previous < 1,000 ms (old 8,231) | 248q full calls | must, T+0 |
| A7 | Fewer timeouts in real use | 0 crm_report_query timeouts in 7 days (baseline 6 in the 3 days to 2026-12-08) | Step 10 | day 7 (the base rate is low, so 7 days are needed for a meaningful result) |
| A8 | The SLA index really works | idx_scan grows; crm_state_as_of(null) for admin ≤ 50,000 hit and ≤ 600 ms (old 276,394 hit / 2,082 ms) | Step 9 + 248q | must, T+0 (target based on the cause; not yet measured on production) |
| A9 | No new errors | No new ERROR mentioning crm_report_query / crm_rq_from / crm_state_as_of in the logs; no error toast in the dashboard | Step 10 | T+1 h, day 1 |

If A1, A2, A3 or A9 fails → roll back. If A4–A8 fail with identical results → no rollback; investigate (the cause of
the slowness was not where expected) and report.

## 8. Files for the release commit (after approval, staged by name)

```text
sql/248_crm_report_perf.sql
sql/248r_crm_report_perf_rollback.sql
sql/248b_crm_report_perf_tests.sql
sql/248p_crm_report_perf_prod_readonly.sql
sql/248q_crm_report_perf_prod_bench.sql
sql/isolated/clone_crm_reporting.sql
sql/isolated/seed_248.sql
sql/isolated/run-248.mjs
package.json                      (test:sql248 only)
docs/CRM_REPORT_PERF_248.md
docs/CRM_REPORT_PERF_248_RUNBOOK.md
```

Excluded: `sql/isolated/out/` (generated benchmark output; not git-ignored, so do not use `git add -A`).

## 9. Review findings and open points

1. **248b must not run on production** (locks). The earlier version of the report suggested it as optional; corrected.
2. **248p updated** (2026-12-09): it now compares two verbatim, md5-checked copies (original and 248), so it works both
   before and after the apply and refuses an unknown live version. Validated in isolation before and after the apply,
   including a mutation it must catch. **248q** now labels which version is live and whether the index exists.
3. 248, edge case: if an index **named** `crm_sla_breaches_client_idx` existed with a **different** definition,
   `create index if not exists` would skip it and the comment would still be written. 248r would still not drop it
   (definition check), but the index would not be the intended one. Guarded by gate `g4` in step 1 (the name is free
   today). Not blocking.
4. Migration history: `supabase_migrations` stops at 246 although 247 is applied. Applying 248 through the SQL Editor
   keeps it unrecorded too. Owner decision: leave it as is (the practice since 246), or record 248 with apply_migration
   (§4 step 3, alternative). Not blocking.
5. The user-facing gain from the SLA index is still unmeasured on production. It can only be measured after the apply (A8).
6. The A7 baseline is small (6 timeouts in 3 days, from a few heavy calls), so a 7-day window is needed before judging.
7. The verification runs (248p/248q, admin) cost real CPU on Micro because they execute the old form. Run them at the
   chosen quiet moment.

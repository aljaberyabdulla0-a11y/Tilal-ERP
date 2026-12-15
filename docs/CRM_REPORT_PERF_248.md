# 248 — crm_report_query performance (P1): report and apply instructions

> Status: **ready, NOT APPLIED to production**. Nothing changed on the production database: every check there was a
> read-only SELECT/EXPLAIN inside a DO block that ended in an exception.
> Date: 2026-12-09 · branch `feat/project-knowledge-247` (untracked files, not committed)

## 1. Files

| File | Contents |
|---|---|
| `sql/248_crm_report_perf.sql` | The migration: the index (P1-A) + a new `crm_rq_from` (P1-B, P1-C) + pre/post checks |
| `sql/248r_crm_report_perf_rollback.sql` | The rollback: the original `crm_rq_from` verbatim + drops the index only if 248 created it |
| `sql/248b_crm_report_perf_tests.sql` | Equivalence and permission tests: old vs new for 3 identities under RLS (DO block → `ROLLBACK_OK`/`FAILED`) |
| `sql/248p_crm_report_perf_prod_readonly.sql` | Read-only equivalence on production: old FROM (live) vs new FROM (verbatim copy, md5-checked) |
| `sql/248q_crm_report_perf_prod_bench.sql` | Read-only benchmark on production: `EXPLAIN (ANALYZE, BUFFERS)` per identity |
| `sql/isolated/clone_crm_reporting.sql`, `seed_248.sql`, `run-248.mjs` | The isolated environment (PGlite = Postgres 17.5): a copy of the reporting engine + synthetic data + the runner |

`npm run test:sql248` (or `-- --no-bench`)

## 2. What changes and what does not

| | Change |
|---|---|
| P1-A | New index `crm_sla_breaches_client_idx (client_id, detected_at)`, commented `248: …` |
| P1-B | `crm_rq_from` snapshot branch: `coalesce($4, (select max …))` → `(select coalesce($4, max …) …)` |
| P1-C | `crm_rq_from` week/month branches: correlated subquery per row → `in (select max … group by <bucket>)` |
| Unchanged | The signature, return type, `IMMUTABLE`, `SECURITY INVOKER`, search_path (none), ACL and owner (`CREATE OR REPLACE` keeps them; checked after), RLS policies, `crm_report_query`, `crm_state_as_of`, `crm_week_start`, the frontend, and the data |

The isolated environment confirms the schema change is exactly this: a full fingerprint of 1,480 items (columns,
constraints, indexes, policies, triggers, function md5s with their ACLs, table grants) differs before/after only in
the `crm_rq_from` item and the new index.

## 3. Results and permissions equivalence

### 3.1 On production (read-only, real data, 2026-12-09) — `248p`

For every case, every row of `v_crm_snapshot_current` returned by the old FROM and the new FROM was compared (count +
md5 of the ordered rows), under `set local role authenticated` with each account's JWT, so RLS really applies.

| Identity | Cases | Result | Examples (rows) |
|---|---|---|---|
| Admin | 15 | identical | snap_prev 1,956 · week_7 4,811 · month_60 6,570 · day_7 16,814 |
| Sales supervisor | 15 | identical | snap_prev 321 · week_7 848 · month_60 1,151 |
| Sales employee | 15 | identical | snap_prev 135 · week_7 272 · month_60 404 |

Cases: previous period, yesterday, today, an explicit date `p_snapshot_date`, an explicit future date (empty), a period
with no runs (empty), day 7, week 7, week shifted across a week boundary, empty week 2020, month 60, empty month 2020,
plus the bucket date sets for week 30 / week 120 / month 120. There is no gap day in the last 120 days on production, so
the gap cases are covered only in the isolated environment.

### 3.2 In the isolated environment — `248b` (3 identities × 4 `week_start_dow` values)

`npm run test:sql248`, last run 2026-12-09: **All steps passed** (correctness 2,069 s + benchmark).

- Fidelity: 41 functions in the copy are identical to production by `md5(prosrc)` (the only stub: `crm_loss_class_of_event`, outside 248's path).
- **129 keys identical** before/after (109 non-empty, 569 result rows) = 23 cases × admin/supervisor/employee × `week_start_dow` ∈ {6, 0, 1, 5}, plus `crm_state_as_of(null)` and `crm_state_as_of(a fixed moment)` compared in full (count + md5 of every row) for each identity.
  The cases cover: current period, previous period (snapshot), a gap day, explicit `p_snapshot_date` (with and without data), a period with no runs, day 30, week 7/30, week by owner, week with partial gaps, one day, month 120, month by project, mixed events+state, empty week/month in 2020, project filter, `__none__` filter, weekly events, current week. They also cover superseded runs (`is_current=false`) and SLA breaches that are open, resolved, resolved in the future, detected in the future, or have no client.
- RLS: the employee sees only their own groups, the supervisor only themselves and their team, the admin > supervisor > employee order holds, and the employee's current-state client set ⊆ the clients they own (computed as postgres before switching).
- SLA: `sla_breach_open` = a direct calculation for every card, both values present.
- Mutations (the tests must catch a mistake), all **FAILED as expected**: weekly grouping by date (33 differences), month with min instead of max, snapshot date without `is_current`, ignoring `p_snapshot_date`, RLS disabled on `crm_snapshot_rows`, the snapshot policy widened to `true`, and a broken 248p.

## 4. Benchmark

### 4.1 On production (real data, read-only, `248q`)

EXPLAIN (ANALYZE, BUFFERS) under each identity's RLS. "hit/read" = shared blocks for the top node (it includes the
nested work). Times vary between runs (cache, load); buffers are the more stable measure.

**Snapshot path (P1-B)** — previous period, td−32

| Identity | Before | After | Scan of crm_snapshot_rows |
|---|---|---|---|
| Admin | 199 ms · 5,895 hit | 10.8 ms · 900 hit | Seq Scan → Index Scan (crm_snapshot_rows_date_idx) |
| Supervisor | 1,318 ms · 5,949 hit | 83 ms · 954 hit | Seq Scan → Index Scan |
| Employee | 3,625 ms · 5,948 hit | 18.7 ms · 953 hit | Seq Scan → Index Scan |

**Weekly series (P1-C)**

| Identity | 7 days before | 7 days after | 30 days before | 30 days after |
|---|---|---|---|---|
| Admin | 9,301 ms · 254,903 hit | 493 ms · 19,471 hit | > 70 s (cancelled in the audit, not re-run) | 1,193 ms · 24,040 hit |
| Supervisor | 1,644 ms · 45,309 hit | 93 ms · 3,673 hit | 27,107 ms · 724,307 hit | 216 ms · 4,618 hit |
| Employee | 617 ms · 15,226 hit | 38 ms · 1,368 hit | 10,969 ms · 269,048 hit | 88 ms · 2,027 hit |

Read blocks = 0 throughout (all in cache). Rows: the same in both forms (see 3.1).

**Measured before only (the after needs installation: PENDING on production)**

| Identity | crm_state_as_of(null) | Full call: KPI current | Full call: KPI previous | Full call: week 7 days |
|---|---|---|---|---|
| Admin | 2,082 ms · 276,394 hit | 1,991 ms · 275,323 hit | 568 ms · 20,000 hit | **10,055 ms** · 254,935 hit |
| Supervisor | 905 ms · 47,612 hit | 944 ms · 46,388 hit | 1,710 ms · 9,232 hit | 1,688 ms · 45,341 hit |
| Employee | 420 ms · 21,883 hit | 426 ms · 19,636 hit | **8,231 ms** · 9,372 hit | 716 ms · 15,258 hit |

The bold values exceed the 8 s `statement_timeout` of the `authenticated` role, so they fail in the browser today.

### 4.2 In the isolated environment (PGlite, synthetic data) — before/after including the index and the full call

320 clients, 26,909 snapshot rows, 275 SLA breaches. "Before" = the original `crm_rq_from` without the index (inside a transaction that is rolled back). "After" = 248 with the index.

| Path | Admin | Supervisor | Employee |
|---|---|---|---|
| crm_state_as_of(null) (index effect) | 56.4→41.2 ms · 3,163→1,330 hit | 27.4→18.3 ms · 1,340→752 hit | 20.8→15.9 ms · 903→517 hit |
| Snapshot path | 10.4→2.3 ms · 955→20 hit · Seq→Bitmap | 8.6→1.4 ms · 965→30 hit | 7.7→1.3 ms · 965→30 hit |
| Week 7 days | 2,761→54 ms · 38,620→730 hit | 1,299→34 ms · 18,647→419 hit | 847→25 ms · 13,332→326 hit |
| Week 30 days | 34,503→134 ms · 479,336→2,006 hit | 15,993→74 ms · 225,453→1,187 hit | 11,602→60 ms · 159,263→965 hit |
| Full call: KPI current | 33.4→21.4 ms · 2,636→1,490 hit | 35.0→26.1 ms | 27.1→23.4 ms |
| Full call: KPI previous | 7.9→3.4 ms · 1,083→148 hit | 15.5→7.1 ms | 14.6→7.1 ms |
| Full call: week 30 days | 33,741→198 ms · 480,271→2,929 hit | 15,730→108 ms | 11,427→84 ms |

Detailed results: `sql/isolated/out/bench-248.json`.
**Caution:** the index's effect here is limited (fewer buffers, ~25–40 % less time) because the synthetic SLA table is small (275 rows). On production (4,349 rows, `crm_state_as_of` = 2.1 s for admin, most of it from the SLA scan) its real effect **has not been measured**. It stays PENDING until it is applied.

## 5. Rollback

Verified in the isolated environment:
- 248r restores a full schema fingerprint (1,480 items) identical to the state before 248. Running it again changes nothing.
- It refuses if `crm_rq_from` is a third version (neither the original nor 248).
- It does not drop an index with the same name whose comment does not start with `248:` (one created by hand).
- 248 does not create a duplicate index if an equivalent one exists under another name.
- Re-applying 248 after the rollback gives the same schema as the first apply, and 248b passes.
- 248r touches nothing except `crm_rq_from` and `crm_sla_breaches_client_idx`.

## 6. Apply instructions (later, with the owner's explicit approval only)

> The detailed, binding procedure is in [CRM_REPORT_PERF_248_RUNBOOK.md](CRM_REPORT_PERF_248_RUNBOOK.md). The summary below is for reference.

1. Check that production is still on the expected version: `248p` for one identity must return `ROLLBACK_OK`
   (it refuses if `crm_rq_from` is not the original md5 `de04b5fe…`).
2. (Optional, to avoid even a millisecond write lock) run alone, outside a transaction:
   `create index concurrently if not exists crm_sla_breaches_client_idx on public.crm_sla_breaches (client_id, detected_at);`
3. Apply `sql/248_crm_report_perf.sql` **as one piece** (apply_migration, or the whole file in the SQL Editor). It has
   to run in one transaction: the post-check compares the ACL captured by the pre-check (`set_config(..., true)`).
   - If the editor fails on CRLF in the function body, convert to LF first (as in 246).
4. Verify right away:
   - `select md5(replace(prosrc, E'\r','')) from pg_proc where oid='public.crm_rq_from(text,text,boolean,text)'::regprocedure;` → `c6a06f633f6787a6b59439fface43311`
   - `select indexdef, obj_description(...)` for `crm_sla_breaches_client_idx`
   - `248q` for the three identities: now its "OLD" rows measure the same thing, and the full calls should fall below 8 s.
5. **Do not run `248b` on production.** Inside one long transaction it runs `DROP INDEX` (an ACCESS EXCLUSIVE lock on`n   `crm_sla_breaches` until the transaction ends, minutes with the old weekly path at production scale), `UPDATE crm_settings`n   and a temporary replacement of `crm_rq_from`. That would block every dashboard read of `crm_state_as_of` and the SLA scan.`n   Equivalence on production after the apply = `248p` (it works before and after; see the runbook).
6. On any problem: `sql/248r_crm_report_perf_rollback.sql` as one piece. It restores the original and drops only the
   index 248 created.

No frontend change and no deploy are needed: the function's signature and output do not change.

## 7. What remains PENDING

| Item | Why | How it gets closed |
|---|---|---|
| The real effect of the index on production (`crm_state_as_of`, current KPI) | An index cannot be built read-only | Measure with `248q` after applying |
| A full `crm_report_query` call with the new version on production | Needs the function installed | `248q` after applying (the full calls should fall below 8 s) |
| 248b on production | Not to be run on production (locks, see 6.5) | Covered by 248p after the apply + 248b in isolation |
| The old weekly 30-day form for admin on production | > 70 s, not re-run to spare load | Covered by the bucket date sets on production + full rows in PGlite |

# 248 — Production monitoring ledger (A7–A9)

> Every check here is read-only (SELECT on the database, query_logs on the logs). Queries: `sql/248m_crm_report_perf_monitor.sql`.
> Applied: **2026-12-09 14:47:44 UTC (17:47:44 Baghdad)**, `sql/248a` in the SQL Editor. `sql/248` alone also ran at 14:45:27 UTC; it is idempotent and made no difference.
> Log retention is about 7 days (on 2026-12-09 the oldest log was from 2026-12-02 15:05 UTC). Each window is recorded here as soon as it is read.

## Status: **A7 = FAIL (historical, final)**, plus an independent stability observation window

The owner's decision (2026-12-15):
- No rollback, no change to 248. A7 stays FAIL under its original definition.
- The failures happened during a system-wide incident on 2026-12-14. The evidence points to pressure on connections and resources.
- The other criteria (A1–A6, A8, A9) passed, so 248 did not fail as a whole.

**New stability observation window** (it does not cancel A7 and does not turn its result into PASS):
- Start 2026-12-14 18:16 Baghdad (15:16 UTC), end 2026-12-21 18:16 Baghdad (15:16 UTC). Read-only, checks run on request only.
- Tracked: 57014, PGRST003, crm_report_query errors, connection exhaustion, index usage.
- Reading 1 (2026-12-15 10:13 UTC): 0 × 57014, 0 × PGRST003, 8 crm_report_query calls with avg 1,119 ms and 0 errors. idx_scan 34,280.
- Root-cause analysis: [DASHBOARD_CONCURRENCY_AUDIT_2026-12-15.md](DASHBOARD_CONCURRENCY_AUDIT_2026-12-15.md)

### Original A7 status

On 2026-12-14 between 15:10 and 15:16 UTC there was an incident across the whole system. During it, `crm_report_query` hit
21 statement timeouts (57014) and 20 connection-pool timeouts (PGRST003). No other window after the apply had any error.
See "Incident 2026-12-14" below.

## Measurement sources (periods are never mixed)

| Source | Measures | Limit |
|---|---|---|
| edge_logs `/rest/v1/rpc/crm_report_query` | Every call: status and `origin_time` (includes waiting for a connection) | Same source before and after, so it is the main comparison |
| postgrest_logs | Error code per request (57014 → 500, PGRST003 → 504) | Logs errors only |
| postgres_logs | `canceling statement due to statement timeout` | Does not name the query. It counts against 248 only when it matches a crm_report_query 500 |
| pg_stat_statements | Completed statements only (canceled ones are not counted) | Cumulative since 2026-12-01; after the apply only the delta from calls=183 / total=228,230 ms counts. `max` cannot be split by period |
| 248q | `crm_state_as_of` and the full calls per role | `track_functions=none` and `pss.track=top`, so there is no passive measurement of `state_as_of` |

## Baseline: 7 days before the apply (edge_logs, recorded 2026-12-09)

| Window (UTC) | Calls | Non-200 | Avg 200 (ms) | Max (ms) | 57014 total in DB |
|---|---|---|---|---|---|
| 12-02 15:10 → 12-03 15:10 | 39 | 5 | 5,527 | 34,461 | 11 |
| 12-03 → 12-04 | 0 | 0 | — | — | 0 |
| 12-04 → 12-05 | 22 | 1 | 3,014 | 9,318 | 1 |
| 12-05 → 12-06 | 8 | 1 | 1,460 | 9,634 | 3 |
| 12-06 → 12-07 | 16 | 2 | 2,031 | 16,193 | 2 |
| 12-07 → 12-08 | 32 | 4 | 4,181 | 13,585 | 4 |
| 12-08 15:10 → 12-09 14:45 | 0 | 0 | — | — | 4 (another query) |
| **Total** | **117** | **13 (11.1%)** | **~3,913 (weighted)** | **34,461** | **25** |

## After the apply (edge_logs, recorded 2026-12-15 10:07 UTC)

| Window (UTC) | Calls | Non-200 | Avg 200 (ms) | Max (ms) | 57014 total in DB | Notes |
|---|---|---|---|---|---|---|
| 12-09 14:47 → 12-10 14:47 | 0 | 0 | — | — | 1 | 12-10 08:32: `GET /opportunity_stage_history`, unrelated to 248 |
| 12-10 → 12-11 | 0 | 0 | — | — | 0 | |
| 12-11 → 12-12 | 23 | 0 | 1,085 | 2,103 | 0 | |
| 12-12 → 12-13 | 0 | 0 | — | — | 0 | |
| 12-13 → 12-14 | 0 | 0 | — | — | 0 | |
| 12-14 14:47 → 12-15 10:07 | 54 | 19 | 23,550 | 93,963 | 75 | 46 calls inside the incident (15:10–15:16); 8 calls at 10:00 today: avg 1,119, 0 errors |
| **Outside the incident** | **31** | **0** | **~1,090** | **2,103** | — | |

pg_stat_statements (12-15 10:07 UTC): 58 completed calls after the apply, mean 1,677 ms, cumulative max still 7,535 (no completed call
after the apply exceeded it). The pre-apply mean (1,247) excluded the canceled calls, so it is biased downwards and is not
a fair point of comparison.

## Incident 2026-12-14 15:10–15:16 UTC (18:10–18:16 Baghdad)

- Before it: 15:03:47 and 15:03:58, SIGHUP plus a platform change to `supautils.reserved_roles` and `reserved_memberships`. Traffic from 15:08 to 15:10 was zero.
- 15:10:24: the admin account `afbdcb9e…` opened the dashboard. Minute 15:10 had 120 REST requests: 14 `crm_report_query` plus 56 other RPCs.
  The first 6 statement timeouts came at 15:10:32, eight seconds after the burst started. A second wave at 15:15 came from user `338a8427…`.
- The failure was system-wide. ~25 endpoints failed, including trivial reads that 504'd on a pool timeout: `crm_sources`, `crm_stages`,
  `employees`, `team_members`. The RPCs: `mkt_kpis` 8×500 / 6×504, `crm_kpis` 6/3, `crm_funnel` 6/1, `crm_team_performance` 6/1,
  `task_list` 5/1, and so on.
- `crm_report_query` (postgrest_logs): **21 × 500 (57014) + 20 × 504 (PGRST003)**.
- After 15:16: back to normal (avg REST ~200–400 ms). No errors since.

**Probable cause:** a fan-out of concurrent RPCs from the dashboard on Micro compute (connection pool exhausted, CPU and IO contention), the same
pattern as the 2026-10-14 incident. Reads were probably cold: no reports had been opened since 12-11. 248 did not cause it: the functions and the index
are unchanged, calls outside the incident are faster than before (avg 1.1 s instead of 3.9 s, 0 errors instead of 11%), and trivial endpoints failed too.
crm_report_query has the largest share only because the dashboard calls it 14 times in parallel.

## Checks (12-15 10:07 UTC)

| Item | Result |
|---|---|
| `crm_sla_breaches_client_idx` | Present, valid/ready = true/true, `248:` comment present, 184 kB |
| idx_scan | 5,976 (12-09 18:05 Baghdad) → **34,280** (12-15 13:07 Baghdad), last used 13:06 |
| crm_rq_from = 248 · crm_report_query/state_as_of/week_start | ✓ · ce6a8262 / fde765b8 / fa3380cc ✓ |
| Policies fingerprint · index count | 9017b247 ✓ · 743 ✓ |
| Long transactions, idle in transaction, waiting locks, locks on SLA | 0 / 0 / 0 / 0 |
| pss stats_reset | 2026-12-01 09:00:15 UTC (not reset, so the delta is valid) |

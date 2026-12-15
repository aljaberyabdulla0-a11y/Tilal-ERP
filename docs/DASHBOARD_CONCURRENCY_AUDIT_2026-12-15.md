# Dashboard concurrency audit: the 2026-12-14 incident (Phase 1: analysis only)

> Status: **analysis complete, no change made**. Nothing has changed on Production or in the application code.
> Evidence: read-only queries (query_logs, plus SELECT on pg_settings, pg_stat_activity and pg_stat_database) and a reading of the code at `b255f49` + the working tree.
> Related: the Migration 248 monitoring notes, `CRM_REPORT_PERF_248_MONITORING.md`, are kept with the 248 documents and are not part of this branch (A7 is still FAIL, and there is a new observation window).

## 1. Incident report: 2026-12-14 15:10–15:16 UTC (18:10–18:16 Baghdad)

| Time (UTC) | Event |
|---|---|
| 15:03:47 / 15:03:58 | SIGHUP plus a platform change to `supautils.reserved_roles` and `reserved_memberships` (not our action). Zero traffic until 15:10 |
| 15:10:24 | The admin account `afbdcb9e…` opens `/dashboard` (the executive view) |
| 15:10:32 | First 6 statement timeouts (57014), eight seconds after the requests started |
| 15:10–15:13 | 120, 84, 53 and 65 REST requests per minute. 57014: 4/6/19/14. PGRST003: 1/2/4/3 |
| 15:14 | 92 requests, 0 errors |
| 15:15 | A second wave from user `338a8427…`: 8 crm_report_query calls, 9 × 57014, 2 × PGRST003 |
| 15:16 onward | Recovered by itself. Average REST ~200–400 ms. No errors through 2026-12-15 10:13 UTC |

- **Scope:** ~25 endpoints failed, including trivial reads (`crm_sources`, `crm_stages`, `employees`, `team_members` returned 504 with PGRST003).
- **Counts (postgrest + postgres logs):** 52 × 57014 and 12 × PGRST003, all between 15:10 and 15:15. `crm_report_query` alone: 21 × 500 (57014) and 20 × 504.
- **Data loss:** none. These were read requests that failed. Nothing in the data was changed.

## 2. Connection capacity (read-only on 2026-12-15)

| Item | Value |
|---|---|
| Compute | Micro: 1 GB RAM, 2-core shared ARM |
| PostgREST 14.5 | **11 connections** (pool ≈ 10 + 1 listener), so at most ~10 statements from the whole app at once |
| max_connections · shared_buffers · DB size | 60 · 224 MB · 376 MB (the database is larger than the buffer cache) |
| statement_timeout for `authenticated` / `authenticator` | 8 s |
| Retries in the client | **None.** `@supabase/postgrest-js 2.110.0` has no retry logic, so there was no retry storm |
| PGRST003 in 7 days | 12, all during the incident. 57014: 52 during the incident + 1 unrelated (12-10, `opportunity_stage_history`) |
| `Warp server error: Thread killed by timeout manager` | 176–515 a day, every day: PostgREST closing idle HTTP connections. Noise, not an error |

## 3. Requests per dashboard (server side, one render)

The pages are Server Components. Every section is wrapped in `<Slot>` (Suspense) and runs its own `Promise.all`. **All sections start at the same moment, with no limit on concurrency.**
`React.cache()` removes duplicates only within one request and only when the arguments are identical (`Object.is`).

### Executive (admin): ~47 DB requests + 2 auth, of which 28 are RPCs and **8 are `crm_report_query`**

| Source | Requests | Detail |
|---|---|---|
| middleware.ts | 1 auth | `auth.getUser()` on every HTTP request, prefetches included |
| layout.tsx | 1 auth + 5 | getCurrentUser, `profiles`, `my_account_active`, `my_mkt_role`, `my_broker_scope`, `my_review_team_ids` |
| page.tsx | 1 | `my_dashboard_views` |
| executive.tsx | 3 | `crm_settings` (week_start), `projects`, `crm_sources` |
| kpis.tsx | 5 | **2 × crm_report_query** (current + previous, 11 metrics), 2 × `account_balances`, `dashboard_units` |
| attention.tsx | 5 | `dashboard_attention`, `crm_distribution_alerts`, `crm_owner_load`, `crm_unworked_leads`, `crm_sla_summary` |
| sales.tsx | 5 | **3 × crm_report_query** (REVENUE series current + previous, 4 totals), `crm_funnel`, `crm_sales_velocity` |
| finance.tsx | 1 | `money_overview` |
| crm.tsx | 10 | `crm_kpis`, **2 × crm_report_query** (by source, by lost_reason), `crm_team_performance`, getDimLabels = 6 tables |
| projects.tsx | 1 | **1 × crm_report_query** (by project). `dashboard_units` and labels come from cache |
| marketing.tsx | 3 | 2 × `mkt_kpis`, `mkt_breakdown` |
| brokerage.tsx | 1 | `broker_performance` (`dashboard_attention` from cache) |
| hr.tsx · activity.tsx | 2 | `hr_dashboard`, `dashboard_activity` |
| today-tasks · client-followups | 5 | 2 × `tasks`, `clients` + `team_members` + `projects` |
| After hydration (browser) | 3 + polling | `my_conversations` (every 20 s), `notifications` (30 s), `chat_unread_count` (30 s) plus 3 realtime channels |

### Supervisor: ~38 requests, 7 × crm_report_query · Employee: ~18 requests, 0 × crm_report_query

Supervisor: KPIs (2 rq), attention (5), team (`crm_team_performance` + `crm_owner_load` from cache), sales (5, 3 rq), CRM without owners (9, 2 rq), tasks, follow-ups, activity.
Employee: `dashboard_my_summary`, attendance (3 tables), tasks, follow-ups, recent clients, activity. It's light and outside the problem.

### Matching against the incident logs (edge_logs 15:09–15:17, 2 users)

`my_dashboard_views` = 6, `my_account_active` = 6, `crm_kpis` = 6, `money_overview` = 6, `crm_report_query` = 46 ≈ 6 × 8 (minus cache hits and requests that never arrived).
⇒ **6 full dashboard renders in 8 minutes**. The layout was not re-rendered by prefetch (only 6 layout calls). But `/auth/v1/user` from the middleware = **174** (43 in the first minute): every prefetch request and every navigation goes through `auth.getUser()`.
Polling from 3 iPhones: `chat_unread_count` 29, `my_conversations` 28, `notifications` 21, about 10 requests a minute in the background.

## 4. Root cause (evidence-based)

1. **Primary: concurrent fan-out from a single render.** One executive render starts ~47 requests together against a pool of ~10 connections. 37 queue up immediately.
   Each `crm_report_query` (~0.2–0.5 s when the cache is warm) holds a connection while the others wait. With 2 renders at once (a reload, or a second user), the queue reaches ~90.
2. **Amplification from reloads:** a slow page leads the user to reload. The server keeps running the abandoned render's requests until each finishes or times out (there is no cancellation), so the load doubles. 6 renders in 8 minutes from 2 users matches this.
3. **A cold cache on 2 CPUs:** no reports had been opened since 12-11, and the database (376 MB) is larger than shared_buffers (224 MB). The first reads come from disk or the OS cache, slower than usual, so statements exceeded 8 s under contention (57014) and requests waiting for a connection exceeded the acquisition time (PGRST003 → 504).
4. **Contributing factors, not causes:** `auth.getUser()` in the middleware on every request (174 calls), polling that doesn't pause in the background, and 3 reads of `projects` per render.
5. **Ruled out:** 248 (the functions and index are unchanged, and calls outside the incident average ~1.1 s with 0 errors), client retries (none), useEffect/SWR/React Query refetching (the dashboard is a Server Component; nothing refetches on focus).
   The platform SIGHUP at 15:03: there's no evidence of an effect (6 minutes of zero traffic between it and the incident), but it can't be ruled out completely.

## 5. Duplicates within one render (executive)

| Duplicate | Cause | Fix |
|---|---|---|
| `crm_report_query` totals in sales (4 metrics) + KPIs (11 metrics) for the same range and filters | Two components with two different metric lists, so `cache()` can't merge them | One call with the union of the lists (12 metrics) shared via `cache()` with a primitive key. Saves **1 rq** |
| `projects` × 3 | getProjectOptions, getDimLabels and client-followups | Labels and follow-ups read from one cached call. Saves 2 |
| `crm_sources` × 2, `team_members` × 2 | Options vs labels (labels include inactive entries) | Keep as is: different results, small gain |
| `account_balances` × 2, `mkt_kpis` × 2, `crm_report_query` current/previous | Two different ranges | Legitimate. They can't be merged without changing the function |

## 6. Proposed remediation (Phase 2, local, awaiting approval)

| # | Change | Risk to correctness | Expected effect |
|---|---|---|---|
| F1 | **Per-render concurrency limit (4) for DB calls from Server Components**, via a `fetch` wrapper in `lib/supabase/server.ts`, scoped by `React.cache()` (one limiter per request, nothing shared between users) | None: the same requests and the same results, only the order changes. No deadlock, because a slot is held only during the HTTP request itself | One render uses ≤ 4 of ~10 connections instead of 47 at once. Two renders together = 8, still under the pool |
| F2 | Merge the duplicate totals call (KPIs + sales) into one cached call | Very low: the same function and the same arguments. Verified with a data-equivalence test | crm_report_query 8 → **7** (executive), 7 → **6** (supervisor) |
| F3 | Share `projects` between labels, options and follow-ups | Low: the same columns and RLS for the same user in the same request | −2 light reads |
| F4 | Pause polling (`notification-bell`, `chat-unread-badge`, `chat-widget`) while `document.hidden`, and refresh once on return. Realtime stays as it is | Very low: notifications arrive via realtime anyway | Background requests from hidden tabs drop to ~0 |
| — | **Rejected:** caching RLS-filtered data across requests or users | Would mix Employee/Supervisor/Admin permissions or show stale data | — |
| — | **Deferred, separate decision:** skipping `auth.getUser()` in the middleware for prefetches | Sensitive (gate + session refresh) | −~70% of `/auth/v1/user` |

Order of the queue under F1: React starts sections in tree order (KPIs → attention → sales → …), so the queue is first-come first-served in display order. The top of the page arrives first and the lower sections show their skeletons a little longer.

### Expected before and after (one executive render, warm cache)

| Measure | Before | After (F1–F3) |
|---|---|---|
| DB requests per render | ~47 | ~44 |
| crm_report_query | 8 | 7 |
| **Maximum concurrent requests from one render** | **~47** | **4** |
| Two simultaneous renders | ~94 against a pool of 10 | 8 against a pool of 10 |
| Time to the first section (KPIs) | Waits in the shared queue | Earlier: KPIs are at the head of the queue |
| Time to the last section (warm) | ~1–2 s when there's no contention, 8–90 s under load | ~3–5 s (estimate, to be measured), with no collapse under load |

## 7. Test plan (local)

1. **Offline counting harness (no Production):** a mock `fetch` that records each request, its path and peak concurrency while the data functions of each dashboard (admin/supervisor/employee) run. It reports the request count and peak concurrency before and after, and fails if peak > 4.
2. **Duplicate test:** the same path and body twice in one render = failure (except the two legitimate ranges).
3. **Data equivalence:** the merged totals call vs the separate calls. Read-only on Production under the 3 roles (the same 248p pattern: `set local role authenticated` + jwt claims, ending in an exception). **Needs your approval because it reads Production.**
4. **Behaviour:** `next build` + the existing tests (`dashboard.test.ts`), and the section's error state when one call fails (the limiter must not swallow errors).

## 8. Compute: Micro vs Small

| Evidence | Value | Source |
|---|---|---|
| Connection saturation | Yes, only during the incident (PGRST003 = 12/7 days) | postgrest_logs |
| Peak concurrent connections | PostgREST pool ~10, full in the incident minutes | pg_stat_activity + PGRST003 |
| Normal latency | crm_report_query ~1.1 s avg, REST ~200–400 ms | edge_logs |
| CPU / memory / IO during the incident | **MISSING:** not available through SQL or logs | Supabase Dashboard → Reports → Database (please send a screenshot of 12-14 18:00–18:30) |
| Cache | DB 376 MB > shared_buffers 224 MB (Micro) | pg_settings |

- **Cost:** Small costs about **$5 a month** more than Micro (Micro ~$10 and Small ~$15 on Supabase's compute price list; confirm on the Billing page before deciding).
- **What Small gains:** 2 GB RAM, so the whole database fits in cache (this addresses factor 3), plus more connections.
- **What Small doesn't fix:** a 47-request fan-out on its own would also exceed a larger pool. F1 addresses the actual cause.
- **Recommendation:** F1–F3 first. Then decide on Small using the CPU and memory figures (MISSING) and the observation window to 12-21. If PGRST003 recurs after F1, or CPU shows saturation, Small is cheap insurance.

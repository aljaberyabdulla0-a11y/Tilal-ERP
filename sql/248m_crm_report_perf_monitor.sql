-- ============================================================
-- 248m: monitoring Migration 248 after the apply (A7–A9). Read-only: SELECT only, nothing changes.
-- Applied: 2026-12-09 14:47:44 UTC (17:47:44 Baghdad), sql/248a in the SQL Editor (preceded by sql/248 at 14:45:27 UTC).
-- Ledger and results: docs/CRM_REPORT_PERF_248_MONITORING.md
--
-- Three parts:
--   M1  (this file, execute_sql): index state, index usage, locks, pg_stat_statements delta against the apply-time baseline
--   M2  (query_logs, ClickHouse): crm_report_query calls from edge_logs per window: count, non-200, avg/max time
--   M3  (query_logs): statement timeouts (57014) in postgres_logs + attribution against M2's non-200s
--   M4  (sql/248q, read-only): state_as_of and full calls per role (employee/supervisor/admin)
--
-- Measurement limits (so periods are never mixed):
--   • pg_stat_statements accumulates since 2026-12-01 09:00 UTC (not reset). After the apply only the delta from the
--     baseline counts: calls 183, total 228,230 ms (recorded at 17:39 and 17:52 Baghdad on 2026-12-09, no calls between).
--     max_exec_time cannot be split by period: it means "after the apply" only if it rises above 7,535.
--   • track_functions = none and pg_stat_statements.track = top: crm_state_as_of inside crm_report_query is not
--     measured separately; it is measured only through M4 (248q).
--   • Log retention ≈ 7 days (the oldest log on 2026-12-09 was from 2026-12-02 15:05 UTC). Each window is recorded in
--     the ledger the moment it is read; whatever is not recorded before 7 days is lost.
-- ============================================================

-- ------------------------------------------------------------ M1
select
  now() at time zone 'Asia/Baghdad' as baghdad_now,
  -- index
  (select x.indexdef from pg_indexes x where x.schemaname = 'public' and x.indexname = 'crm_sla_breaches_client_idx') as m1_index_def,
  (select i.indisvalid::text || '/' || i.indisready::text from pg_index i
    where i.indexrelid = to_regclass('public.crm_sla_breaches_client_idx')) as m1_valid_ready,
  (select obj_description(to_regclass('public.crm_sla_breaches_client_idx'), 'pg_class') like '248:%') as m1_comment_marker,
  (select idx_scan from pg_stat_user_indexes where indexrelname = 'crm_sla_breaches_client_idx') as m1_idx_scan,
  (select last_idx_scan at time zone 'Asia/Baghdad' from pg_stat_user_indexes where indexrelname = 'crm_sla_breaches_client_idx') as m1_last_idx_scan_baghdad,
  (select pg_size_pretty(pg_relation_size(to_regclass('public.crm_sla_breaches_client_idx')))) as m1_idx_size,
  -- function versions (any change = stop and review)
  (select md5(replace(prosrc, E'\r', '')) = 'c6a06f633f6787a6b59439fface43311' from pg_proc
    where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure) as m1_rq_from_is_248,
  (select string_agg(proname || '=' || left(md5(replace(prosrc, E'\r', '')), 8), ' ' order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('crm_report_query', 'crm_state_as_of', 'crm_week_start')) as m1_deps,  -- ce6a8262 / fde765b8 / fa3380cc
  -- locks and long transactions
  (select count(*) from pg_stat_activity where backend_type = 'client backend' and pid <> pg_backend_pid()
      and state <> 'idle' and xact_start < now() - interval '30 seconds') as m1_long_tx,
  (select count(*) from pg_stat_activity where pid <> pg_backend_pid() and state like 'idle in transaction%') as m1_idle_in_tx,
  (select count(*) from pg_locks where not granted) as m1_waiting_locks,
  (select count(*) from pg_locks where relation = 'public.crm_sla_breaches'::regclass and pid <> pg_backend_pid()) as m1_sla_locks,
  -- pg_stat_statements: the PostgREST entry (authenticated). Delta = after the apply only
  s.calls - 183 as m1_calls_after_apply,
  case when s.calls > 183 then round(((s.total_exec_time - 228230) / (s.calls - 183))::numeric) end as m1_mean_ms_after_apply,
  round(s.max_exec_time::numeric) as m1_max_ms_cumulative,              -- > 7535 ⇒ a call after the apply was slower than any before it
  round(s.total_exec_time::numeric) as m1_total_ms_cumulative,
  (select stats_reset from extensions.pg_stat_statements_info) as m1_pss_reset  -- must stay 2026-12-01 09:00:15 UTC; otherwise the delta is void
from (select calls, total_exec_time, max_exec_time from extensions.pg_stat_statements
       where userid = 'authenticated'::regrole and query ilike '%crm_report_query%' and query not ilike '%explain%'
       order by calls desc limit 1) s;

-- ------------------------------------------------------------ M2 (query_logs, one window ≤ 24 h, start ≥ 2026-12-09T14:47:44Z)
-- select
--   countIf(source='edge_logs' and log_attributes['request.path'] like '%/rpc/crm_report_query%') calls,
--   countIf(source='edge_logs' and log_attributes['request.path'] like '%/rpc/crm_report_query%' and log_attributes['response.status_code'] != '200') non200,
--   round(avgIf(toFloat64OrNull(log_attributes['response.origin_time']), source='edge_logs' and log_attributes['request.path'] like '%/rpc/crm_report_query%' and log_attributes['response.status_code']='200')) avg_ok_ms,
--   maxIf(toFloat64OrNull(log_attributes['response.origin_time']), source='edge_logs' and log_attributes['request.path'] like '%/rpc/crm_report_query%') max_ms,
--   countIf(source='postgres_logs' and event_message like '%canceling statement due to statement timeout%') pg_timeouts_all
-- from logs where source in ('edge_logs','postgres_logs')

-- ------------------------------------------------------------ M3 (query_logs): details of every timeout or non-200, for attribution
-- select timestamp, source, log_attributes['request.path'] p, log_attributes['response.status_code'] st,
--        log_attributes['response.origin_time'] ms, substring(event_message, 1, 160) msg
-- from logs
-- where (source = 'postgres_logs' and (event_message like '%statement timeout%'
--          or event_message like '%crm_rq_from%' or event_message like '%crm_state_as_of%' or event_message like '%crm_sla_breaches%'))
--    or (source = 'edge_logs' and log_attributes['request.path'] like '%/rpc/crm_report_query%' and log_attributes['response.status_code'] != '200')
-- order by timestamp
-- Note: error_severity is empty in this stream; filter by message text. A 57014 counts against 248 only if it
-- matches a non-200 for /rpc/crm_report_query at the same second (otherwise it belongs to another function).

-- ------------------------------------------------------------ M4
-- set tilal248q.who = 'employee' | 'supervisor' | 'admin';  followed by the text of sql/248q_crm_report_perf_prod_bench.sql

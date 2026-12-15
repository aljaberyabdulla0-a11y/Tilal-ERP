-- ============================================================
-- 248 — apply text for the Supabase SQL Editor (paste ALL of it, run once)
-- = BEGIN + SET LOCAL lock_timeout + sql/248_crm_report_perf.sql unchanged (SHA-256 82876E48…0C5E26) + COMMIT
-- One transaction: any error, or a lock not obtained within 5 s (55P03), aborts everything and changes nothing.
-- No CREATE INDEX CONCURRENTLY here. Not recorded in supabase_migrations (same as 246/247).
-- ============================================================
begin;
set local lock_timeout = '5s';

-- ============================================================
-- 248: crm_report_query performance (P1), the same results and permissions with less work
--
-- From the Task 14 audit (2026-12-09, read-only on production). Three measured causes. Each has a fix that does not
-- change a single value:
--
--   P1-A  crm_state_as_of runs EXISTS (crm_sla_breaches where client_id = …) for every row. On production that is a full
--         table scan × 2,413 rows = ~1.6 s of 1.66 s, because there is no index on client_id.
--         ⇒ index crm_sla_breaches (client_id, detected_at). The function itself does not change.
--
--   P1-B  crm_rq_from, the snapshot path:  r.snapshot_date = coalesce($4, (select max …))
--         Under RLS the planner cannot use crm_snapshot_rows_date_idx because of the COALESCE around the subquery. It
--         reads all 150k rows (6,025 buffers) instead of ~2k rows (~180 buffers).
--         ⇒  r.snapshot_date = (select coalesce($4, max(x.snapshot_date)) from … where …)
--         Identical: an aggregate with no GROUP BY returns exactly one row even when no run matches, so
--         coalesce($4, max(…)) = coalesce($4, (select max(…))) for every value of $4 and $3.
--
--   P1-C  crm_rq_from, the week/month buckets of state metrics: a correlated subquery for every row that calls
--         crm_week_start twice per run. 7 days = 9.8 s (above the 8 s limit), 30 days > 70 s.
--         ⇒  r.snapshot_date in (select max(x.snapshot_date) … group by <bucket of x>)
--         Identical: a row is kept in both forms if and only if its date is the latest current run in its bucket within
--         [$2, $3]. In the new form, every max(...) in a group falls in that group's own bucket.
--
-- What does not change: the signature, the return type, IMMUTABLE, SECURITY INVOKER, search_path (there is none, as
-- before), GRANT/REVOKE (CREATE OR REPLACE keeps the ACL and the owner), RLS policies, crm_report_query,
-- crm_state_as_of, crm_week_start, the frontend and the data. The new index is the only new object.
--
-- About the index:
--   • There is no equivalent index on production (2026-12-09). If one exists with leading columns
--     (client_id, detected_at) under another name, creation is skipped with a NOTICE.
--   • Without CONCURRENTLY: migrations here are applied in one transaction (apply_migration / SQL Editor), and
--     CONCURRENTLY cannot run inside a transaction. The table is ~4.3k rows (~1 MB), so plain CREATE INDEX takes a
--     SHARE lock that blocks writes only (not reads) for milliseconds. To avoid even that, run this statement alone
--     beforehand:
--       create index concurrently if not exists crm_sla_breaches_client_idx on public.crm_sla_breaches (client_id, detected_at);
--     Then 248 detects it and only adds the comment.
--   • Write cost: one extra entry per INSERT. The usual updates (resolved_at, resolution, escalation_level) do not touch
--     its columns. Rows whose resolved_at changes already lose HOT because of the existing indexes. Only client merges
--     (104/169) change client_id.
--
-- Apply: one transaction. Re-applying is safe. The pre-check refuses if crm_rq_from on the database is neither the
-- original (verified 2026-12-09) nor this version, so nobody else's change is overwritten.
-- Tests: sql/248b_crm_report_perf_tests.sql   Rollback: sql/248r_crm_report_perf_rollback.sql
-- Isolated environment: npm run test:sql248     Read-only check on production: sql/248p_crm_report_perf_prod_readonly.sql
-- ⚠️ NOT APPLIED to production. Needs the owner's explicit approval.
-- ============================================================

-- ------------------------------------------------------------ 0) Pre-check
do $$
declare missing text[] := '{}'; r text; v_md5 text;
begin
  foreach r in array array['crm_sla_breaches', 'crm_snapshot_rows', 'crm_snapshot_runs', 'v_crm_snapshot_current'] loop
    if to_regclass('public.' || r) is null then missing := missing || r; end if;
  end loop;
  foreach r in array array['crm_rq_from(text,text,boolean,text)', 'crm_report_query(text[],text[],date,date,jsonb,text,text,date,uuid,integer)',
                           'crm_week_start(date)', 'crm_state_as_of(timestamp with time zone)'] loop
    if to_regprocedure('public.' || r) is null then missing := missing || r; end if;
  end loop;
  if cardinality(missing) > 0 then
    raise exception '248: missing dependencies: %', array_to_string(missing, ', ');
  end if;
  if not exists (select 1 from pg_attribute where attrelid = 'public.crm_sla_breaches'::regclass and attname = 'client_id'
                    and atttypid = 'uuid'::regtype and not attisdropped)
     or not exists (select 1 from pg_attribute where attrelid = 'public.crm_sla_breaches'::regclass and attname = 'detected_at'
                    and atttypid = 'timestamptz'::regtype and not attisdropped) then
    raise exception '248: crm_sla_breaches.client_id (uuid) or detected_at (timestamptz) not found as expected';
  end if;

  select md5(replace(prosrc, E'\r', '')) into v_md5 from pg_proc
   where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure;
  -- Permissions and owner before the replacement. The post-check requires them unchanged (inside this transaction only)
  perform set_config('tilal248.acl_before',
    (select coalesce(proacl::text, '') || '|' || proowner::regrole::text from pg_proc
      where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure), true);
  if v_md5 not in ('de04b5fe135cce3f0347496d3bab8cdb',   -- the original (production, 2026-12-09)
                   'c6a06f633f6787a6b59439fface43311') then -- 248 (re-apply)
    raise exception '248: crm_rq_from on the database differs from the expected original (md5 %) — review it before applying', v_md5;
  end if;
end $$;

-- ------------------------------------------------------------ 1) P1-A: SLA index
do $$
declare v_other text;
begin
  select ic.relname into v_other
    from pg_index i join pg_class ic on ic.oid = i.indexrelid
   where i.indrelid = 'public.crm_sla_breaches'::regclass
     and ic.relname <> 'crm_sla_breaches_client_idx'
     and i.indnkeyatts >= 2
     and i.indkey[0] = (select attnum from pg_attribute where attrelid = 'public.crm_sla_breaches'::regclass and attname = 'client_id')
     and i.indkey[1] = (select attnum from pg_attribute where attrelid = 'public.crm_sla_breaches'::regclass and attname = 'detected_at')
     and i.indpred is null and i.indisvalid
   limit 1;
  if v_other is not null then
    raise notice '248: an equivalent index already exists (%), crm_sla_breaches_client_idx not created', v_other;
  else
    create index if not exists crm_sla_breaches_client_idx on public.crm_sla_breaches (client_id, detected_at);
    -- The marker the rollback reads: it drops only an index this migration created
    comment on index public.crm_sla_breaches_client_idx is
      '248: EXISTS by client in crm_state_as_of (sla_breach_open). Rollback 248r drops it only while this comment is unchanged.';
  end if;
end $$;

-- ------------------------------------------------------------ 2) P1-B + P1-C: crm_rq_from
-- Identical to the original except the two snapshot branches (the last 'when p_timed' and 'else'). Same attributes:
-- LANGUAGE sql IMMUTABLE, invoker, no SET.
create or replace function public.crm_rq_from(p_source text, p_state text, p_timed boolean, p_bucket text)
 returns text
 language sql
 immutable
as $function$
  select case
    when p_source = 'events' then
      'public.crm_event_facts r'
      || ' left join public.crm_stages gs on gs.id = r.to_stage_id'
      || ' left join public.clients cl on cl.id = r.client_id'
      || ' where not r.is_void'
      || ' and ' || '%DATECOL%' || ' between $2 and $3'
    when p_state = 'current' then
      '(select public.baghdad_today() as snapshot_date, s.* from public.crm_state_as_of(null) s) r where true'
    when p_state = 'run' then
      'public.crm_snapshot_rows r where r.run_id = $5'
    when p_timed then
      'public.v_crm_snapshot_current r where r.snapshot_date between $2 and $3'
      || case p_bucket
           when 'week' then ' and r.snapshot_date in (select max(x.snapshot_date) from public.crm_snapshot_runs x'
                            || ' where x.is_current and x.snapshot_date between $2 and $3'
                            || ' group by public.crm_week_start(x.snapshot_date))'
           when 'month' then ' and r.snapshot_date in (select max(x.snapshot_date) from public.crm_snapshot_runs x'
                            || ' where x.is_current and x.snapshot_date between $2 and $3'
                            || ' group by date_trunc(''month'', x.snapshot_date))'
           else '' end
    else
      'public.v_crm_snapshot_current r where r.snapshot_date = (select coalesce($4, max(x.snapshot_date))'
      || ' from public.crm_snapshot_runs x where x.is_current and x.snapshot_date <= $3)'
  end;
$function$;

-- ------------------------------------------------------------ 3) Post-check: the attributes and permissions did not change
do $$
declare p record;
begin
  select prosecdef, provolatile, proconfig, proparallel, procost, prolang, proisstrict, proleakproof,
         coalesce(proacl::text, '') || '|' || proowner::regrole::text acl_owner, pg_get_function_result(oid) res
    into p from pg_proc where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure;
  if p.prosecdef or p.provolatile <> 'i' or p.proconfig is not null or p.proparallel <> 'u' or p.procost <> 100
     or p.proisstrict or p.proleakproof
     or p.prolang <> (select oid from pg_language where lanname = 'sql') or p.res <> 'text' then
    raise exception '248: the attributes of crm_rq_from changed unexpectedly: %', row_to_json(p);
  end if;
  if p.acl_owner is distinct from current_setting('tilal248.acl_before', true) then
    raise exception '248: the permissions/owner of crm_rq_from changed: before % after %',
      current_setting('tilal248.acl_before', true), p.acl_owner;
  end if;
end $$;

commit;

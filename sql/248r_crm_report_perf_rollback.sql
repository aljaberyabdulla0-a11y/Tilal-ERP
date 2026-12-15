-- ============================================================
-- 248r: rollback for 248 (crm_report_query performance P1)
--
-- What it restores, and nothing else:
--   1) crm_rq_from: the original definition verbatim, as it was on production 2026-12-09 (pg_get_functiondef).
--      Its prosrc md5 = de04b5fe135cce3f0347496d3bab8cdb, checked after restoring.
--      CREATE OR REPLACE keeps the permissions and the owner. The attributes (sql, IMMUTABLE, invoker, no SET) match the original.
--   2) crm_sla_breaches_client_idx: dropped only if 248 created it. It must carry 248's comment and be on
--      (client_id, detected_at). Any other index, earlier or with a changed comment, is left untouched.
--
-- Refuses if crm_rq_from on the database is neither 248 nor the original (a later change must not be overwritten).
-- Re-running is safe. One transaction.
-- ============================================================

do $$
declare v_md5 text;
begin
  select md5(replace(prosrc, E'\r', '')) into v_md5 from pg_proc
   where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure;
  if v_md5 not in ('de04b5fe135cce3f0347496d3bab8cdb',   -- the original (already rolled back)
                   'c6a06f633f6787a6b59439fface43311') then -- 248
    raise exception '248r: crm_rq_from on the database is neither 248 nor the original (md5 %) — rollback refused', v_md5;
  end if;
  perform set_config('tilal248.acl_before',
    (select coalesce(proacl::text, '') || '|' || proowner::regrole::text from pg_proc
      where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure), true);
end $$;

-- ------------------------------------------------------------ 1) The original crm_rq_from, verbatim
CREATE OR REPLACE FUNCTION public.crm_rq_from(p_source text, p_state text, p_timed boolean, p_bucket text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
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
           when 'week' then ' and r.snapshot_date = (select max(x.snapshot_date) from public.crm_snapshot_runs x'
                            || ' where x.is_current and x.snapshot_date between $2 and $3'
                            || ' and public.crm_week_start(x.snapshot_date) = public.crm_week_start(r.snapshot_date))'
           when 'month' then ' and r.snapshot_date = (select max(x.snapshot_date) from public.crm_snapshot_runs x'
                            || ' where x.is_current and x.snapshot_date between $2 and $3'
                            || ' and date_trunc(''month'', x.snapshot_date) = date_trunc(''month'', r.snapshot_date))'
           else '' end
    else
      'public.v_crm_snapshot_current r where r.snapshot_date = coalesce($4,'
      || ' (select max(x.snapshot_date) from public.crm_snapshot_runs x where x.is_current and x.snapshot_date <= $3))'
  end;
$function$;

-- ------------------------------------------------------------ 2) The index, only if 248 created it
do $$
declare v_comment text; v_def text;
begin
  if to_regclass('public.crm_sla_breaches_client_idx') is null then
    return;
  end if;
  select obj_description('public.crm_sla_breaches_client_idx'::regclass, 'pg_class'),
         pg_get_indexdef('public.crm_sla_breaches_client_idx'::regclass)
    into v_comment, v_def;
  if v_comment like '248:%' and v_def like '%ON public.crm_sla_breaches USING btree (client_id, detected_at)' then
    drop index public.crm_sla_breaches_client_idx;
  else
    raise notice '248r: crm_sla_breaches_client_idx left in place — not created by 248 (comment: %, definition: %)', v_comment, v_def;
  end if;
end $$;

-- ------------------------------------------------------------ 3) Verify
do $$
declare p record;
begin
  select md5(replace(prosrc, E'\r', '')) m, prosecdef, provolatile, proconfig, proparallel, procost, proisstrict,
         coalesce(proacl::text, '') || '|' || proowner::regrole::text acl_owner
    into p from pg_proc where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure;
  if p.m <> 'de04b5fe135cce3f0347496d3bab8cdb' then
    raise exception '248r: the restored crm_rq_from is not the original verbatim (md5 %)', p.m;
  end if;
  if p.prosecdef or p.provolatile <> 'i' or p.proconfig is not null or p.proparallel <> 'u' or p.procost <> 100 or p.proisstrict then
    raise exception '248r: the attributes of crm_rq_from differ from the original: %', row_to_json(p);
  end if;
  if p.acl_owner is distinct from current_setting('tilal248.acl_before', true) then
    raise exception '248r: the permissions/owner of crm_rq_from changed: before % after %',
      current_setting('tilal248.acl_before', true), p.acl_owner;
  end if;
end $$;

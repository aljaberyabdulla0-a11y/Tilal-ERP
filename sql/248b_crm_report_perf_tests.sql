-- ============================================================
-- 248b: tests for 248, results identical before and after, and permissions unchanged
--
-- Runs as postgres. Every user query runs under `set local role authenticated` with a user's request.jwt.claims,
-- so RLS really applies, not under postgres/service_role. Three identities: admin, supervisor (project P1),
-- employee (E1).
--
-- Method: a single transaction, always ended by an exception (ROLLBACK_OK … or FAILED …), so nothing persists:
--   pass 1 (after 248)        each case × each identity × week_start_dow values ⇒ results R_new
--   pass 2 (before 248, within the same transaction): the original crm_rq_from verbatim (md5 de04b5fe…) + the index
--          dropped ⇒ R_old
--   R_new = R_old for every key (rows, dims, values, order), plus RLS and coverage checks.
-- Identities and data: sql/isolated/seed_248.sql (the ids below are the seed's).
-- To run on production after applying (owner approval only): replace the ids in «Identities» with real accounts.
-- It changes crm_rq_from/the index inside a transaction that it rolls back, so run it at a quiet time.
-- ============================================================
do $t$
declare
  -- Identities
  A  uuid := '0a000000-0000-4000-8000-000000000001';   -- admin
  US uuid := '0a000000-0000-4000-8000-000000000002';   -- supervisor (user)
  UE uuid := '0a000000-0000-4000-8000-000000000003';   -- employee (user)
  SE uuid := '0c000000-0000-4000-8000-000000000001';   -- supervisor's employee record
  E1 uuid := '0c000000-0000-4000-8000-000000000002';   -- employee's employee record
  P1 uuid := '0b000000-0000-4000-8000-000000000001';

  roles uuid[] := array[A, US, UE];
  rnames text[] := array['admin', 'supervisor', 'employee'];
  dows int[] := array[6, 0, 1, 5];                    -- 6 = the production value; the rest are weekly variants
  td date := public.baghdad_today();
  ts_fixed timestamptz := now() - interval '10 days';

  exec_m text[] := array['REVENUE','RESERVATIONS','WON_DEALS','OPEN_LEADS','WIN_RATE_COMMERCIAL','NEW_LEADS','TOTAL_ACTIVITIES',
                         'AVG_DEAL_VALUE','AVG_SALES_CYCLE','COMMERCIAL_LOST_DEALS','WEIGHTED_PIPELINE'];
  st_m text[];
  ev_m text[] := array['NEW_LEADS','WON_DEALS','REVENUE','TOTAL_ACTIVITIES','RESERVATIONS','WIN_RATE_COMMERCIAL'];
  cases jsonb;
  c jsonb; r jsonb; k text;
  res jsonb; newres jsonb; oldres jsonb;
  pass int; w int; ri int;
  fails text[] := '{}';
  n_keys int := 0; n_rows int := 0; n_nonempty int := 0;
  v_md5 text; v_def text; v_cmt text; v_acl text;
  orig_fn constant text := $orig$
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
$orig$;
begin
  select array_agg(code order by sort_order) into st_m from public.crm_metrics where source = 'state' and is_active;

  -- ---------------------------------------------------------- T1: 248's structure in place
  select md5(replace(prosrc, E'\r', '')), coalesce(proacl::text, '') || '|' || proowner::regrole::text into v_md5, v_acl
    from pg_proc where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure;
  if v_md5 <> 'c6a06f633f6787a6b59439fface43311' then fails := fails || ('T1.1 crm_rq_from is not 248 (md5 ' || v_md5 || ')'); end if;
  if exists (select 1 from pg_proc where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure
              and (prosecdef or provolatile <> 'i' or proconfig is not null)) then
    fails := fails || 'T1.2 the attributes of crm_rq_from changed'::text;
  end if;
  if not has_function_privilege('authenticated', 'public.crm_rq_from(text,text,boolean,text)', 'execute')
     or has_function_privilege('anon', 'public.crm_rq_from(text,text,boolean,text)', 'execute') then
    fails := fails || 'T1.3 the permissions on crm_rq_from changed'::text;
  end if;
  if to_regclass('public.crm_sla_breaches_client_idx') is null then
    fails := fails || 'T1.4 crm_sla_breaches_client_idx is missing'::text;
  else
    v_def := pg_get_indexdef('public.crm_sla_breaches_client_idx'::regclass);
    v_cmt := obj_description('public.crm_sla_breaches_client_idx'::regclass, 'pg_class');
    if v_def not like '%ON public.crm_sla_breaches USING btree (client_id, detected_at)' or v_cmt not like '248:%' then
      fails := fails || ('T1.5 unexpected index definition/comment: ' || v_def)::text;
    end if;
  end if;
  if exists (select 1 from pg_class where relname in ('clients','opportunities','reservations','crm_sla_breaches','crm_event_facts',
                                                       'crm_snapshot_rows','crm_snapshot_runs','crm_stages','crm_metrics')
                                        and relnamespace = 'public'::regnamespace and not relrowsecurity) then
    fails := fails || 'T1.6 RLS is off on a reporting table'::text;
  end if;

  -- ---------------------------------------------------------- The cases (dates relative to today; "w" = also run with each week_start_dow)
  cases := jsonb_build_array(
    jsonb_build_object('n','c01_current_kpi',          'm',exec_m,'g','[]'::jsonb,         'f',td-8,  't',td,   's','current'),
    jsonb_build_object('n','c02_current_by_employee',  'm',st_m,  'g','["employee"]'::jsonb,'f',td-8,  't',td,   's','current'),
    jsonb_build_object('n','c03_prev_kpi_snapshot',    'm',exec_m,'g','[]'::jsonb,         'f',td-40, 't',td-32,'s','snapshot'),
    jsonb_build_object('n','c04_prev_by_employee',     'm',st_m,  'g','["employee"]'::jsonb,'f',td-40, 't',td-32,'s','snapshot'),
    jsonb_build_object('n','c05_snapshot_to_gap_day',  'm',st_m,  'g','["project"]'::jsonb, 'f',td-60, 't',td-6, 's','snapshot'),
    jsonb_build_object('n','c06_snapshot_explicit',    'm',st_m,  'g','["project"]'::jsonb, 'f',td-60, 't',td-30,'s','snapshot','sd',td-45),
    jsonb_build_object('n','c07_snapshot_explicit_gap','m',st_m,  'g','[]'::jsonb,         'f',td-60, 't',td-30,'s','snapshot','sd',td-6),
    jsonb_build_object('n','c08_snapshot_no_runs',     'm',st_m,  'g','[]'::jsonb,         'f',td-400,'t',td-300,'s','snapshot'),
    jsonb_build_object('n','c09_day_30',               'm',st_m,  'g','["day"]'::jsonb,     'f',td-30, 't',td-1, 's','snapshot'),
    jsonb_build_object('n','c10_week_7',               'm',st_m,  'g','["week"]'::jsonb,    'f',td-7,  't',td-1, 's','snapshot','w',true),
    jsonb_build_object('n','c11_week_30',              'm',st_m,  'g','["week"]'::jsonb,    'f',td-30, 't',td-1, 's','snapshot','w',true),
    jsonb_build_object('n','c12_week_30_by_owner',     'm',array['OPEN_LEADS','WEIGHTED_PIPELINE','SLA_BREACH_OPEN'],
                                                               'g','["week","owner"]'::jsonb,'f',td-30,'t',td-1, 's','snapshot','w',true),
    jsonb_build_object('n','c13_week_partial_gaps',    'm',st_m,  'g','["week"]'::jsonb,    'f',td-12, 't',td-3, 's','snapshot','w',true),
    jsonb_build_object('n','c14_week_one_day',         'm',st_m,  'g','["week"]'::jsonb,    'f',td-1,  't',td-1, 's','snapshot'),
    jsonb_build_object('n','c15_month_120',            'm',st_m,  'g','["month"]'::jsonb,   'f',td-120,'t',td-1, 's','snapshot'),
    jsonb_build_object('n','c16_month_by_project',     'm',st_m,  'g','["month","project"]'::jsonb,'f',td-75,'t',td-1,'s','snapshot'),
    jsonb_build_object('n','c17_mixed_week',           'm',exec_m,'g','["week"]'::jsonb,    'f',td-30, 't',td-1, 's','snapshot','w',true),
    jsonb_build_object('n','c18_empty_week_2020',      'm',st_m,  'g','["week"]'::jsonb,    'f','2020-01-01','t','2020-03-31','s','snapshot'),
    jsonb_build_object('n','c19_empty_month_2020',     'm',st_m,  'g','["month"]'::jsonb,   'f','2020-01-01','t','2020-03-31','s','snapshot'),
    jsonb_build_object('n','c20_week_filter_project',  'm',st_m,  'g','["week"]'::jsonb,    'f',td-30, 't',td-1, 's','snapshot','flt',jsonb_build_object('project',jsonb_build_array(P1))),
    jsonb_build_object('n','c21_snapshot_filter_none', 'm',st_m,  'g','["employee"]'::jsonb,'f',td-40, 't',td-32,'s','snapshot','flt','{"employee":["__none__"]}'::jsonb),
    jsonb_build_object('n','c22_events_week',          'm',ev_m,  'g','["week"]'::jsonb,    'f',td-30, 't',td,   's','snapshot','w',true),
    jsonb_build_object('n','c23_current_week',         'm',exec_m,'g','["week"]'::jsonb,    'f',td-6,  't',td,   's','current')
  );

  -- ---------------------------------------------------------- Two passes: after 248 (1), then before it (2)
  for pass in 1 .. 2 loop
    if pass = 2 then
      execute orig_fn;
      select md5(replace(prosrc, E'\r', '')) into v_md5 from pg_proc where oid = 'public.crm_rq_from(text,text,boolean,text)'::regprocedure;
      if v_md5 <> 'de04b5fe135cce3f0347496d3bab8cdb' then
        raise exception 'FAILED | the original text in the test is not verbatim (md5 %)', v_md5;
      end if;
      drop index if exists public.crm_sla_breaches_client_idx;
    end if;
    res := '{}';
    for w in 1 .. array_length(dows, 1) loop
      update public.crm_settings set value = to_jsonb(dows[w]) where key = 'week_start_dow';
      for ri in 1 .. 3 loop
        perform set_config('request.jwt.claims', json_build_object('sub', roles[ri], 'role', 'authenticated')::text, true);
        set local role authenticated;
        for c in select value from jsonb_array_elements(cases) loop
          continue when w > 1 and not coalesce((c ->> 'w')::boolean, false);
          select coalesce(jsonb_agg(jsonb_build_array(q.dims, q.metrics) order by q.n), '[]'::jsonb) into r
            from public.crm_report_query(
                   array(select jsonb_array_elements_text(c -> 'm')), array(select jsonb_array_elements_text(c -> 'g')),
                   (c ->> 'f')::date, (c ->> 't')::date, coalesce(c -> 'flt', '{}'::jsonb), 'event', c ->> 's',
                   (c ->> 'sd')::date) with ordinality q(dims, metrics, n);
          res := res || jsonb_build_object(rnames[ri] || '|dow' || dows[w] || '|' || (c ->> 'n'), r);
        end loop;
        -- crm_state_as_of in full (SLA, reservations, …) at the current moment and at a fixed earlier moment
        if w = 1 then
          select jsonb_build_object('rows', count(*), 'md5', md5(coalesce(string_agg(s::text, '|' order by s.client_id, s.opportunity_id nulls first), '')))
            into r from public.crm_state_as_of(null) s;
          res := res || jsonb_build_object(rnames[ri] || '|state_as_of|null', r);
          select jsonb_build_object('rows', count(*), 'md5', md5(coalesce(string_agg(s::text, '|' order by s.client_id, s.opportunity_id nulls first), '')))
            into r from public.crm_state_as_of(ts_fixed) s;
          res := res || jsonb_build_object(rnames[ri] || '|state_as_of|fixed', r);
        end if;
        reset role;
      end loop;
    end loop;
    perform set_config('request.jwt.claims', '', true);
    update public.crm_settings set value = '6' where key = 'week_start_dow';
    if pass = 1 then newres := res; else oldres := res; end if;
  end loop;

  -- ---------------------------------------------------------- T2: full equality, key by key
  for k in select jsonb_object_keys(oldres) union select jsonb_object_keys(newres) loop
    n_keys := n_keys + 1;
    if (newres -> k) is distinct from (oldres -> k) then
      fails := fails || ('T2 difference in ' || k || ': new=' || left(coalesce((newres -> k)::text, 'null'), 160)
                         || ' old=' || left(coalesce((oldres -> k)::text, 'null'), 160));
    end if;
    if jsonb_typeof(newres -> k) = 'array' then
      n_rows := n_rows + jsonb_array_length(newres -> k);
      if jsonb_array_length(newres -> k) > 0 then n_nonempty := n_nonempty + 1; end if;
    end if;
  end loop;

  -- ---------------------------------------------------------- T3: coverage (the cases really carry data and the cases are distinguishable)
  if jsonb_array_length(newres -> 'admin|dow6|c11_week_30') < 4 then fails := fails || 'T3.1 week_30 has fewer than 4 weeks'::text; end if;
  if jsonb_array_length(newres -> 'admin|dow6|c15_month_120') < 4 then fails := fails || 'T3.2 month_120 has fewer than 4 months'::text; end if;
  if jsonb_array_length(newres -> 'admin|dow6|c03_prev_kpi_snapshot') <> 1 then fails := fails || 'T3.3 previous period is empty'::text; end if;
  if newres -> 'admin|dow6|c07_snapshot_explicit_gap' <> '[]'::jsonb
     or newres -> 'admin|dow6|c08_snapshot_no_runs' <> '[]'::jsonb
     or newres -> 'admin|dow6|c18_empty_week_2020' <> '[]'::jsonb
     or newres -> 'admin|dow6|c19_empty_month_2020' <> '[]'::jsonb then
    fails := fails || 'T3.4 a no-data case returned rows'::text;
  end if;
  if newres -> 'admin|dow6|c11_week_30' = newres -> 'admin|dow0|c11_week_30'
     or newres -> 'admin|dow0|c11_week_30' = newres -> 'admin|dow1|c11_week_30' then
    fails := fails || 'T3.5 changing week_start_dow did not change the weekly buckets (the case is not covering)'::text;
  end if;
  if (newres -> 'admin|dow6|c05_snapshot_to_gap_day') = (newres -> 'admin|dow6|c03_prev_kpi_snapshot') then
    fails := fails || 'T3.6 gap-day case is not distinguishable'::text;
  end if;
  if not exists (select 1 from public.crm_snapshot_runs where not is_current)
     or not exists (select 1 from public.crm_sla_breaches where detected_at > now())
     or not exists (select 1 from public.crm_sla_breaches where resolved_at > now())
     or not exists (select 1 from public.crm_sla_breaches where resolved_at is null and detected_at <= now()) then
    fails := fails || 'T3.7 the data lacks the required edge cases (superseded runs / SLA)'::text;
  end if;

  -- ---------------------------------------------------------- T4: permissions, each identity sees only what it is allowed (after 248)
  -- Employee: every employee group in the snapshot belongs to them alone
  if exists (select 1 from jsonb_array_elements(newres -> 'employee|dow6|c04_prev_by_employee') e
              where (e -> 0 ->> 'employee') is distinct from E1::text) then
    fails := fails || 'T4.1 employee sees another person''s state in the snapshot'::text;
  end if;
  -- Supervisor: only themselves and their team (S, E1)
  if exists (select 1 from jsonb_array_elements(newres -> 'supervisor|dow6|c04_prev_by_employee') e
              where (e -> 0 ->> 'employee') not in (SE::text, E1::text) or (e -> 0 ->> 'employee') is null) then
    fails := fails || 'T4.2 supervisor sees state outside their team in the snapshot'::text;
  end if;
  if exists (select 1 from jsonb_array_elements(newres -> 'supervisor|dow6|c12_week_30_by_owner') e
              where (e -> 0 ->> 'owner') not in (SE::text, E1::text) or (e -> 0 ->> 'owner') is null)
     or exists (select 1 from jsonb_array_elements(newres -> 'employee|dow6|c12_week_30_by_owner') e
              where (e -> 0 ->> 'owner') is distinct from E1::text) then
    fails := fails || 'T4.3 the weekly series exposes another person''s state'::text;
  end if;
  -- Admin sees more than the supervisor, who sees more than the employee (RLS really applies)
  if not ((newres -> 'admin|dow6|c03_prev_kpi_snapshot' -> 0 -> 1 ->> 'OPEN_LEADS')::int
          > (newres -> 'supervisor|dow6|c03_prev_kpi_snapshot' -> 0 -> 1 ->> 'OPEN_LEADS')::int
          and (newres -> 'supervisor|dow6|c03_prev_kpi_snapshot' -> 0 -> 1 ->> 'OPEN_LEADS')::int
          > (newres -> 'employee|dow6|c03_prev_kpi_snapshot' -> 0 -> 1 ->> 'OPEN_LEADS')::int) then
    fails := fails || 'T4.4 the visibility order admin > supervisor > employee does not hold'::text;
  end if;
  if (newres -> 'admin|state_as_of|null' ->> 'rows')::int <= (newres -> 'employee|state_as_of|null' ->> 'rows')::int then
    fails := fails || 'T4.5 current state: the employee sees as much as the admin'::text;
  end if;
  -- Employee, current state: no card outside what is allowed (cards they own; computed as postgres before switching)
  declare allowed uuid[]; seen uuid[];
  begin
    select array_agg(id) into allowed from public.clients where owner_id = E1 and deleted_at is null;
    perform set_config('request.jwt.claims', json_build_object('sub', UE, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select array_agg(distinct s.client_id) into seen from public.crm_state_as_of(null) s;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    if seen is null or not (seen <@ allowed) then
      fails := fails || ('T4.6 the employee''s current state includes cards outside their ownership: '
                         || coalesce(cardinality(seen), 0) || ' seen / ' || coalesce(cardinality(allowed), 0) || ' allowed');
    end if;
  end;

  -- ---------------------------------------------------------- T5: SLA, sla_breach_open matches a direct calculation (after 248, admin)
  perform set_config('request.jwt.claims', json_build_object('sub', A, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into ri from (
    select s.client_id, bool_or(s.sla_breach_open) f from public.crm_state_as_of(null) s group by 1
    except
    select cl.id, exists (select 1 from public.crm_sla_breaches b where b.client_id = cl.id and b.detected_at <= now()
                                                                  and (b.resolved_at is null or b.resolved_at > now()))
      from public.clients cl where cl.deleted_at is null and cl.created_at <= now()) d;
  if ri > 0 then fails := fails || ('T5.1 sla_breach_open differs from the direct calculation in ' || ri || ' cards'); end if;
  if not exists (select 1 from public.crm_state_as_of(null) s where s.sla_breach_open)
     or not exists (select 1 from public.crm_state_as_of(null) s where not s.sla_breach_open) then
    fails := fails || 'T5.2 the data does not exercise both values of sla_breach_open'::text;
  end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);

  if cardinality(fails) > 0 then
    raise exception 'FAILED | % | %', cardinality(fails), array_to_string(fails[1:12], ' ;; ');
  end if;
  raise exception 'ROLLBACK_OK | 248b: % keys identical before/after (% non-empty, % rows) — 3 identities, week_start_dow %, RLS + SLA + coverage',
    n_keys, n_nonempty, n_rows, dows;
end $t$;

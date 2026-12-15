-- ============================================================
-- Synthetic data for 248 (no real data). Deterministic: no random(), every value comes from the row index.
-- The size multiplier: set tilal248.scale = N before loading (default 1 ⇒ 160 clients, ~127 snapshot days);
-- or set tilal248.clients = N directly (the correctness run uses 48: the original weekly path is O(rows × runs)).
--
-- Identities:
--   admin      user 0a…01 (profile admin)
--   supervisor user 0a…02 = employee S (0c…01), supervisor of project P1 (0b…01)
--   employee   user 0a…03 = employee E1 (0c…02) in P1
--   employee2  user 0a…04 = employee E2 (0c…03) in P2. E3 (0c…04) in P2 without an account
-- Deliberate edge cases:
--   • gaps in the snapshot days (d % 11 = 5), and superseded runs (is_current = false) with different values on the
--     same date
--   • an owner that changes over time (i % 8 = 0 moves between E1 and E2), ownerless rows, deleted cards
--   • SLA breaches: open, resolved, resolved in the future, detected in the future (not yet valid), without a client
--   • an opportunity owned by someone other than the card owner (i % 10 = 0), and a second deleted opportunity
-- ============================================================
do $seed$
declare
  sc int := greatest(1, coalesce(nullif(current_setting('tilal248.scale', true), '')::int, 1));
  n int := coalesce(nullif(current_setting('tilal248.clients', true), '')::int, 160 * sc);  -- tilal248.clients overrides (≥ 41 for the edge cases)
  days int := 140;
  today date := public.baghdad_today();
  A uuid := '0a000000-0000-4000-8000-000000000001';
  US uuid := '0a000000-0000-4000-8000-000000000002';
  UE uuid := '0a000000-0000-4000-8000-000000000003';
  UE2 uuid := '0a000000-0000-4000-8000-000000000004';
  P1 uuid := '0b000000-0000-4000-8000-000000000001';
  P2 uuid := '0b000000-0000-4000-8000-000000000002';
  S uuid := '0c000000-0000-4000-8000-000000000001';
  E1 uuid := '0c000000-0000-4000-8000-000000000002';
  E2 uuid := '0c000000-0000-4000-8000-000000000003';
  E3 uuid := '0c000000-0000-4000-8000-000000000004';
begin
  insert into auth.users (id) values (A), (US), (UE), (UE2);
  insert into public.profiles (id, email, role, role_code) values
    (A, 'admin@test', 'admin', 'admin'), (US, 'sup@test', 'supervisor', 'supervisor'),
    (UE, 'emp@test', 'employee', 'employee'), (UE2, 'emp2@test', 'employee', 'employee');
  insert into public.employees (id, user_id, full_name, employee_code, status, project_id) values
    (S, US, 'مشرف وهمي', 'T248-S', 'active', P1), (E1, UE, 'موظف وهمي ١', 'T248-E1', 'active', P1),
    (E2, UE2, 'موظف وهمي ٢', 'T248-E2', 'active', P2), (E3, null, 'موظف وهمي ٣', 'T248-E3', 'active', P2);
  insert into public.projects (id, name, supervisor_id) values (P1, 'مشروع وهمي ١', S), (P2, 'مشروع وهمي ٢', null);

  -- ---------------------------------------------------------- Clients
  create temp table t248_c on commit drop as
  select i,
         md5('c' || i)::uuid as id,
         case i % 6 when 0 then S when 1 then E1 when 2 then E1 when 3 then E2 when 4 then E3 end as owner_id,
         now() - make_interval(days => (i * 37) % 150, hours => i % 24) as created_at
    from generate_series(1, n) i;

  insert into public.clients (id, created_at, name, stage, owner_id, project_id, follow_up_date, last_contact_at,
                              lead_score, lead_temperature, qualified_at, deleted_at, area, payment_method, purchase_purpose)
  select c.id, c.created_at, 'عميل وهمي ' || c.i,
         (array['ليد','اتصال','زيارة','مناقشة العرض','حجز','بيع','فشل البيع','غير مؤهّل','تعذّر الوصول'])[1 + c.i % 9],
         c.owner_id,
         case when c.owner_id in (S, E1) then P1 when c.owner_id in (E2, E3) then P2 when c.i % 2 = 0 then P1 else P2 end,
         today + (c.i % 11 - 5),
         case when c.i % 7 = 0 then null else now() - make_interval(days => c.i % 40) end,
         (c.i * 13) % 100,
         (array['ساخن','دافئ','بارد'])[1 + c.i % 3],
         case when c.i % 4 = 1 then c.created_at + interval '2 days' end,
         case when c.i % 41 = 0 then now() - interval '1 day' end,
         (array['المنصور','الكرادة','زيونة'])[1 + c.i % 3],
         (array['نقد','تقسيط'])[1 + c.i % 2],
         (array['سكن','استثمار'])[1 + c.i % 2]
    from t248_c c;

  -- ---------------------------------------------------------- Opportunities (a quarter of clients have none; every ninth has a second, deleted one)
  insert into public.opportunities (id, created_at, client_id, owner_id, project_id, stage_id, probability, expected_value,
                                    next_action_date, won_value, deleted_at)
  select md5('o' || c.i)::uuid, c.created_at + interval '1 day', c.id,
         case when c.i % 10 = 0 then E2 else c.owner_id end,
         case when c.owner_id in (S, E1) then P1 else P2 end,
         ('5a000000-0000-4000-8000-00000000000' || (1 + (c.i * 7) % 9))::uuid,
         case when c.i % 5 = 0 then null else (c.i * 11) % 100 end,
         ((c.i % 20) + 1) * 10000,
         case when c.i % 3 = 0 then today + (c.i % 9 - 4) end,
         case when (c.i * 7) % 9 = 5 then ((c.i % 20) + 1) * 9000 end,
         null
    from t248_c c where c.i % 4 <> 0;
  insert into public.opportunities (id, created_at, client_id, owner_id, stage_id, expected_value, deleted_at)
  select md5('o2-' || c.i)::uuid, c.created_at + interval '3 days', c.id, c.owner_id,
         '5a000000-0000-4000-8000-000000000003', 50000,
         case when c.i % 18 = 0 then now() - interval '2 days' end
    from t248_c c where c.i % 9 = 0;

  -- ---------------------------------------------------------- Reservations (active with and without an opportunity, plus cancelled)
  insert into public.reservations (client_id, unit_id, status, opportunity_id)
  select c.id, md5('u' || c.i)::uuid, case when c.i % 26 = 0 then 'ملغي' else 'حجز' end,
         case when c.i % 2 = 0 then md5('o' || c.i)::uuid end
    from t248_c c where c.i % 13 = 0 and c.i % 4 <> 0;

  -- ---------------------------------------------------------- SLA breaches: open/resolved/resolved in the future/detected in the future/no client
  insert into public.crm_sla_breaches (rule_code, entity_type, entity_id, client_id, owner_id, severity, due_at, detected_at, resolved_at)
  select (array['first_contact','followup_overdue','stage_stuck'])[1 + c.i % 3], 'client', md5('e' || c.i || '-' || k)::uuid,
         c.id, c.owner_id, 'عادية',
         now() - make_interval(days => (c.i + k) % 20 + 1),
         case when c.i % 15 = 0 and k = 1 then now() + interval '2 days'           -- detected in the future: not counted now
              else now() - make_interval(days => (c.i + k) % 20) end,
         case when (c.i + k) % 4 = 0 then null                                    -- open
              when (c.i + k) % 4 = 1 then now() - make_interval(days => (c.i + k) % 5)  -- resolved
              when (c.i + k) % 4 = 2 then now() + interval '1 day'               -- resolved in the future: still open now
              else null end
    from t248_c c cross join generate_series(1, 2) k
   where c.i % 3 = 0 or (c.i % 5 = 0 and k = 1);
  insert into public.crm_sla_breaches (rule_code, entity_type, entity_id, client_id, severity, due_at, detected_at)
  select 'orphan', 'opportunity', md5('orphan' || g)::uuid, null, 'عادية', now() - interval '3 days', now() - interval '2 days'
    from generate_series(1, 20) g;

  -- ---------------------------------------------------------- Event facts (for the events part of full calls)
  insert into public.crm_event_facts (source_table, source_id, event_type, event_at, event_date, client_id, opportunity_id,
                                      project_id, employee_id, owner_id, team_id, counts_as_contact, to_stage_type, value,
                                      cycle_days, lead_created_date, is_void)
  select 'clients', md5('ev-l' || c.i)::uuid, 'lead_created', c.created_at, public.crm_bgd_date(c.created_at), c.id, null::uuid,
         case when c.owner_id in (S, E1) then P1 else P2 end, c.owner_id, c.owner_id,
         case when c.owner_id in (S, E1) then P1 when c.owner_id in (E2, E3) then P2 end,
         false, null::text, null::numeric, null::int, public.crm_bgd_date(c.created_at), false
    from t248_c c
  union all
  select 'client_activities', md5('ev-a' || c.i || '-' || k)::uuid, 'activity', now() - make_interval(days => (c.i * k) % 60),
         public.crm_bgd_date(now() - make_interval(days => (c.i * k) % 60)), c.id, null,
         case when c.owner_id in (S, E1) then P1 else P2 end, c.owner_id, c.owner_id,
         case when c.owner_id in (S, E1) then P1 when c.owner_id in (E2, E3) then P2 end,
         k % 3 <> 0, null, null, null, null, (c.i + k) % 23 = 0
    from t248_c c cross join generate_series(1, 4) k
  union all
  select 'opportunities', md5('ev-s' || c.i)::uuid, 'stage_change', now() - make_interval(days => c.i % 50),
         public.crm_bgd_date(now() - make_interval(days => c.i % 50)), c.id, md5('o' || c.i)::uuid,
         case when c.owner_id in (S, E1) then P1 else P2 end, c.owner_id, c.owner_id,
         case when c.owner_id in (S, E1) then P1 when c.owner_id in (E2, E3) then P2 end,
         false, case when c.i % 2 = 0 then 'won' else 'lost' end, ((c.i % 20) + 1) * 9000, c.i % 90, null, false
    from t248_c c where c.i % 4 <> 0 and c.i % 6 in (1, 2)
  union all
  select 'reservations', md5('ev-r' || c.i)::uuid, 'reservation', now() - make_interval(days => c.i % 45),
         public.crm_bgd_date(now() - make_interval(days => c.i % 45)), c.id, null,
         case when c.owner_id in (S, E1) then P1 else P2 end, c.owner_id, c.owner_id,
         case when c.owner_id in (S, E1) then P1 when c.owner_id in (E2, E3) then P2 end,
         false, null, null, null, null, false
    from t248_c c where c.i % 7 = 3;

  -- ---------------------------------------------------------- Snapshot runs: gaps + superseded runs with different values
  create temp table t248_r on commit drop as
  select d, today - 1 - d as sdate, md5('run' || d)::uuid as id, true as cur
    from generate_series(0, days - 1) d where d % 11 <> 5
  union all
  select d, today - 1 - d, md5('run-old' || d)::uuid, false
    from generate_series(0, days - 1) d where d % 17 = 0 and d % 11 <> 5
  union all  -- a superseded run on a gap day (no current run that day): only is_current tells them apart
  select d, today - 1 - d, md5('run-orphan' || d)::uuid, false
    from generate_series(0, days - 1) d where d % 11 = 5 and d < 60;

  insert into public.crm_snapshot_runs (id, snapshot_date, as_of, trigger_kind, method, status, is_current)
  select r.id, r.sdate, (r.sdate + 1)::timestamptz, 'backfill', 'reconstructed', 'completed', r.cur from t248_r r;

  -- ---------------------------------------------------------- Snapshot rows: one row per (run, client, opportunity|null), values shift by day
  insert into public.crm_snapshot_rows (run_id, snapshot_date, client_id, opportunity_id, is_primary, owner_id, team_id, project_id,
     stage_id, stage_name, stage_order, stage_type, milestone, lead_open, is_new_lead, is_new_opp, is_qualified, temperature,
     lead_score, score_band, payment_method, purchase_purpose, area, expected_value, probability, weighted_value, won_value,
     lead_created_at, next_action_date, has_next_action, due_today, is_overdue, last_contact_at, days_silent, silence_bucket,
     no_contact_ever, is_neglected, is_dormant, has_active_reservation, sla_breach_open, is_unassigned)
  select r.id, r.sdate, c.id, o.oid,
         o.ord = 1,
         x.own,
         case when x.own in (S, E1) then P1 when x.own in (E2, E3) then P2 end,
         case when c.owner_id in (S, E1) then P1 when c.owner_id in (E2, E3) then P2 when c.i % 2 = 0 then P1 else P2 end,
         ('5a000000-0000-4000-8000-00000000000' || x.st)::uuid,
         'stage' || x.st, x.st,
         case when not r.cur then 'open' when x.st <= 5 then 'open' when x.st = 6 then 'won' when x.st = 7 then 'lost' else 'closed' end,
         (array['lead','contacted','visit','offer','reservation',null,null,null,null])[x.st],
         not r.cur or x.st <= 5 or (c.i + r.d) % 3 = 0,
         r.d = (c.i * 37) % 150, false, (c.i + r.d) % 4 = 1,
         (array['ساخن','دافئ','بارد'])[1 + (c.i + r.d) % 3],
         (c.i * 13 + r.d) % 100,
         case when (c.i * 13 + r.d) % 100 >= 70 then '70+' when (c.i * 13 + r.d) % 100 >= 40 then '40–69' else '<40' end,
         (array['نقد','تقسيط'])[1 + c.i % 2], (array['سكن','استثمار'])[1 + c.i % 2], (array['المنصور','الكرادة','زيونة'])[1 + c.i % 3],
         case when o.oid is not null then ((c.i % 20) + 1) * 10000 end,
         (x.st * 10) % 100,
         case when x.st <= 5 and o.oid is not null then ((c.i % 20) + 1) * 10000 * ((x.st * 10) % 100) / 100.0 else 0 end,
         case when x.st = 6 then ((c.i % 20) + 1) * 9000 end,
         c.created_at,
         case when (c.i + r.d) % 3 = 0 then r.sdate + ((c.i + r.d) % 7 - 3) end,
         (c.i + r.d) % 3 = 0, (c.i + r.d) % 3 = 0 and (c.i + r.d) % 7 = 3, (c.i + r.d) % 3 = 0 and (c.i + r.d) % 7 < 3,
         case when (c.i + r.d) % 6 <> 0 then (r.sdate - (c.i + r.d) % 35)::timestamptz end,
         case when (c.i + r.d) % 6 <> 0 then (c.i + r.d) % 35 end,
         (array['0–3','4–7','8–14','15–21','22–30','30+','بلا تواصل'])[1 + (c.i + r.d) % 7],
         (c.i + r.d) % 6 = 0, (c.i + r.d) % 5 = 1, (c.i + r.d) % 9 = 1,
         (c.i + r.d) % 13 = 0, (c.i + r.d) % 5 = 0, x.own is null
    from t248_r r
    join t248_c c on c.created_at::date <= r.sdate and (c.i % 41 <> 0 or r.d > 1)
    cross join lateral (
      select null::uuid as oid, 1 as ord where c.i % 4 = 0
      union all select md5('o' || c.i)::uuid, 1 where c.i % 4 <> 0
      union all select md5('o2-' || c.i)::uuid, 2 where c.i % 9 = 0 and c.i % 4 <> 0
    ) o
    cross join lateral (
      select case when c.i % 8 = 0 then (case when r.d % 2 = 0 then E1 else E2 end) else c.owner_id end as own,
             1 + ((c.i * 7 + r.d / 10 + o.ord) % 9) as st
    ) x;
end $seed$;

analyze;

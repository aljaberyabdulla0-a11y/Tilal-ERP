-- ============================================================
-- Isolated environment for 248: a structural copy of the CRM reporting engine from production (no client data at all)
--
-- Source: the live tilal-crm catalog, read-only, 2026-12-09:
--   • The tables the engine reads, with their columns, types, defaults, constraints (PK/UNIQUE/CHECK, no FKs),
--     every index, and RLS policies verbatim (pg_policies).
--   • v_crm_snapshot_current, as on production (security_invoker = true).
--   • The engine functions verbatim (pg_get_functiondef). The runner compares md5(prosrc) of each one with production.
--   • Settings rows (stages, settings, metric definitions). Settings only; no client data.
-- Loaded after clone_base, clone_marketing and clone_projects (they define is_admin, my_scope_employees,
-- can_read_all_crm, …).
-- ⚠️ One stub: crm_loss_class_of_event. On production it depends on crm_lost_sales/crm_loss_class, which 248 does not
--    touch (events path). Here it returns a fixed category so the WIN_RATE/COMMERCIAL_LOST metrics run in full calls.
-- ============================================================

-- ------------------------------------------------------------ Tables
create sequence public.crm_event_facts_id_seq;

create table public.client_assignments (
  id uuid default gen_random_uuid() not null,
  client_id uuid not null,
  from_owner_id uuid,
  to_owner_id uuid,
  from_owner_name text,
  to_owner_name text,
  reason text,
  method text default 'يدوي'::text not null,
  assigned_by uuid,
  assigned_by_name text,
  at timestamp with time zone default now() not null,
  constraint client_assignments_method_check CHECK ((method = ANY (ARRAY['يدوي'::text, 'ترحيل'::text, 'توزيع تلقائي'::text, 'إعادة توزيع'::text, 'تسليم عهدة'::text, 'استيراد'::text]))),
  constraint client_assignments_pkey PRIMARY KEY (id)
);
CREATE INDEX client_assignments_client_idx ON public.client_assignments USING btree (client_id, at DESC);
CREATE INDEX client_assignments_to_idx ON public.client_assignments USING btree (to_owner_id, at DESC);

create table public.crm_event_facts (
  id bigint default nextval('crm_event_facts_id_seq'::regclass) not null,
  source_table text not null,
  source_id uuid not null,
  event_type text not null,
  event_subtype text,
  event_at timestamp with time zone not null,
  event_date date not null,
  client_id uuid,
  opportunity_id uuid,
  project_id uuid,
  unit_id uuid,
  employee_id uuid,
  owner_id uuid,
  team_id uuid,
  source_id_dim uuid,
  campaign_id uuid,
  activity_type text,
  counts_as_contact boolean default false not null,
  direction text,
  result text,
  duration_min integer,
  next_action_date date,
  from_stage_id uuid,
  to_stage_id uuid,
  from_stage text,
  to_stage text,
  to_stage_type text,
  days_in_from numeric,
  value numeric,
  cycle_days numeric,
  lost_reason_id uuid,
  lead_created_date date,
  opp_created_date date,
  is_void boolean default false not null,
  is_backfilled boolean default false not null,
  is_synthetic boolean default false not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone,
  constraint crm_event_facts_type_chk CHECK ((event_type = ANY (ARRAY['activity'::text, 'lead_created'::text, 'lead_returned'::text, 'qualified'::text, 'assignment'::text, 'opportunity_created'::text, 'stage_change'::text, 'reservation'::text, 'sale_completed'::text, 'reservation_cancelled'::text, 'task_completed'::text]))),
  constraint crm_event_facts_pkey PRIMARY KEY (id),
  constraint crm_event_facts_source_uk UNIQUE (source_table, source_id, event_type)
);
CREATE INDEX crm_event_facts_at_idx ON public.crm_event_facts USING btree (event_at DESC) WHERE (NOT is_void);
CREATE INDEX crm_event_facts_campaign_idx ON public.crm_event_facts USING btree (campaign_id) WHERE (campaign_id IS NOT NULL);
CREATE INDEX crm_event_facts_client_idx ON public.crm_event_facts USING btree (client_id, event_at);
CREATE INDEX crm_event_facts_date_idx ON public.crm_event_facts USING btree (event_date, event_type) WHERE (NOT is_void);
CREATE INDEX crm_event_facts_emp_idx ON public.crm_event_facts USING btree (employee_id, event_date) WHERE (NOT is_void);
CREATE INDEX crm_event_facts_lead_idx ON public.crm_event_facts USING btree (lead_created_date) WHERE (NOT is_void);
CREATE INDEX crm_event_facts_opp_idx ON public.crm_event_facts USING btree (opportunity_id, event_at) WHERE (opportunity_id IS NOT NULL);
CREATE INDEX crm_event_facts_owner_idx ON public.crm_event_facts USING btree (owner_id, event_date) WHERE (NOT is_void);
CREATE INDEX crm_event_facts_project_idx ON public.crm_event_facts USING btree (project_id, event_date) WHERE (NOT is_void);
CREATE INDEX crm_event_facts_source_idx ON public.crm_event_facts USING btree (source_id_dim, event_date) WHERE (NOT is_void);
CREATE INDEX crm_event_facts_team_idx ON public.crm_event_facts USING btree (team_id, event_date) WHERE (NOT is_void);

create table public.crm_metrics (
  code text not null,
  name_ar text not null,
  name_en text not null,
  category text not null,
  source text not null,
  predicate text not null,
  agg text not null,
  numerator text,
  denominator text,
  unit text default 'count'::text not null,
  good_direction text,
  definition text not null,
  formula text not null,
  date_field text not null,
  source_tables text not null,
  notes text,
  legacy_equivalent text,
  owner text default 'إدارة المبيعات'::text not null,
  sort_order integer default 100 not null,
  is_active boolean default true not null,
  updated_at timestamp with time zone default now() not null,
  constraint crm_metrics_agg_chk CHECK (((agg = ANY (ARRAY['count'::text, 'clients'::text, 'opportunities'::text, 'ratio'::text])) OR (agg ~ '^(sum|avg):[a-z_]+$'::text))),
  constraint crm_metrics_source_chk CHECK ((source = ANY (ARRAY['events'::text, 'state'::text]))),
  constraint crm_metrics_unit_chk CHECK ((unit = ANY (ARRAY['count'::text, 'money'::text, 'pct'::text, 'days'::text]))),
  constraint crm_metrics_pkey PRIMARY KEY (code)
);

create table public.crm_settings (
  key text not null,
  value jsonb not null,
  label text not null,
  description text,
  unit text,
  min_value numeric,
  max_value numeric,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint crm_settings_pkey PRIMARY KEY (key)
);

create table public.crm_sla_breaches (
  id uuid default gen_random_uuid() not null,
  rule_code text not null,
  entity_type text not null,
  entity_id uuid not null,
  client_id uuid,
  owner_id uuid,
  owner_name text,
  severity text not null,
  due_at timestamp with time zone not null,
  detected_at timestamp with time zone default now() not null,
  escalation_level integer default 0 not null,
  resolved_at timestamp with time zone,
  resolved_by uuid,
  resolution text,
  constraint crm_sla_breaches_pkey PRIMARY KEY (id),
  constraint crm_sla_breaches_open_uq UNIQUE (rule_code, entity_id, detected_at)
);
CREATE UNIQUE INDEX crm_sla_breaches_one_open_idx ON public.crm_sla_breaches USING btree (rule_code, entity_id) WHERE (resolved_at IS NULL);
CREATE INDEX crm_sla_breaches_open_idx ON public.crm_sla_breaches USING btree (detected_at DESC) WHERE (resolved_at IS NULL);
CREATE INDEX crm_sla_breaches_owner_idx ON public.crm_sla_breaches USING btree (owner_id, resolved_at, detected_at DESC);

create table public.crm_snapshot_rows (
  run_id uuid not null,
  snapshot_date date not null,
  client_id uuid not null,
  opportunity_id uuid,
  is_primary boolean,
  owner_id uuid,
  team_id uuid,
  project_id uuid,
  unit_id uuid,
  source_id uuid,
  campaign_id uuid,
  stage_id uuid,
  stage_name text,
  stage_order integer,
  stage_type text,
  milestone text,
  stage_estimated boolean,
  lead_open boolean,
  is_new_lead boolean,
  is_new_opp boolean,
  is_qualified boolean,
  temperature text,
  lead_score integer,
  score_band text,
  payment_method text,
  purchase_purpose text,
  area text,
  expected_value numeric,
  probability numeric,
  weighted_value numeric,
  won_value numeric,
  lost_reason_id uuid,
  lead_created_at timestamp with time zone,
  opp_created_at timestamp with time zone,
  expected_close_date date,
  next_action_date date,
  has_next_action boolean,
  due_today boolean,
  is_overdue boolean,
  last_contact_at timestamp with time zone,
  days_silent integer,
  silence_bucket text,
  no_contact_ever boolean,
  is_neglected boolean,
  is_dormant boolean,
  has_active_reservation boolean,
  sla_breach_open boolean,
  is_unassigned boolean,
  constraint crm_snapshot_rows_uk UNIQUE NULLS NOT DISTINCT (run_id, client_id, opportunity_id)
);
CREATE INDEX crm_snapshot_rows_client_idx ON public.crm_snapshot_rows USING btree (client_id);
CREATE INDEX crm_snapshot_rows_date_idx ON public.crm_snapshot_rows USING btree (snapshot_date, run_id);
CREATE INDEX crm_snapshot_rows_owner_idx ON public.crm_snapshot_rows USING btree (owner_id, snapshot_date);
CREATE INDEX crm_snapshot_rows_project_idx ON public.crm_snapshot_rows USING btree (project_id, snapshot_date);
CREATE INDEX crm_snapshot_rows_team_idx ON public.crm_snapshot_rows USING btree (team_id, snapshot_date);

create table public.crm_snapshot_runs (
  id uuid default gen_random_uuid() not null,
  snapshot_date date not null,
  as_of timestamp with time zone not null,
  timezone text default 'Asia/Baghdad'::text not null,
  trigger_kind text not null,
  method text default 'daily'::text not null,
  status text default 'running'::text not null,
  requested_by uuid,
  requested_by_name text,
  reason text,
  attempt integer default 1 not null,
  started_at timestamp with time zone default clock_timestamp() not null,
  finished_at timestamp with time zone,
  duration_ms integer,
  records_processed integer,
  records_created integer,
  warnings jsonb default '[]'::jsonb not null,
  warning_count integer default 0 not null,
  error_stage text,
  error_sqlstate text,
  error_message text,
  error_context text,
  summary jsonb,
  is_current boolean default false not null,
  supersedes uuid,
  superseded_by uuid,
  engine_version text default '1'::text not null,
  created_at timestamp with time zone default now() not null,
  constraint crm_snapshot_runs_method_chk CHECK ((method = ANY (ARRAY['daily'::text, 'reconstructed'::text]))),
  constraint crm_snapshot_runs_status_chk CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'completed'::text, 'completed_with_warnings'::text, 'failed'::text]))),
  constraint crm_snapshot_runs_trigger_chk CHECK ((trigger_kind = ANY (ARRAY['cron'::text, 'manual'::text, 'retry'::text, 'rebuild'::text, 'backfill'::text, 'test'::text]))),
  constraint crm_snapshot_runs_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX crm_snapshot_runs_current_uk ON public.crm_snapshot_runs USING btree (snapshot_date) WHERE is_current;
CREATE INDEX crm_snapshot_runs_date_idx ON public.crm_snapshot_runs USING btree (snapshot_date DESC, started_at DESC);

create table public.crm_stages (
  id uuid default gen_random_uuid() not null,
  name text not null,
  sort_order integer not null,
  stage_type text default 'open'::text not null,
  probability numeric default 0 not null,
  sla_hours integer,
  requires_activity boolean default false not null,
  required_fields text[] default '{}'::text[] not null,
  color text,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  report_milestone text,
  name_en text,
  requires_reason boolean default false not null,
  is_manual boolean default true not null,
  description text,
  constraint crm_stages_milestone_chk CHECK (((report_milestone IS NULL) OR (report_milestone = ANY (ARRAY['lead'::text, 'contacted'::text, 'visit'::text, 'offer'::text, 'reservation'::text])))),
  constraint crm_stages_probability_check CHECK (((probability >= (0)::numeric) AND (probability <= (100)::numeric))),
  constraint crm_stages_stage_type_check CHECK ((stage_type = ANY (ARRAY['open'::text, 'won'::text, 'lost'::text, 'closed'::text]))),
  constraint crm_stages_pkey PRIMARY KEY (id),
  constraint crm_stages_name_key UNIQUE (name)
);

create table public.opportunities (
  id uuid default gen_random_uuid() not null,
  created_at timestamp with time zone default now() not null,
  created_by uuid default auth.uid(),
  created_by_name text,
  client_id uuid not null,
  title text,
  project_id uuid,
  unit_id uuid,
  owner_id uuid,
  source_id uuid,
  campaign_id uuid,
  stage_id uuid not null,
  stage_entered_at timestamp with time zone default now() not null,
  probability numeric,
  expected_value numeric,
  budget_min numeric,
  budget_max numeric,
  payment_method text,
  expected_close_date date,
  closed_at timestamp with time zone,
  won_value numeric,
  lost_reason_id uuid,
  lost_note text,
  next_action text,
  next_action_date date,
  last_activity_at timestamp with time zone,
  notes text,
  updated_at timestamp with time zone default now() not null,
  deleted_at timestamp with time zone,
  deleted_by uuid,
  constraint opportunities_budget_range CHECK (((budget_min IS NULL) OR (budget_max IS NULL) OR (budget_min <= budget_max))),
  constraint opportunities_expected_value_check CHECK (((expected_value IS NULL) OR (expected_value >= (0)::numeric))),
  constraint opportunities_probability_check CHECK (((probability >= (0)::numeric) AND (probability <= (100)::numeric))),
  constraint opportunities_pkey PRIMARY KEY (id)
);
CREATE INDEX opportunities_client_idx ON public.opportunities USING btree (client_id) WHERE (deleted_at IS NULL);
CREATE INDEX opportunities_close_idx ON public.opportunities USING btree (expected_close_date) WHERE ((closed_at IS NULL) AND (deleted_at IS NULL));
CREATE INDEX opportunities_nextaction_idx ON public.opportunities USING btree (next_action_date) WHERE ((next_action_date IS NOT NULL) AND (deleted_at IS NULL));
CREATE INDEX opportunities_owner_idx ON public.opportunities USING btree (owner_id, stage_id) WHERE (deleted_at IS NULL);
CREATE INDEX opportunities_project_idx ON public.opportunities USING btree (project_id) WHERE (deleted_at IS NULL);
CREATE INDEX opportunities_stage_idx ON public.opportunities USING btree (stage_id) WHERE (deleted_at IS NULL);
CREATE INDEX opportunities_unit_idx ON public.opportunities USING btree (unit_id) WHERE ((unit_id IS NOT NULL) AND (deleted_at IS NULL));

create table public.reservations (
  id uuid default gen_random_uuid() not null,
  created_at timestamp with time zone default now() not null,
  created_by uuid default auth.uid(),
  client_id uuid not null,
  unit_id uuid not null,
  reservation_date date default CURRENT_DATE,
  status text default 'حجز'::text not null,
  amount numeric,
  notes text,
  expiry_date date,
  agent_id uuid,
  agent_name text,
  created_by_name text,
  expiry_notified_at timestamp with time zone,
  journal_entry_id uuid,
  sale_request_status text,
  sale_requested_at timestamp with time zone,
  sale_requested_by uuid,
  sale_request_note text,
  sale_decided_at timestamp with time zone,
  sale_decided_by uuid,
  sale_reject_reason text,
  down_payment_amount numeric,
  down_payment_confirmed_at timestamp with time zone,
  down_payment_confirmed_by uuid,
  commission_accrual_entry_id uuid,
  commission_collect_entry_id uuid,
  sale_price numeric,
  opportunity_id uuid,
  commission_reversal_entry_id uuid,
  sale_channel text default 'مباشر'::text not null,
  broker_company_id uuid,
  broker_rm_id uuid,
  broker_request_id uuid,
  constraint reservations_sale_channel_chk CHECK ((((sale_channel = 'مباشر'::text) AND (broker_company_id IS NULL)) OR ((sale_channel = 'وسيط'::text) AND (broker_company_id IS NOT NULL)))),
  constraint reservations_sale_price_chk CHECK (((sale_price IS NULL) OR (sale_price > (0)::numeric))),
  constraint reservations_sale_request_status_chk CHECK (((sale_request_status IS NULL) OR (sale_request_status = ANY (ARRAY['معلّق'::text, 'مقبول'::text, 'مرفوض'::text])))),
  constraint reservations_pkey PRIMARY KEY (id)
);
CREATE INDEX reservations_broker_idx ON public.reservations USING btree (broker_company_id) WHERE (broker_company_id IS NOT NULL);
CREATE INDEX reservations_channel_idx ON public.reservations USING btree (sale_channel, status);
CREATE INDEX reservations_client_idx ON public.reservations USING btree (client_id);
CREATE INDEX reservations_created_by_idx ON public.reservations USING btree (created_by);
CREATE INDEX reservations_down_payment_idx ON public.reservations USING btree (down_payment_confirmed_at) WHERE (down_payment_confirmed_at IS NOT NULL);
CREATE UNIQUE INDEX reservations_one_active_per_unit ON public.reservations USING btree (unit_id) WHERE (status = ANY (ARRAY['حجز'::text, 'بيع مكتمل'::text]));
CREATE INDEX reservations_opp_idx ON public.reservations USING btree (opportunity_id) WHERE (opportunity_id IS NOT NULL);
CREATE INDEX reservations_pending_sale_idx ON public.reservations USING btree (sale_requested_at DESC) WHERE (sale_request_status = 'معلّق'::text);
CREATE INDEX reservations_unit_idx ON public.reservations USING btree (unit_id);

create view public.v_crm_snapshot_current with (security_invoker = true) as
 SELECT r.run_id, r.snapshot_date, r.client_id, r.opportunity_id, r.is_primary, r.owner_id, r.team_id, r.project_id,
    r.unit_id, r.source_id, r.campaign_id, r.stage_id, r.stage_name, r.stage_order, r.stage_type, r.milestone,
    r.stage_estimated, r.lead_open, r.is_new_lead, r.is_new_opp, r.is_qualified, r.temperature, r.lead_score,
    r.score_band, r.payment_method, r.purchase_purpose, r.area, r.expected_value, r.probability, r.weighted_value,
    r.won_value, r.lost_reason_id, r.lead_created_at, r.opp_created_at, r.expected_close_date, r.next_action_date,
    r.has_next_action, r.due_today, r.is_overdue, r.last_contact_at, r.days_silent, r.silence_bucket,
    r.no_contact_ever, r.is_neglected, r.is_dormant, r.has_active_reservation, r.sla_breach_open, r.is_unassigned
   FROM crm_snapshot_rows r
     JOIN crm_snapshot_runs u ON u.id = r.run_id AND u.is_current;
grant select on public.v_crm_snapshot_current to authenticated;

-- ------------------------------------------------------------ Functions (verbatim from production)
CREATE OR REPLACE FUNCTION public.baghdad_today()
 RETURNS date
 LANGUAGE sql
 STABLE
AS $function$
  select (now() at time zone 'Asia/Baghdad')::date;
$function$
;
CREATE OR REPLACE FUNCTION public.is_hr()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(public.my_role() = 'hr', false);
$function$
;
CREATE OR REPLACE FUNCTION public.is_accountant()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(public.my_role() = 'accountant', false);
$function$
;
CREATE OR REPLACE FUNCTION public.module_enforced(p_module text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce((select m.enforced from public.app_modules m where m.code = p_module), false);
$function$
;
CREATE OR REPLACE FUNCTION public.module_allows(p_module text, p_action text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select not public.module_enforced(p_module) or public.has_permission(p_module, p_action);
$function$
;
CREATE OR REPLACE FUNCTION public.hr_allows(p_module text, p_action text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.is_hr() and public.module_allows(p_module, p_action);
$function$
;
CREATE OR REPLACE FUNCTION public.can_manage_hr()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.is_admin() or (public.is_hr() and public.module_allows('employees', 'update'));
$function$
;
CREATE OR REPLACE FUNCTION public.my_rm_companies()
 RETURNS TABLE(company_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select distinct bcp.company_id
    from public.broker_company_projects bcp
   where bcp.rm_id is not null and bcp.rm_id = public.my_employee_id();
$function$
;
CREATE OR REPLACE FUNCTION public.my_broker_lead_client_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select c.id from public.clients c
   where c.broker_company_id is not null
     and (c.broker_company_id = (select public.my_broker_company())
       or c.broker_company_id in (select m.company_id from public.my_rm_companies() m));
$function$
;
CREATE OR REPLACE FUNCTION public.can_see_client(cid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select not public.is_broker()
     and exists (
    select 1 from public.clients c
     where c.id = cid
       and c.deleted_at is null
       and (
         public.is_admin()
         -- مدير التسويق: كل الليدات (212)
         or public.is_marketing_manager()
         -- منشئها: وهي بلا مالك أو ساعة إنشائها (219)
         or (c.created_by = auth.uid()
             and (c.owner_id is null or c.created_at > now() - interval '30 minutes'))
         -- أنا ومن أُشرف عليهم — بالمفتاح
         or (c.owner_id is not null
             and c.owner_id in (select s.id from public.my_scope_employees() s))
         -- وبالاسم، جسر التوافق للعملاء القدامى بلا owner_id
         or (c.sales_employee is not null
             and public.name_key(c.sales_employee) in (select k.name_key from public.my_scope_name_keys() k))
       )
  );
$function$
;
CREATE OR REPLACE FUNCTION public.crm_bgd_date(p_ts timestamp with time zone)
 RETURNS date
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select (p_ts at time zone 'Asia/Baghdad')::date;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_setting_num(p_key text, p_default numeric)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (select (s.value #>> '{}')::numeric from public.crm_settings s where s.key = p_key),
    p_default
  );
$function$
;
CREATE OR REPLACE FUNCTION public.crm_setting_int(p_key text, p_default integer)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.crm_setting_num(p_key, p_default::numeric)::int;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_week_start(p_day date)
 RETURNS date
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select p_day - ((extract(dow from p_day)::int
                   - public.crm_setting_int('week_start_dow', 6) + 7) % 7);
$function$
;
CREATE OR REPLACE FUNCTION public.crm_my_visible_clients()
 RETURNS TABLE(id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select c.id from public.clients c;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_owner_as_of(p_client uuid, p_at timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record;
begin
  if nullif(current_setting('request.jwt.claims', true), '') is not null
     and not (public.is_admin() or public.is_followup_manager() or public.can_read_all_crm()
              or public.can_see_client(p_client)) then
    return null;
  end if;
  select a.to_owner_id into r
    from public.client_assignments a
   where a.client_id = p_client and a.at <= p_at
   order by a.at desc limit 1;
  if found then return r.to_owner_id; end if;
  select a.from_owner_id, a.to_owner_id, a.method into r
    from public.client_assignments a
   where a.client_id = p_client and a.at > p_at
   order by a.at asc limit 1;
  if found then
    return coalesce(r.from_owner_id, case when r.method = 'ترحيل' then r.to_owner_id end);
  end if;
  return (select c.owner_id from public.clients c where c.id = p_client);
end $function$
;
CREATE OR REPLACE FUNCTION public.crm_owner_directory()
 RETURNS TABLE(id uuid, full_name text, project_id uuid, user_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select e.id, e.full_name, e.project_id, e.user_id
    from public.employees e
   where
     -- استدعاء داخلي (المهمة المجدولة، الهجرة): لا طلب API إطلاقاً.
     -- كل طلب عبر PostgREST — anon أو authenticated — يضبط هذا الإعداد.
     nullif(current_setting('request.jwt.claims', true), '') is null
     or public.is_admin()
     or public.is_followup_manager()
     or public.can_read_all_crm()
     or public.is_hr()
     or public.is_accountant()
     or e.id in (select s.id from public.my_scope_employees() s);
$function$
;
-- ⚠️ Stub (not production): see the file header
CREATE OR REPLACE FUNCTION public.crm_loss_class_of_event(p_fact_id bigint)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case when p_fact_id % 3 = 0 then 'non_commercial' else 'commercial' end;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_rq_date_col(p_basis text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case coalesce(p_basis, 'event')
    when 'event'        then 'r.event_date'
    when 'lead_created' then 'r.lead_created_date'
    when 'opp_created'  then 'r.opp_created_date'
  end;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_rq_dim(p_dim text, p_source text, p_basis text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case p_source
    when 'events' then case p_dim
      when 'day'           then 'to_char(' || public.crm_rq_date_col(p_basis) || ', ''YYYY-MM-DD'')'
      when 'week'          then 'to_char(public.crm_week_start(' || public.crm_rq_date_col(p_basis) || '), ''YYYY-MM-DD'')'
      when 'month'         then 'to_char(date_trunc(''month'', ' || public.crm_rq_date_col(p_basis) || '), ''YYYY-MM'')'
      when 'employee'      then 'r.employee_id::text'
      when 'owner'         then 'r.owner_id::text'
      when 'team'          then 'r.team_id::text'
      when 'project'       then 'r.project_id::text'
      when 'source'        then 'r.source_id_dim::text'
      when 'campaign'      then 'r.campaign_id::text'
      when 'stage'         then 'r.to_stage_id::text'
      when 'stage_from'    then 'r.from_stage_id::text'
      when 'activity_type' then 'r.activity_type'
      when 'result'        then 'r.result'
      when 'direction'     then 'r.direction'
      when 'event_type'    then 'r.event_type'
      when 'lost_reason'   then 'r.lost_reason_id::text'
      when 'temperature'   then 'cl.lead_temperature'
      when 'payment_method' then 'cl.payment_method'
      when 'purpose'       then 'cl.purchase_purpose'
      when 'area'          then 'cl.area'
    end
    when 'state' then case p_dim
      when 'day'           then 'to_char(r.snapshot_date, ''YYYY-MM-DD'')'
      when 'week'          then 'to_char(public.crm_week_start(r.snapshot_date), ''YYYY-MM-DD'')'
      when 'month'         then 'to_char(date_trunc(''month'', r.snapshot_date), ''YYYY-MM'')'
      when 'employee'      then 'r.owner_id::text'
      when 'owner'         then 'r.owner_id::text'
      when 'team'          then 'r.team_id::text'
      when 'project'       then 'r.project_id::text'
      when 'source'        then 'r.source_id::text'
      when 'campaign'      then 'r.campaign_id::text'
      when 'stage'         then 'r.stage_id::text'
      when 'lost_reason'   then 'r.lost_reason_id::text'
      when 'temperature'   then 'r.temperature'
      when 'score_band'    then 'r.score_band'
      when 'payment_method' then 'r.payment_method'
      when 'purpose'       then 'r.purchase_purpose'
      when 'area'          then 'r.area'
      when 'silence_bucket' then 'r.silence_bucket'
    end
  end;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_rq_agg(p_agg text, p_pred text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
declare col text;
begin
  if p_agg = 'count' then
    return format('count(*) filter (where %s)', p_pred);
  elsif p_agg = 'clients' then
    return format('count(distinct r.client_id) filter (where %s)', p_pred);
  elsif p_agg = 'opportunities' then
    return format('count(distinct r.opportunity_id) filter (where %s)', p_pred);
  elsif p_agg like 'sum:%' then
    col := substr(p_agg, 5);
    return format('round(coalesce(sum(r.%I) filter (where %s), 0), 2)', col, p_pred);
  elsif p_agg like 'avg:%' then
    col := substr(p_agg, 5);
    return format('round(avg(r.%I) filter (where %s), 2)', col, p_pred);
  end if;
  raise exception 'تجميع غير معروف: %', p_agg;
end $function$
;
CREATE OR REPLACE FUNCTION public.crm_rq_where(p_filters jsonb, p_source text)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  k text; col text; w text := '';
  map jsonb := '{
    "project":        ["r.project_id",      "r.project_id",      "uuid"],
    "employee":       ["r.employee_id",     "r.owner_id",        "uuid"],
    "owner":          ["r.owner_id",        "r.owner_id",        "uuid"],
    "team":           ["r.team_id",         "r.team_id",         "uuid"],
    "source":         ["r.source_id_dim",   "r.source_id",       "uuid"],
    "campaign":       ["r.campaign_id",     "r.campaign_id",     "uuid"],
    "stage":          ["r.to_stage_id",     "r.stage_id",        "uuid"],
    "stage_type":     ["r.to_stage_type",   "r.stage_type",      "text"],
    "unit":           ["r.unit_id",         "r.unit_id",         "uuid"],
    "lost_reason":    ["r.lost_reason_id",  "r.lost_reason_id",  "uuid"],
    "activity_type":  ["r.activity_type",   null,                "text"],
    "result":         ["r.result",          null,                "text"],
    "direction":      ["r.direction",       null,                "text"],
    "event_type":     ["r.event_type",      null,                "text"],
    "reservation_status": ["case when r.event_type = ''reservation'' then r.event_subtype end", null, "text"],
    "temperature":    ["cl.lead_temperature", "r.temperature",   "text"],
    "score_band":     [null,                "r.score_band",      "text"],
    "payment_method": ["cl.payment_method", "r.payment_method",  "text"],
    "purpose":        ["cl.purchase_purpose", "r.purchase_purpose", "text"],
    "area":           ["cl.area",           "r.area",            "text"],
    "silence_bucket": [null,                "r.silence_bucket",  "text"]
  }'::jsonb;
begin
  if p_filters is null then return ''; end if;
  for k in select jsonb_object_keys(p_filters) loop
    continue when jsonb_typeof(p_filters -> k) <> 'array' or jsonb_array_length(p_filters -> k) = 0;
    if map ? k then
      col := map -> k ->> (case when p_source = 'events' then 0 else 1 end);
      continue when col is null;
      w := w || format(
        ' and (%1$s::text in (select jsonb_array_elements_text($1->%2$L))'
        || ' or ((($1->%2$L) ? ''__none__'') and %1$s is null))', col, k);
    elsif k in ('building', 'floor') then
      w := w || format(
        ' and r.unit_id in (select u.id from public.units u'
        || ' where btrim(split_part(u.node_path, ''/'', %s)) in (select jsonb_array_elements_text($1->%L)))',
        case k when 'building' then 1 else 2 end, k);
    end if;
  end loop;
  if p_filters ? 'score_min' then
    w := w || format(' and %s >= ($1->>''score_min'')::int',
                     case when p_source = 'events' then 'cl.lead_score' else 'r.lead_score' end);
  end if;
  if p_filters ? 'score_max' then
    w := w || format(' and %s <= ($1->>''score_max'')::int',
                     case when p_source = 'events' then 'cl.lead_score' else 'r.lead_score' end);
  end if;
  return w;
end $function$
;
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
$function$
;
CREATE OR REPLACE FUNCTION public.crm_state_as_of(p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS TABLE(client_id uuid, opportunity_id uuid, is_primary boolean, owner_id uuid, team_id uuid, project_id uuid, unit_id uuid, source_id uuid, campaign_id uuid, stage_id uuid, stage_name text, stage_order integer, stage_type text, milestone text, stage_estimated boolean, lead_open boolean, is_new_lead boolean, is_new_opp boolean, is_qualified boolean, temperature text, lead_score integer, score_band text, payment_method text, purchase_purpose text, area text, expected_value numeric, probability numeric, weighted_value numeric, won_value numeric, lost_reason_id uuid, lead_created_at timestamp with time zone, opp_created_at timestamp with time zone, expected_close_date date, next_action_date date, has_next_action boolean, due_today boolean, is_overdue boolean, last_contact_at timestamp with time zone, days_silent integer, silence_bucket text, no_contact_ever boolean, is_neglected boolean, is_dormant boolean, has_active_reservation boolean, sla_breach_open boolean, is_unassigned boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with prm as (
    select coalesce(p_as_of, now())                                   as ts,
           p_as_of is null                                           as live,
           public.crm_bgd_date(coalesce(p_as_of, now()))             as d,
           public.crm_setting_int('neglected_days', 14)              as neglect,
           public.crm_setting_int('dormant_days', 30)                as dormant,
           (select g.id from public.crm_stages g
             where g.stage_type = 'open' order by g.sort_order limit 1) as entry_stage
  ),
  cl as (
    select c.*,
           case when prm.live then c.owner_id
                else public.crm_owner_as_of(c.id, prm.ts) end as owner_at
      from public.clients c, prm
     where c.created_at <= prm.ts
       and (c.deleted_at is null or (not prm.live and c.deleted_at > prm.ts))
  ),
  op as (
    select o.*
      from public.opportunities o, prm
     where o.created_at <= prm.ts
       and (o.deleted_at is null or (not prm.live and o.deleted_at > prm.ts))
  ),
  b0 as (
    select c.id as client_id, o.id as opportunity_id,
           case when prm.live then coalesce(o.owner_id, c.owner_at) else c.owner_at end as owner_id,
           coalesce(o.project_id, c.project_id, c.preferred_project_id) as project_id,
           o.unit_id,
           coalesce(o.source_id, c.original_source_id)  as source_id,
           coalesce(o.campaign_id, c.campaign_id)       as campaign_id,
           o.stage_id                                   as stage_now,
           case
             when o.id is null then (select g.id from public.crm_stages g where g.name = c.stage)
             when prm.live then o.stage_id
             else coalesce(
               (select f.to_stage_id from public.crm_event_facts f
                 where f.opportunity_id = o.id and f.event_type = 'stage_change'
                   and not f.is_void and f.event_at <= prm.ts
                 order by f.event_at desc, f.id desc limit 1),
               (select coalesce(f.from_stage_id, prm.entry_stage) from public.crm_event_facts f
                 where f.opportunity_id = o.id and f.event_type = 'stage_change'
                   and not f.is_void and f.event_at > prm.ts
                 order by f.event_at asc, f.id asc limit 1),
               o.stage_id)
           end as stage_at,
           (not prm.live and o.id is not null and not exists (
              select 1 from public.crm_event_facts f
               where f.opportunity_id = o.id and f.event_type = 'stage_change'
                 and not f.is_void and f.event_at <= prm.ts))  as stage_estimated,
           c.created_at as lead_created_at, o.created_at as opp_created_at,
           c.qualified_at, c.lead_temperature, c.lead_score, c.payment_method,
           c.purchase_purpose, c.area,
           o.expected_value, o.probability, o.won_value, o.lost_reason_id, o.expected_close_date,
           case when prm.live then coalesce(o.next_action_date, c.follow_up_date)
                else (select f.next_action_date from public.crm_event_facts f
                       where f.client_id = c.id and f.event_type = 'activity'
                         and f.event_at <= prm.ts and f.next_action_date is not null
                         and (f.opportunity_id is null or o.id is null or f.opportunity_id = o.id)
                       order by f.event_at desc limit 1)
           end as next_action_at,
           case when prm.live then c.last_contact_at
                else (select max(f.event_at) from public.crm_event_facts f
                       where f.client_id = c.id and f.event_type = 'activity'
                         and f.counts_as_contact and not f.is_void and f.event_at <= prm.ts)
           end as last_contact_at
      from cl c
      cross join prm
      left join op o on o.client_id = c.id
  ),
  dir as (select * from public.crm_owner_directory()),
  b as (
    select b0.*, g.name as stage_name, g.sort_order as stage_order, g.stage_type,
           g.report_milestone, g.probability as stage_probability,
           dir.project_id as team_id,
           bool_or(coalesce(g.stage_type, 'open') = 'open') over (partition by b0.client_id) as lead_open,
           row_number() over (partition by b0.client_id
                              order by (g.stage_type = 'open') desc nulls last,
                                       b0.opp_created_at desc nulls last) as rn
      from b0
      left join public.crm_stages g on g.id = b0.stage_at
      left join dir on dir.id = b0.owner_id
  )
  select b.client_id, b.opportunity_id, b.rn = 1,
         b.owner_id, b.team_id, b.project_id, b.unit_id, b.source_id, b.campaign_id,
         b.stage_at, b.stage_name, b.stage_order, b.stage_type, b.report_milestone,
         b.stage_estimated, b.lead_open,
         public.crm_bgd_date(b.lead_created_at) = prm.d,
         b.opp_created_at is not null and public.crm_bgd_date(b.opp_created_at) = prm.d,
         b.qualified_at is not null and b.qualified_at <= prm.ts,
         b.lead_temperature, b.lead_score,
         case when b.lead_score is null then 'بلا درجة'
              when b.lead_score >= 70 then '70+'
              when b.lead_score >= 40 then '40–69'
              else '<40' end,
         b.payment_method, b.purchase_purpose, b.area,
         b.expected_value,
         case when b.stage_at is not distinct from b.stage_now then b.probability
              else b.stage_probability end,
         case when b.stage_type = 'open'
              then coalesce(b.expected_value, 0)
                   * coalesce(case when b.stage_at is not distinct from b.stage_now
                                   then b.probability else b.stage_probability end, 0) / 100.0
              else 0 end,
         case when b.stage_type = 'won' then b.won_value end,
         case when b.stage_type = 'lost' then b.lost_reason_id end,
         b.lead_created_at, b.opp_created_at, b.expected_close_date,
         b.next_action_at,
         b.next_action_at is not null,
         coalesce(b.stage_type, 'open') = 'open' and b.next_action_at = prm.d,
         coalesce(b.stage_type, 'open') = 'open' and b.next_action_at < prm.d,
         b.last_contact_at,
         case when b.last_contact_at is not null
              then prm.d - public.crm_bgd_date(b.last_contact_at) end,
         case when coalesce(b.stage_type, 'open') <> 'open' then null
              when b.last_contact_at is null then 'بلا تواصل'
              when prm.d - public.crm_bgd_date(b.last_contact_at) <= 3  then '0–3'
              when prm.d - public.crm_bgd_date(b.last_contact_at) <= 7  then '4–7'
              when prm.d - public.crm_bgd_date(b.last_contact_at) <= 14 then '8–14'
              when prm.d - public.crm_bgd_date(b.last_contact_at) <= 21 then '15–21'
              when prm.d - public.crm_bgd_date(b.last_contact_at) <= 30 then '22–30'
              else '30+' end,
         coalesce(b.stage_type, 'open') = 'open' and b.last_contact_at is null,
         coalesce(b.stage_type, 'open') = 'open'
           and prm.d - public.crm_bgd_date(coalesce(b.last_contact_at, b.opp_created_at, b.lead_created_at)) > prm.neglect,
         coalesce(b.stage_type, 'open') = 'open'
           and prm.d - public.crm_bgd_date(coalesce(b.last_contact_at, b.opp_created_at, b.lead_created_at)) > prm.dormant,
         case when prm.live then exists (
                select 1 from public.reservations r
                 where r.client_id = b.client_id and r.status = 'حجز'
                   and (b.opportunity_id is null or r.opportunity_id is null or r.opportunity_id = b.opportunity_id))
              else exists (
                select 1 from public.crm_event_facts f
                 where f.client_id = b.client_id and f.event_type = 'reservation'
                   and not f.is_void and f.event_at <= prm.ts
                   and (b.opportunity_id is null or f.opportunity_id is null or f.opportunity_id = b.opportunity_id)
                   and not exists (select 1 from public.crm_event_facts x
                                    where x.source_table = 'reservations' and x.source_id = f.source_id
                                      and x.event_type in ('sale_completed', 'reservation_cancelled')
                                      and x.event_at <= prm.ts))
         end,
         exists (select 1 from public.crm_sla_breaches s
                  where s.client_id = b.client_id and s.detected_at <= prm.ts
                    and (s.resolved_at is null or s.resolved_at > prm.ts)),
         coalesce(b.stage_type, 'open') = 'open' and b.owner_id is null
    from b cross join prm;
$function$
;
CREATE OR REPLACE FUNCTION public.crm_report_query(p_metrics text[], p_group_by text[] DEFAULT '{}'::text[], p_from date DEFAULT NULL::date, p_to date DEFAULT NULL::date, p_filters jsonb DEFAULT '{}'::jsonb, p_basis text DEFAULT 'event'::text, p_state text DEFAULT 'snapshot'::text, p_snapshot_date date DEFAULT NULL::date, p_run_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 5000)
 RETURNS TABLE(dims jsonb, metrics jsonb)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  f date := coalesce(p_from, public.baghdad_today() - 29);
  t date := coalesce(p_to, public.baghdad_today());
  m record; src text; g text; e text; key_sql text; agg_sql text; sql text; any_pred text;
  parts text[] := '{}'; bucket text; timed boolean; state_mode text;
  ev_metrics text[] := '{}'; st_metrics text[] := '{}'; ratio_sql text := '';
  needed text[];
begin
  if p_basis not in ('event', 'lead_created', 'opp_created') then
    raise exception 'أساس تاريخ غير معروف: %', p_basis;
  end if;
  if p_state not in ('snapshot', 'current', 'run') then
    raise exception 'مصدر حالة غير معروف: %', p_state;
  end if;
  if t < f then raise exception 'نهاية المدى قبل بدايته'; end if;
  if t - f > 1100 then raise exception 'المدى أطول من ثلاث سنوات — جزّئه'; end if;

  if (select count(*) from unnest(p_metrics) x
       where not exists (select 1 from public.crm_metrics mm where mm.code = x)) > 0 then
    raise exception 'مقياس غير معروف في: %', p_metrics;
  end if;

  select array_agg(distinct x) into needed from (
    select unnest(p_metrics) x
    union select mm.numerator   from public.crm_metrics mm where mm.code = any(p_metrics) and mm.agg = 'ratio'
    union select mm.denominator from public.crm_metrics mm where mm.code = any(p_metrics) and mm.agg = 'ratio'
  ) y where x is not null;

  for m in select * from public.crm_metrics mm where mm.code = any(needed) and mm.is_active loop
    if m.agg = 'ratio' then continue; end if;
    if m.source = 'events' then ev_metrics := ev_metrics || m.code;
    else st_metrics := st_metrics || m.code; end if;
  end loop;

  bucket := (select x from unnest(p_group_by) x where x in ('day', 'week', 'month') limit 1);
  timed  := bucket is not null;
  state_mode := case when p_run_id is not null then 'run' else p_state end;

  foreach src in array array['events', 'state'] loop
    continue when (src = 'events' and cardinality(ev_metrics) = 0)
               or (src = 'state'  and cardinality(st_metrics) = 0);

    key_sql := 'jsonb_build_object(';
    for i in 1 .. coalesce(array_length(p_group_by, 1), 0) loop
      g := p_group_by[i];
      e := public.crm_rq_dim(g, src, p_basis);
      if e is null and public.crm_rq_dim(g, case src when 'events' then 'state' else 'events' end, p_basis) is null then
        raise exception 'بُعد غير معروف: %', g;
      end if;
      key_sql := key_sql || case when i > 1 then ', ' else '' end
                 || quote_literal(g) || ', ' || coalesce(e, 'null::text');
    end loop;
    key_sql := key_sql || ')';

    agg_sql := 'jsonb_build_object(';
    any_pred := 'false';
    for m in select * from public.crm_metrics mm
              where mm.code = any(case src when 'events' then ev_metrics else st_metrics end)
              order by mm.sort_order loop
      agg_sql := agg_sql || case when agg_sql = 'jsonb_build_object(' then '' else ', ' end
                 || quote_literal(m.code) || ', ' || public.crm_rq_agg(m.agg, m.predicate);
      any_pred := any_pred || ' or (' || m.predicate || ')';
    end loop;
    agg_sql := agg_sql || ')';

    sql := format('select %s as k, %s as m from %s %s group by 1 having bool_or(%s)',
                  key_sql, agg_sql,
                  replace(public.crm_rq_from(src, state_mode, timed, bucket),
                          '%DATECOL%', public.crm_rq_date_col(p_basis)),
                  public.crm_rq_where(p_filters, src), any_pred);
    parts := parts || sql;
  end loop;

  if cardinality(parts) = 0 then return; end if;

  if cardinality(parts) = 2 then
    sql := format(
      'select coalesce(a.k, b.k) as k, coalesce(a.m, ''{}'') || coalesce(b.m, ''{}'') as m'
      || ' from (%s) a full join (%s) b on a.k = b.k', parts[1], parts[2]);
  else
    sql := parts[1];
  end if;

  for m in select * from public.crm_metrics mm where mm.code = any(p_metrics) and mm.agg = 'ratio' loop
    ratio_sql := ratio_sql || format(
      ' || jsonb_build_object(%L, case when coalesce((x.m->>%L)::numeric, 0) > 0'
      || ' then round((x.m->>%L)::numeric * 100 / (x.m->>%L)::numeric, 1) else null end)',
      m.code, m.denominator, m.numerator, m.denominator);
  end loop;

  return query execute format(
    'select x.k, x.m %s from (%s) x order by x.k limit %s', ratio_sql, sql, greatest(1, least(p_limit, 20000)))
    using p_filters, f, t, p_snapshot_date, p_run_id;
end $function$
;

-- ------------------------------------------------------------ Permissions as on production (authenticated=X on every engine function)
grant execute on function public.baghdad_today(), public.is_hr(), public.is_accountant(), public.module_enforced(text),
  public.module_allows(text, text), public.hr_allows(text, text), public.can_manage_hr(), public.my_rm_companies(),
  public.my_broker_lead_client_ids(), public.can_see_client(uuid), public.crm_bgd_date(timestamptz),
  public.crm_setting_num(text, numeric), public.crm_setting_int(text, integer), public.crm_week_start(date),
  public.crm_my_visible_clients(), public.crm_owner_as_of(uuid, timestamptz), public.crm_owner_directory(),
  public.crm_loss_class_of_event(bigint), public.crm_rq_date_col(text), public.crm_rq_dim(text, text, text),
  public.crm_rq_agg(text, text), public.crm_rq_where(jsonb, text), public.crm_rq_from(text, text, boolean, text),
  public.crm_state_as_of(timestamptz),
  public.crm_report_query(text[], text[], date, date, jsonb, text, text, date, uuid, integer)
  to authenticated;
grant execute on function public.baghdad_today() to anon;
grant execute on function public.crm_rq_from(text, text, boolean, text) to postgres;
-- clone_base functions the policies call (production proacl 2026-12-09: authenticated=X; name_key also for PUBLIC and anon)
grant execute on function public.my_scope_employees(), public.my_scope_name_keys(), public.is_broker(),
  public.my_broker_company(), public.my_supervised_projects() to authenticated;
grant execute on function public.name_key(text) to public, anon, authenticated;

-- ------------------------------------------------------------ RLS and policies, verbatim (pg_policies)
alter table public.clients enable row level security;
create policy "p236 read" on public.clients as PERMISSIVE for SELECT to authenticated using ((((deleted_at IS NOT NULL) AND ( SELECT is_admin() AS is_admin)) OR (((deleted_at IS NULL) AND ( SELECT is_marketing_manager() AS is_marketing_manager)) OR ((deleted_at IS NULL) AND (( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR ( SELECT can_read_all_crm() AS can_read_all_crm) OR ((created_by = ( SELECT auth.uid() AS uid)) AND ((owner_id IS NULL) OR (created_at > (( SELECT now() AS now) - '00:30:00'::interval)))) OR ((owner_id IS NOT NULL) AND (owner_id IN ( SELECT s.id
   FROM my_scope_employees() s(id)))) OR ((sales_employee IS NOT NULL) AND (name_key(sales_employee) IN ( SELECT k.name_key
   FROM my_scope_name_keys() k(name_key)))) OR ((broker_company_id IS NOT NULL) AND (broker_company_id = ( SELECT my_broker_company() AS my_broker_company))) OR ((broker_company_id IS NOT NULL) AND (broker_company_id IN ( SELECT m.company_id
   FROM my_rm_companies() m(company_id)))))))));

alter table public.client_assignments enable row level security;
create policy "read assignments" on public.client_assignments as PERMISSIVE for SELECT to authenticated using ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR (client_id IN ( SELECT my_visible_client_ids() AS my_visible_client_ids))));

alter table public.crm_event_facts enable row level security;
create policy "read event facts" on public.crm_event_facts as PERMISSIVE for SELECT to authenticated using ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR ( SELECT can_read_all_crm() AS can_read_all_crm) OR (employee_id IN ( SELECT s.id
   FROM my_scope_employees() s(id))) OR (owner_id IN ( SELECT s.id
   FROM my_scope_employees() s(id))) OR (( SELECT is_accountant() AS is_accountant) AND ((event_type = ANY (ARRAY['reservation'::text, 'sale_completed'::text, 'reservation_cancelled'::text])) OR ((event_type = 'stage_change'::text) AND (to_stage_type = 'won'::text)))) OR (client_id IN ( SELECT v.id
   FROM crm_my_visible_clients() v(id)))));

alter table public.crm_metrics enable row level security;
create policy "read metrics" on public.crm_metrics as PERMISSIVE for SELECT to authenticated using (true);

alter table public.crm_settings enable row level security;
create policy "p236 delete" on public.crm_settings as PERMISSIVE for DELETE to authenticated using (( SELECT is_admin() AS is_admin));
create policy "p236 insert" on public.crm_settings as PERMISSIVE for INSERT to authenticated with check (( SELECT is_admin() AS is_admin));
create policy "p236 read" on public.crm_settings as PERMISSIVE for SELECT to authenticated using ((true OR ( SELECT is_admin() AS is_admin)));
create policy "p236 update" on public.crm_settings as PERMISSIVE for UPDATE to authenticated using (( SELECT is_admin() AS is_admin)) with check (( SELECT is_admin() AS is_admin));

alter table public.crm_sla_breaches enable row level security;
create policy "read sla breaches" on public.crm_sla_breaches as PERMISSIVE for SELECT to authenticated using ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR ((owner_id IS NOT NULL) AND (owner_id IN ( SELECT s.id
   FROM my_scope_employees() s(id))))));
create policy "resolve sla breaches" on public.crm_sla_breaches as PERMISSIVE for UPDATE to authenticated using ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager))) with check ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager)));

alter table public.crm_snapshot_rows enable row level security;
create policy "read snapshot rows" on public.crm_snapshot_rows as PERMISSIVE for SELECT to authenticated using ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR ( SELECT can_read_all_crm() AS can_read_all_crm) OR (owner_id IN ( SELECT s.id
   FROM my_scope_employees() s(id))) OR (team_id IN ( SELECT s.id
   FROM my_supervised_projects() s(id)))));

alter table public.crm_snapshot_runs enable row level security;
create policy "read snapshot runs" on public.crm_snapshot_runs as PERMISSIVE for SELECT to authenticated using (true);

alter table public.crm_stages enable row level security;
create policy "p236 delete" on public.crm_stages as PERMISSIVE for DELETE to authenticated using (( SELECT is_admin() AS is_admin));
create policy "p236 insert" on public.crm_stages as PERMISSIVE for INSERT to authenticated with check (( SELECT is_admin() AS is_admin));
create policy "p236 read" on public.crm_stages as PERMISSIVE for SELECT to authenticated using ((true OR ( SELECT is_admin() AS is_admin)));
create policy "p236 update" on public.crm_stages as PERMISSIVE for UPDATE to authenticated using (( SELECT is_admin() AS is_admin)) with check (( SELECT is_admin() AS is_admin));

alter table public.opportunities enable row level security;
create policy "delete opportunities" on public.opportunities as PERMISSIVE for DELETE to authenticated using (( SELECT is_admin() AS is_admin));
create policy "read opportunities" on public.opportunities as PERMISSIVE for SELECT to authenticated using ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR ( SELECT can_read_all_crm() AS can_read_all_crm) OR ((created_by = ( SELECT auth.uid() AS uid)) AND (owner_id IS NULL)) OR ((owner_id IS NOT NULL) AND (owner_id IN ( SELECT s.id
   FROM my_scope_employees() s(id)))) OR (client_id IN ( SELECT my_visible_client_ids() AS my_visible_client_ids))));
create policy "update opportunities" on public.opportunities as PERMISSIVE for UPDATE to authenticated using ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR ((owner_id IS NOT NULL) AND (owner_id IN ( SELECT s.id
   FROM my_scope_employees() s(id)))) OR can_see_client(client_id))) with check ((( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR ((owner_id IS NOT NULL) AND (owner_id IN ( SELECT s.id
   FROM my_scope_employees() s(id)))) OR can_see_client(client_id)));
create policy "write opportunities" on public.opportunities as PERMISSIVE for INSERT to authenticated with check ((( SELECT is_admin() AS is_admin) OR can_see_client(client_id)));

alter table public.reservations enable row level security;
create policy "admins can delete reservations" on public.reservations as PERMISSIVE for DELETE to authenticated using (( SELECT is_admin() AS is_admin));
create policy "authenticated can insert reservations" on public.reservations as PERMISSIVE for INSERT to authenticated with check ((NOT ( SELECT is_broker() AS is_broker)));
create policy "read reservations in scope" on public.reservations as PERMISSIVE for SELECT to authenticated using ((( SELECT is_admin() AS is_admin) OR (client_id IN ( SELECT my_visible_client_ids() AS my_visible_client_ids)) OR ((NOT ( SELECT is_broker() AS is_broker)) AND (client_id IN ( SELECT my_broker_lead_client_ids() AS my_broker_lead_client_ids)))));
create policy "update reservations in scope" on public.reservations as PERMISSIVE for UPDATE to authenticated using ((( SELECT is_admin() AS is_admin) OR (( SELECT is_supervisor() AS is_supervisor) AND can_see_client(client_id)))) with check ((( SELECT is_admin() AS is_admin) OR (( SELECT is_supervisor() AS is_supervisor) AND can_see_client(client_id))));

-- ------------------------------------------------------------ Settings (configuration, as on production)
insert into public.crm_stages (id, name, stage_type, sort_order, probability, report_milestone, is_active) values
('5a000000-0000-4000-8000-000000000001','ليد','open',1,'10','lead',true),
('5a000000-0000-4000-8000-000000000002','اتصال','open',2,'25','contacted',true),
('5a000000-0000-4000-8000-000000000003','زيارة','open',3,'45','visit',true),
('5a000000-0000-4000-8000-000000000004','مناقشة العرض','open',4,'70','offer',true),
('5a000000-0000-4000-8000-000000000005','حجز','open',5,'90','reservation',true),
('5a000000-0000-4000-8000-000000000006','بيع','won',6,'100',null,true),
('5a000000-0000-4000-8000-000000000007','فشل البيع','lost',7,'0',null,true),
('5a000000-0000-4000-8000-000000000008','غير مؤهّل','closed',8,'0',null,true),
('5a000000-0000-4000-8000-000000000009','تعذّر الوصول','closed',9,'0',null,true);

insert into public.crm_settings (key, value, label) values
('neglected_days', '14', 'neglected_days'), ('week_start_dow', '6', 'week_start_dow'), ('dormant_days', '30', 'dormant_days');

insert into public.crm_metrics (code, source, predicate, agg, unit, numerator, denominator, sort_order,
                                name_ar, name_en, category, definition, formula, date_field, source_tables)
select v.*, v.code, v.code, 'test', '-', '-', '-', '-' from (values
('NEW_LEADS','events','r.event_type = ''lead_created''','count','count',null,null,10),
('QUALIFIED_LEADS','events','r.event_type = ''qualified''','count','count',null,null,20),
('TOTAL_ACTIVITIES','events','r.event_type = ''activity'' and r.counts_as_contact','count','count',null,null,100),
('WON_DEALS','events','r.event_type = ''stage_change'' and r.to_stage_type = ''won''','count','count',null,null,300),
('COMMERCIAL_LOST_DEALS','events','r.event_type = ''stage_change'' and r.to_stage_type = ''lost'' and public.crm_loss_class_of_event(r.id) = ''commercial''','count','count',null,null,311),
('CLOSED_COMMERCIAL','events','r.event_type = ''stage_change'' and (r.to_stage_type = ''won'' or (r.to_stage_type = ''lost'' and public.crm_loss_class_of_event(r.id) = ''commercial''))','count','count',null,null,316),
('WIN_RATE_COMMERCIAL','events','r.event_type = ''stage_change'' and (r.to_stage_type = ''won'' or (r.to_stage_type = ''lost'' and public.crm_loss_class_of_event(r.id) = ''commercial''))','ratio','pct','WON_DEALS','CLOSED_COMMERCIAL',321),
('REVENUE','events','r.event_type = ''stage_change'' and r.to_stage_type = ''won''','sum:value','money',null,null,330),
('AVG_DEAL_VALUE','events','r.event_type = ''stage_change'' and r.to_stage_type = ''won'' and r.value is not null','avg:value','money',null,null,340),
('AVG_SALES_CYCLE','events','r.event_type = ''stage_change'' and r.to_stage_type = ''won''','avg:cycle_days','days',null,null,350),
('RESERVATIONS','events','r.event_type = ''reservation''','count','count',null,null,360),
('SALES_COMPLETED','events','r.event_type = ''sale_completed''','count','count',null,null,370),
('TOTAL_LEADS','state','r.is_primary','count','count',null,null,500),
('OPEN_LEADS','state','r.is_primary and r.lead_open','count','count',null,null,510),
('QUALIFIED_NOW','state','r.is_primary and r.lead_open and r.is_qualified','count','count',null,null,515),
('OPEN_OPPORTUNITIES','state','r.opportunity_id is not null and r.stage_type = ''open''','count','count',null,null,520),
('AT_LEAD','state','r.stage_type = ''open'' and r.milestone = ''lead''','count','count',null,null,530),
('AT_CONTACTED','state','r.stage_type = ''open'' and r.milestone = ''contacted''','count','count',null,null,531),
('AT_VISIT','state','r.stage_type = ''open'' and r.milestone = ''visit''','count','count',null,null,532),
('AT_OFFER','state','r.stage_type = ''open'' and r.milestone = ''offer''','count','count',null,null,533),
('AT_RESERVATION','state','r.stage_type = ''open'' and r.milestone = ''reservation''','count','count',null,null,534),
('ACTIVE_RESERVATIONS','state','r.has_active_reservation','clients','count',null,null,535),
('WON_TOTAL','state','r.stage_type = ''won''','count','count',null,null,540),
('LOST_TOTAL','state','r.stage_type = ''lost''','count','count',null,null,541),
('CLOSED_NONCOMMERCIAL_TOTAL','state','r.stage_type = ''closed''','count','count',null,null,542),
('PIPELINE_VALUE','state','r.stage_type = ''open''','sum:expected_value','money',null,null,550),
('WEIGHTED_PIPELINE','state','r.stage_type = ''open''','sum:weighted_value','money',null,null,560),
('DUE_TODAY','state','r.due_today','count','count',null,null,600),
('OVERDUE','state','r.is_overdue','count','count',null,null,610),
('NO_NEXT_ACTION','state','r.stage_type = ''open'' and not r.has_next_action','count','count',null,null,620),
('NO_CONTACT','state','r.is_primary and r.lead_open and r.no_contact_ever','count','count',null,null,630),
('NEGLECTED','state','r.stage_type = ''open'' and r.is_neglected','count','count',null,null,640),
('DORMANT','state','r.stage_type = ''open'' and r.is_dormant','count','count',null,null,650),
('SLA_BREACH_OPEN','state','r.is_primary and r.sla_breach_open','count','count',null,null,660),
('UNASSIGNED','state','r.is_primary and r.is_unassigned','count','count',null,null,670)
) v(code, source, predicate, agg, unit, numerator, denominator, sort_order);

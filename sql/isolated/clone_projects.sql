-- ============================================================
-- بيئة معزولة لـ247 (بنك معلومات المشاريع) — نسخة **بنية فقط** من الإنتاج، تُحمَّل بعد clone_base و clone_marketing.
--
-- المصدر: فهرس الإنتاج الحيّ (قراءة فقط، ٢٠٢٦-١٢-٠٩):
--   • الجداول التي تقرؤها 247: units، payment_component_types، payment_plans، payment_plan_components،
--     broker_company_projects، broker_users — بأعمدتها وقيودها (PK/UNIQUE/CHECK). المفاتيح الأجنبية محذوفة.
--   • الدوالّ حرفياً (pg_get_functiondef): is_supervisor، can_manage_project، my_project_ids، can_read_all_crm،
--     my_broker_company، my_broker_projects، payment_plan_shares.
--   • سياسات القراءة كما على الإنتاج: projects «p236 read»، units «read units in scope»،
--     payment_plans «read payment plans»، payment_plan_components «p236 read» — كي تُختبر الدوالّ بصلاحية المستدعي.
-- ليست بديلاً عن تجربة على الإنتاج داخل معاملة متراجعة.
-- ============================================================

-- ------------------------------------------------------------ الجداول
create table public.units (
  id uuid not null default gen_random_uuid(),
  created_at timestamp with time zone not null default now(),
  created_by uuid default auth.uid(),
  project text not null,
  unit_code text,
  unit_type text not null default 'شقة'::text,
  governorate text,
  area text,
  space_m2 numeric,
  rooms integer,
  price numeric,
  status text not null default 'متاحة'::text,
  notes text,
  project_id uuid,
  node_id uuid,
  node_path text,
  bathrooms integer,
  land_area_m2 numeric,
  built_area_m2 numeric,
  floors_count integer,
  parking_spaces integer,
  price_per_m2 numeric,
  payment_plan text,
  blocked_reason text,
  sold_at date,
  attrs jsonb not null default '{}'::jsonb,
  constraint units_pkey primary key (id),
  constraint units_status_check check ((status = any (array['متاحة'::text, 'محجوزة'::text, 'مباعة'::text, 'موقوفة'::text])))
);

create table public.payment_component_types (
  code text not null,
  name_ar text not null,
  name_en text,
  anchors text[] not null,
  default_anchor text not null,
  repeats boolean not null default false,
  default_interval_months integer,
  default_offset_months integer not null default 0,
  phase text not null default 'any'::text,
  sort_order integer not null default 100,
  active boolean not null default true,
  constraint payment_component_types_pkey primary key (code)
);
insert into public.payment_component_types (code, name_ar, anchors, default_anchor, repeats, default_interval_months, sort_order) values
  ('signing',      'دفعة توقيع العقد',         '{contract,fixed_date}', 'contract',  false, null, 1),
  ('structure',    'دفعة إنجاز الهيكل',         '{structure}',           'structure', false, null, 2),
  ('annual',       'قسط سنوي',                  '{contract,fixed_date}', 'contract',  true,  12,   3),
  ('monthly_pre',  'قسط شهري قبل الاستلام',     '{contract,fixed_date}', 'contract',  true,  1,    4),
  ('handover',     'دفعة الاستلام',             '{handover}',            'handover',  false, null, 5),
  ('monthly_post', 'قسط شهري بعد الاستلام',     '{handover,fixed_date}', 'handover',  true,  1,    6);

create table public.payment_plans (
  id uuid not null default gen_random_uuid(),
  project_id uuid not null,
  name text not null,
  description text,
  currency text not null default 'IQD'::text,
  rounding_unit numeric(14,2) not null default 1000,
  effective_from date,
  effective_until date,
  status text not null default 'مسودة'::text,
  is_default boolean not null default false,
  structure_after_months integer,
  structure_date date,
  handover_after_months integer,
  handover_date date,
  status_reason text,
  created_by uuid default auth.uid(),
  submitted_by uuid,
  submitted_at timestamp with time zone,
  approved_by uuid,
  approved_at timestamp with time zone,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint payment_plans_pkey primary key (id),
  constraint payment_plans_status_check check ((status = any (array['مسودة'::text, 'بانتظار الاعتماد'::text, 'معتمدة'::text, 'موقوفة'::text, 'مؤرشفة'::text])))
);

create table public.payment_plan_components (
  id uuid not null default gen_random_uuid(),
  plan_id uuid not null,
  type_code text not null,
  sequence integer not null,
  label text,
  percentage numeric not null,
  installment_count integer not null default 1,
  interval_months integer,
  anchor text not null,
  offset_months integer not null default 0,
  start_date date,
  is_required boolean not null default true,
  enabled boolean not null default true,
  notes text,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  fills_remainder boolean not null default false,
  constraint payment_plan_components_pkey primary key (id),
  constraint payment_plan_components_anchor_check check ((anchor = any (array['contract'::text, 'structure'::text, 'handover'::text, 'fixed_date'::text])))
);

create table public.broker_users (
  user_id uuid not null,
  company_id uuid not null,
  is_active boolean not null default true,
  constraint broker_users_pkey primary key (user_id)
);

create table public.broker_company_projects (
  company_id uuid not null,
  project_id uuid not null,
  rm_id uuid,
  created_at timestamp with time zone not null default now(),
  units_scope text not null default 'الكل'::text,
  constraint broker_company_projects_pkey primary key (company_id, project_id)
);

-- ------------------------------------------------------------ الدوالّ (حرفياً من الإنتاج)
CREATE OR REPLACE FUNCTION public.is_supervisor()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(public.my_role() = 'supervisor', false);
$function$;

CREATE OR REPLACE FUNCTION public.can_manage_project(p uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.is_admin()
      or (public.is_supervisor() and p in (select id from public.my_supervised_projects()));
$function$;

CREATE OR REPLACE FUNCTION public.my_project_ids()
 RETURNS TABLE(id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select s.id from public.my_supervised_projects() s
  union
  select ep.project_id from public.employee_projects ep
   where ep.employee_id = public.my_employee_id()
  union
  select e.project_id from public.employees e
   where e.user_id = auth.uid() and e.project_id is not null;
$function$;

CREATE OR REPLACE FUNCTION public.can_read_all_crm()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.is_marketing() or public.is_viewer();
$function$;

CREATE OR REPLACE FUNCTION public.my_broker_company()
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select bu.company_id from public.broker_users bu
   where bu.user_id = auth.uid() and bu.is_active;
$function$;

CREATE OR REPLACE FUNCTION public.my_broker_projects()
 RETURNS TABLE(project_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select bcp.project_id from public.broker_company_projects bcp
   where bcp.company_id = public.my_broker_company();
$function$;

CREATE OR REPLACE FUNCTION public.payment_plan_shares(p_plan uuid)
 RETURNS TABLE(component_id uuid, contribution numeric, unit_pct numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with c as (
    select pc.id, pc.percentage, pc.installment_count, pc.fills_remainder
      from public.payment_plan_components pc
     where pc.plan_id = p_plan and pc.enabled
  ), fixed as (
    select coalesce(sum(c.percentage * c.installment_count) filter (where not c.fills_remainder), 0) as s
      from c
  )
  select c.id,
         case when c.fills_remainder then 100 - fixed.s
              else c.percentage * c.installment_count end,
         case when c.fills_remainder then round((100 - fixed.s)::numeric(65,30) / c.installment_count, 30)
              else c.percentage end
    from c cross join fixed;
$function$;

grant execute on function public.is_supervisor(), public.can_manage_project(uuid), public.my_project_ids(),
  public.can_read_all_crm(), public.my_broker_company(), public.my_broker_projects(), public.payment_plan_shares(uuid)
  to authenticated;
-- دوالّ clone_base التي تستدعيها السياسات أعلاه (على الإنتاج EXECUTE لـauthenticated)
grant execute on function public.is_admin(), public.is_broker(), public.my_role(), public.my_employee_id(),
  public.my_supervised_projects(), public.is_followup_manager(), public.my_account_active(), public.my_mkt_role(),
  public.is_marketing_manager(), public.can_manage_lead_intake(), public.is_marketing(), public.is_viewer()
  to authenticated;

-- ------------------------------------------------------------ سياسات القراءة (كما على الإنتاج)
alter table public.projects enable row level security;
create policy "p236 read" on public.projects for select to authenticated using (( SELECT is_admin() AS is_admin) OR
CASE
    WHEN ( SELECT is_broker() AS is_broker) THEN (id IN ( SELECT p.project_id
       FROM my_broker_projects() p(project_id)))
    ELSE (( SELECT is_admin() AS is_admin) OR ( SELECT is_followup_manager() AS is_followup_manager) OR (supervisor_id IS NULL) OR (id IN ( SELECT m.id
       FROM my_project_ids() m(id))) OR (id IN ( SELECT bcp.project_id
       FROM broker_company_projects bcp
      WHERE (bcp.rm_id = ( SELECT my_employee_id() AS my_employee_id)))))
END);

alter table public.units enable row level security;
create policy "read units in scope" on public.units for select to authenticated using (
CASE
    WHEN ( SELECT is_broker() AS is_broker) THEN false
    ELSE (( SELECT is_admin() AS is_admin) OR ( SELECT can_read_all_crm() AS can_read_all_crm) OR (project_id IS NULL) OR (project_id IN ( SELECT m.id
       FROM my_project_ids() m(id))) OR (EXISTS ( SELECT 1
       FROM projects p
      WHERE ((p.id = units.project_id) AND (p.supervisor_id IS NULL)))) OR (project_id IN ( SELECT bcp.project_id
       FROM broker_company_projects bcp
      WHERE (bcp.rm_id = ( SELECT my_employee_id() AS my_employee_id)))))
END);

alter table public.payment_plans enable row level security;
-- على الإنتاج: ... OR payment_plan_can_approve() OR payment_plan_can_edit(project_id). هنا: المعتمدة للجميع + المدير.
create policy "read payment plans" on public.payment_plans for select to authenticated using (
  ((status = 'معتمدة'::text) AND (project_id IN ( SELECT p.id FROM projects p))) OR ( SELECT is_admin() AS is_admin));

alter table public.payment_plan_components enable row level security;
create policy "p236 read" on public.payment_plan_components for select to authenticated using (
  (plan_id IN ( SELECT pp.id FROM payment_plans pp)));

alter table public.payment_component_types enable row level security;
create policy "read component types" on public.payment_component_types for select to authenticated using (true);

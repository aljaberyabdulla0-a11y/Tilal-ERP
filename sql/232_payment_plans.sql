-- ============================================================
-- تلال ERP — 232: خطط الدفع وحاسبة الأقساط (أداة عرض للمبيعات)
-- انسخ هذا الملف كاملاً والصقه في: Supabase ← SQL Editor ← New query ← Run
-- ثم شغّل اختباراته:  select * from tests.run_payment_plans();   (232b)
--
-- ===== النطاق — قرار المالك 2026-11-29 =====
--
-- أداة يعرضها موظف المبيعات على الزبون ليشرح طريقة الدفع. **لا تمرّ
-- بالنظام المحاسبي**: لا قيد، ولا فاتورة، ولا تحصيل، ولا جدول يُحفظ
-- على صفقة. يبقى المبدأ الحاكم من sql/056 كما هو: تلال وسيط لا بائع،
-- وأقساط المشتري شأن المطوّر.
--
-- ما تضيفه:
--   ١) payment_component_types — أنواع الدفعات صفوفٌ لا قائمة في الكود.
--      نوع جديد = صفّ واحد، والمحرّك لا يتغيّر.
--   ٢) payment_plans — خطط لكل مشروع بدورة: مسودة ← بانتظار الاعتماد
--      ← معتمدة ← موقوفة/مؤرشفة. المبيعات ترى المعتمدة وحدها.
--   ٣) payment_plan_components — عناصر الخطة: نسبة القسط الواحد × العدد،
--      وشرط الاستحقاق (العقد / الهيكل / الاستلام / تاريخ محدد) والإزاحة
--      والفاصل بالأشهر.
--   ٤) payment_plan_issues(plan) — أخطاء الخطة بلغة المستخدم ونوع الدفعة.
--   ٥) payment_plan_quote(plan, price, discount, date) — الاحتساب كلّه في
--      القاعدة، والواجهة تعرض فقط.
--   ٦) payment_plan_transition(plan, to, reason) — تغيير الحالة الوحيد.
--
-- ===== قواعد الاحتساب (موثّقة لأنها قرارات مالية) =====
--
--   • النسبة المدخلة = نسبة **القسط الواحد** من السعر. 0.5٪ × 24 = 12٪.
--     لا تُقسم على عدد الأشهر.
--   • مجموع (النسبة × العدد) للعناصر المفعّلة يجب أن يساوي 100 تماماً.
--   • السعر التعاقدي للمعاينة = السعر الأساسي − الخصم.
--   • القيمة الدقيقة = السعر × النسبة ÷ 100 (NUMERIC بلا تقريب، تُعرض).
--   • القيمة المعروضة = الدقيقة مقرّبةً لأقرب rounding_unit (افتراضي
--     1,000 د.ع، لكل خطة)، والتقريب نصفٌ إلى الأعلى.
--   • فرق التقريب كلّه يُحمَّل على **آخر قسط في ترتيب الخطة**، فمجموع
--     الجدول = السعر التعاقدي بالضبط ولا يبقى فرق غير مفسَّر.
--   • التاريخ = تاريخ المرساة + (الإزاحة + رقم القسط × الفاصل) شهراً،
--     ويُحسب كل قسط من المرساة مباشرة لا من القسط الذي قبله، فلا ينجرف
--     اليوم: 31/1 ← 28 أو 29/2 ← 31/3. و29/2 في سنة غير كبيسة ← 28/2.
--   • السنوي بالذكرى: مرساة العقد، إزاحة 12، فاصل 12.
--   • الهيكل والاستلام حدثان: إن حدّدت الخطة موعداً متوقعاً (تاريخاً أو
--     «بعد N شهراً من العقد») ظهر تاريخ تقديري، وإلا «عند الحدث».
--
-- ===== الصلاحيات (نظام 146 القائم، لا أدوار جديدة) =====
--   وحدة جديدة في app_modules: payment_plans
--     create  — كتابة المسودّات وإرسالها (ومعه مشرف المشروع عبر
--               can_manage_project، كما في الوحدات)
--     approve — الاعتماد والإيقاف والأرشفة والإرجاع (والمدير دائماً)
--   القراءة: المعتمدة لكل من يرى المشروع (سياسة projects نفسها)،
--   والمسودّات لمن يكتبها أو يعتمدها.
--
-- ⚠️ إضافي بالكامل: لا يحذف ولا يعدّل جدولاً أو دالة قائمة.
--    units.payment_plan (نصّ حرّ) يبقى كما هو.
-- آمن لإعادة التشغيل. يتطلب: 044، 058، 146.
-- ============================================================


-- ------------------------------------------------------------
-- 1) أنواع الدفعات
-- ------------------------------------------------------------
create table if not exists public.payment_component_types (
  code            text primary key check (code ~ '^[a-z][a-z0-9_]{1,40}$'),
  name_ar         text not null check (btrim(name_ar) <> ''),
  name_en         text,
  anchors         text[] not null
                  check (anchors <> '{}' and anchors <@ array['contract','structure','handover','fixed_date']::text[]),
  default_anchor  text not null,
  repeats         boolean not null default false,
  default_interval_months int check (default_interval_months between 1 and 120),
  default_offset_months   int not null default 0 check (default_offset_months between 0 and 600),
  phase           text not null default 'any'
                  check (phase in ('any', 'before_handover', 'after_handover')),
  sort_order      int not null default 100,
  active          boolean not null default true,
  constraint pct_default_anchor_allowed check (default_anchor = any (anchors)),
  constraint pct_repeat_interval check (not repeats or default_interval_months is not null)
);

comment on table public.payment_component_types is
  'أنواع دفعات خطط الدفع (232). anchors = شروط الاستحقاق المسموحة؛ phase يربط النوع بموعد الاستلام للتحقق.';

insert into public.payment_component_types
  (code, name_ar, name_en, anchors, default_anchor, repeats, default_interval_months, default_offset_months, phase, sort_order)
values
  ('signing',      'دفعة توقيع العقد',          'Contract Signing Payment',        '{contract,fixed_date}',            'contract',  false, null, 0,  'before_handover', 1),
  ('structure',    'دفعة إنجاز الهيكل',          'Structure Completion Payment',    '{structure}',                      'structure', false, null, 0,  'before_handover', 2),
  ('annual',       'قسط سنوي',                   'Annual Installment',              '{contract,fixed_date}',            'contract',  true,  12,   12, 'any',             3),
  ('monthly_pre',  'قسط شهري قبل الاستلام',      'Monthly Installment Before Handover', '{contract,fixed_date}',        'contract',  true,  1,    1,  'before_handover', 4),
  ('handover',     'دفعة الاستلام',              'Handover Payment',                '{handover}',                       'handover',  false, null, 0,  'any',             5),
  ('monthly_post', 'قسط شهري بعد الاستلام',      'Monthly Installment After Handover', '{handover,fixed_date}',         'handover',  true,  1,    1,  'after_handover',  6)
on conflict (code) do nothing;


-- ------------------------------------------------------------
-- 2) الخطط
-- ------------------------------------------------------------
create table if not exists public.payment_plans (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references public.projects(id) on delete cascade,
  name            text not null check (btrim(name) <> ''),
  description     text,
  currency        text not null default 'IQD' check (currency ~ '^[A-Z]{3}$'),
  rounding_unit   numeric(14,2) not null default 1000 check (rounding_unit > 0),
  effective_from  date,
  effective_until date,
  status          text not null default 'مسودة'
                  check (status in ('مسودة', 'بانتظار الاعتماد', 'معتمدة', 'موقوفة', 'مؤرشفة')),
  is_default      boolean not null default false,
  -- موعدا الحدثين المتوقعان: تاريخ ثابت أو عدد أشهر من العقد، لا الاثنان
  structure_after_months int check (structure_after_months between 0 and 600),
  structure_date  date,
  handover_after_months  int check (handover_after_months between 0 and 600),
  handover_date   date,
  status_reason   text,
  created_by      uuid default auth.uid() references auth.users(id) on delete set null,
  submitted_by    uuid references auth.users(id) on delete set null,
  submitted_at    timestamptz,
  approved_by     uuid references auth.users(id) on delete set null,
  approved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint pp_effective_order check (effective_until is null or effective_from is null or effective_until >= effective_from),
  constraint pp_structure_one check (structure_after_months is null or structure_date is null),
  constraint pp_handover_one  check (handover_after_months is null or handover_date is null)
);

comment on table public.payment_plans is
  'خطط دفع المشروع (232) — أداة عرض للمبيعات، لا تُرحَّل ولا تُحصَّل. المعتمدة وحدها تظهر في الحاسبة.';

create index if not exists idx_payment_plans_project on public.payment_plans(project_id, status);
create unique index if not exists uq_payment_plans_name
  on public.payment_plans(project_id, lower(btrim(name))) where status <> 'مؤرشفة';
create unique index if not exists uq_payment_plans_default
  on public.payment_plans(project_id) where is_default and status <> 'مؤرشفة';


-- ------------------------------------------------------------
-- 3) عناصر الخطة
-- ------------------------------------------------------------
create table if not exists public.payment_plan_components (
  id                uuid primary key default gen_random_uuid(),
  plan_id           uuid not null references public.payment_plans(id) on delete cascade,
  type_code         text not null references public.payment_component_types(code) on update cascade,
  sequence          int  not null check (sequence between 1 and 999),
  label             text,
  percentage        numeric(9,4) not null check (percentage > 0 and percentage <= 100),
  installment_count int  not null default 1 check (installment_count between 1 and 600),
  interval_months   int  check (interval_months between 1 and 120),
  anchor            text not null check (anchor in ('contract', 'structure', 'handover', 'fixed_date')),
  offset_months     int  not null default 0 check (offset_months between 0 and 600),
  start_date        date,
  is_required       boolean not null default true,
  enabled           boolean not null default true,
  notes             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint ppc_sequence_unique unique (plan_id, sequence) deferrable initially deferred
);

comment on column public.payment_plan_components.percentage is
  'نسبة القسط الواحد من السعر التعاقدي — لا تُقسم على العدد. الإسهام في الخطة = percentage × installment_count.';

create index if not exists idx_payment_plan_components_plan on public.payment_plan_components(plan_id, sequence);


-- ------------------------------------------------------------
-- 4) من يكتب ومن يعتمد
-- ------------------------------------------------------------
create or replace function public.payment_plan_can_edit(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_account_active(), false)
     and (public.can_manage_project(p_project) or public.has_permission('payment_plans', 'create'));
$$;

create or replace function public.payment_plan_can_approve()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.my_account_active(), false)
     and (public.is_admin() or public.has_permission('payment_plans', 'approve'));
$$;

comment on function public.payment_plan_can_edit(uuid) is
  'كتابة مسودّات خطط الدفع: مشرف المشروع (can_manage_project) أو صاحب payment_plans.create (232).';
comment on function public.payment_plan_can_approve() is
  'اعتماد خطط الدفع وإيقافها وأرشفتها: المدير أو صاحب payment_plans.approve (232).';


-- ------------------------------------------------------------
-- 5) الحرّاس — المعتمدة لا تُعدَّل، والحالة لا تتغيّر إلا بالدالة
-- ------------------------------------------------------------
create or replace function public.payment_plans_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  v_transition boolean := coalesce(current_setting('tilal.plan_transition', true), '') = 'on';
begin
  if tg_op = 'INSERT' then
    -- الخطة تولد مسودة دائماً، أيّاً كان ما أُرسل
    new.status       := 'مسودة';
    new.submitted_by := null; new.submitted_at := null;
    new.approved_by  := null; new.approved_at  := null;
    new.status_reason := null;
    new.name := btrim(new.name);
    return new;
  end if;

  new.updated_at := now();
  if v_transition then
    return new;
  end if;

  if new.status is distinct from old.status
     or new.submitted_by is distinct from old.submitted_by or new.submitted_at is distinct from old.submitted_at
     or new.approved_by  is distinct from old.approved_by  or new.approved_at  is distinct from old.approved_at
     or new.status_reason is distinct from old.status_reason
     or new.created_by is distinct from old.created_by then
    raise exception 'حالة الخطة تتغيّر من أزرار الاعتماد فقط';
  end if;

  if new.project_id is distinct from old.project_id then
    raise exception 'لا تُنقل خطة الدفع إلى مشروع آخر';
  end if;

  -- خارج المسودة: «الافتراضية» وحدها تتبدّل
  if old.status <> 'مسودة' and (
       new.name is distinct from old.name or new.description is distinct from old.description
    or new.currency is distinct from old.currency or new.rounding_unit is distinct from old.rounding_unit
    or new.effective_from is distinct from old.effective_from or new.effective_until is distinct from old.effective_until
    or new.structure_after_months is distinct from old.structure_after_months
    or new.structure_date is distinct from old.structure_date
    or new.handover_after_months is distinct from old.handover_after_months
    or new.handover_date is distinct from old.handover_date) then
    raise exception 'الخطة «%» ليست مسودة — أرجِعها إلى مسودة لتعديلها', old.status;
  end if;

  if old.status = 'مؤرشفة' and new.is_default then
    raise exception 'الخطة المؤرشفة لا تكون افتراضية';
  end if;

  new.name := btrim(new.name);
  return new;
end $$;

drop trigger if exists trg_payment_plans_guard on public.payment_plans;
create trigger trg_payment_plans_guard
  before insert or update on public.payment_plans
  for each row execute function public.payment_plans_guard();

-- العناصر تُكتب في المسودة فقط. definer ليقرأ حالة الخطة بلا RLS: خطة لا
-- يراها الكاتب لا تُفسَّر «محذوفة» فتُفتح. لا يكتب شيئاً.
create or replace function public.payment_plan_components_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_status text; v_plan uuid;
begin
  v_plan := case when tg_op = 'DELETE' then old.plan_id else new.plan_id end;
  select status into v_status from public.payment_plans where id = v_plan;

  -- حذف الخطة كلّها يحذف عناصرها بالتتابع — الخطة لم تعد موجودة
  if v_status is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if v_status <> 'مسودة' then
    raise exception 'عناصر الخطة تُعدَّل في المسودة فقط (الحالة الآن: %)', v_status;
  end if;

  if tg_op = 'UPDATE' and new.plan_id is distinct from old.plan_id then
    raise exception 'لا يُنقل عنصر من خطة إلى أخرى';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_payment_plan_components_guard on public.payment_plan_components;
create trigger trg_payment_plan_components_guard
  before insert or update or delete on public.payment_plan_components
  for each row execute function public.payment_plan_components_guard();


-- ------------------------------------------------------------
-- 6) حماية الصفوف
-- ------------------------------------------------------------
alter table public.payment_component_types  enable row level security;
alter table public.payment_plans            enable row level security;
alter table public.payment_plan_components  enable row level security;

drop policy if exists "read payment component types" on public.payment_component_types;
create policy "read payment component types" on public.payment_component_types
  for select to authenticated using (true);
drop policy if exists "admin manages payment component types" on public.payment_component_types;
create policy "admin manages payment component types" on public.payment_component_types
  for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- المعتمدة لمن يرى المشروع (سياسة projects تُطبَّق داخل الاستعلام الفرعي)،
-- والباقي لمن يكتب في المشروع أو يعتمد
drop policy if exists "read payment plans" on public.payment_plans;
create policy "read payment plans" on public.payment_plans
  for select to authenticated
  using (
    (status = 'معتمدة' and project_id in (select p.id from public.projects p))
    or (select public.payment_plan_can_approve())
    or public.payment_plan_can_edit(project_id)
  );

drop policy if exists "insert payment plans" on public.payment_plans;
create policy "insert payment plans" on public.payment_plans
  for insert to authenticated
  with check (public.payment_plan_can_edit(project_id));

drop policy if exists "update payment plans" on public.payment_plans;
create policy "update payment plans" on public.payment_plans
  for update to authenticated
  using (public.payment_plan_can_edit(project_id) or (select public.payment_plan_can_approve()))
  with check (public.payment_plan_can_edit(project_id) or (select public.payment_plan_can_approve()));

-- الحذف لمسودة لم تُعتمد قطّ؛ ما اعتُمد يومًا يُؤرشف ولا يُحذف
drop policy if exists "delete draft payment plans" on public.payment_plans;
create policy "delete draft payment plans" on public.payment_plans
  for delete to authenticated
  using (status = 'مسودة' and approved_at is null and public.payment_plan_can_edit(project_id));

drop policy if exists "read payment plan components" on public.payment_plan_components;
create policy "read payment plan components" on public.payment_plan_components
  for select to authenticated
  using (plan_id in (select pp.id from public.payment_plans pp));

drop policy if exists "write payment plan components" on public.payment_plan_components;
create policy "write payment plan components" on public.payment_plan_components
  for all to authenticated
  using (exists (select 1 from public.payment_plans pp
                  where pp.id = plan_id and public.payment_plan_can_edit(pp.project_id)))
  with check (exists (select 1 from public.payment_plans pp
                       where pp.id = plan_id and public.payment_plan_can_edit(pp.project_id)));

grant select on public.payment_component_types to authenticated;
grant select, insert, update, delete on public.payment_plans, public.payment_plan_components to authenticated;
revoke all on public.payment_component_types, public.payment_plans, public.payment_plan_components from anon;


-- ------------------------------------------------------------
-- 7) التحقق — أخطاء بلغة المستخدم، مع نوع الدفعة المسبّبة
-- ------------------------------------------------------------
create or replace function public.payment_plan_issues(p_plan uuid)
returns table (component_id uuid, sequence int, type_name text, message text)
language plpgsql stable security invoker set search_path = public as $$
declare
  pl      public.payment_plans%rowtype;
  c       record;
  v_total numeric := 0;
  v_n     int := 0;
  v_last  int;
begin
  select * into pl from public.payment_plans where id = p_plan;
  if not found then
    return query select null::uuid, null::int, null::text, 'الخطة غير موجودة أو غير متاحة لك'::text;
    return;
  end if;

  -- موعدا الحدثين: الهيكل لا يأتي بعد الاستلام
  if pl.structure_after_months is not null and pl.handover_after_months is not null
     and pl.structure_after_months > pl.handover_after_months then
    return query select null::uuid, null::int, null::text,
      'موعد إنجاز الهيكل المتوقع يقع بعد موعد الاستلام'::text;
  end if;
  if pl.structure_date is not null and pl.handover_date is not null and pl.structure_date > pl.handover_date then
    return query select null::uuid, null::int, null::text,
      'تاريخ إنجاز الهيكل المتوقع يقع بعد تاريخ الاستلام'::text;
  end if;

  for c in
    select pc.*, t.name_ar, t.repeats, t.anchors, t.phase, t.active
      from public.payment_plan_components pc
      join public.payment_component_types t on t.code = pc.type_code
     where pc.plan_id = p_plan and pc.enabled
     order by pc.sequence
  loop
    v_n := v_n + 1;
    v_total := v_total + c.percentage * c.installment_count;
    v_last := c.offset_months + (c.installment_count - 1) * coalesce(c.interval_months, 0);

    if not c.active then
      return query select c.id, c.sequence, c.name_ar, 'نوع الدفعة موقوف ولا يُستعمل في خطة جديدة'::text;
    end if;
    if not (c.anchor = any (c.anchors)) then
      return query select c.id, c.sequence, c.name_ar, 'شرط الاستحقاق المختار غير مسموح لهذا النوع'::text;
    end if;
    if not c.repeats and c.installment_count <> 1 then
      return query select c.id, c.sequence, c.name_ar, 'هذه الدفعة تُستحقّ مرة واحدة — عدد الأقساط يجب أن يكون 1'::text;
    end if;
    if c.repeats and c.interval_months is null then
      return query select c.id, c.sequence, c.name_ar, 'حدّد الفاصل بين الأقساط بالأشهر'::text;
    end if;
    if c.installment_count > 1 and c.interval_months is null then
      return query select c.id, c.sequence, c.name_ar, 'أقساط متكرّرة بلا فاصل بالأشهر'::text;
    end if;
    if c.anchor = 'fixed_date' and c.start_date is null then
      return query select c.id, c.sequence, c.name_ar, 'حدّد تاريخ أول استحقاق'::text;
    end if;
    if c.anchor = 'fixed_date' and c.start_date is not null
       and pl.effective_from is not null and c.start_date < pl.effective_from then
      return query select c.id, c.sequence, c.name_ar, 'تاريخ أول استحقاق يسبق بداية سريان الخطة'::text;
    end if;

    -- قبل الاستلام: آخر قسط لا يتجاوز موعد الاستلام المتوقع
    if c.phase = 'before_handover' and c.anchor = 'contract'
       and pl.handover_after_months is not null and v_last > pl.handover_after_months then
      return query select c.id, c.sequence, c.name_ar,
        format('آخر قسط يقع في الشهر %s بعد العقد، والاستلام متوقع في الشهر %s', v_last, pl.handover_after_months);
    end if;
    if c.phase = 'before_handover' and c.anchor = 'fixed_date' and c.start_date is not null
       and pl.handover_date is not null
       and (c.start_date + make_interval(months => (c.installment_count - 1) * coalesce(c.interval_months, 0)))::date > pl.handover_date then
      return query select c.id, c.sequence, c.name_ar, 'آخر قسط يقع بعد تاريخ الاستلام المتوقع'::text;
    end if;
    if c.phase = 'before_handover' and c.anchor = 'structure'
       and pl.structure_after_months is not null and pl.handover_after_months is not null
       and pl.structure_after_months + v_last > pl.handover_after_months then
      return query select c.id, c.sequence, c.name_ar, 'الدفعة تقع بعد موعد الاستلام المتوقع'::text;
    end if;
    -- بعد الاستلام: لا يبدأ قبله
    if c.phase = 'after_handover' and c.anchor = 'fixed_date' and c.start_date is not null
       and pl.handover_date is not null and c.start_date < pl.handover_date then
      return query select c.id, c.sequence, c.name_ar, 'أقساط ما بعد الاستلام تبدأ قبل تاريخ الاستلام المتوقع'::text;
    end if;
  end loop;

  if v_n = 0 then
    return query select null::uuid, null::int, null::text, 'الخطة بلا دفعات مفعّلة'::text;
    return;
  end if;

  if v_total <> 100 then
    return query select null::uuid, null::int, null::text,
      format('مجموع الالتزامات %s٪ (النسبة × العدد لكل دفعة) — يجب أن يساوي 100٪ تماماً',
             trim(trailing '.' from trim(trailing '0' from v_total::text)));
  end if;
end $$;

comment on function public.payment_plan_issues(uuid) is
  'أخطاء خطة الدفع: المجموع ≠ 100٪ (النسبة × العدد)، عدد/فاصل غير صالح، شرط استحقاق غير مسموح، تعارض مع موعد الاستلام (232).';


-- ------------------------------------------------------------
-- 8) الاحتساب — كلّه هنا، والواجهة تعرض
-- ------------------------------------------------------------
create or replace function public.payment_plan_quote(
  p_plan          uuid,
  p_base_price    numeric,
  p_discount      numeric default 0,
  p_contract_date date    default null
) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  pl        public.payment_plans%rowtype;
  v_project text;
  v_date    date := coalesce(p_contract_date, (now() at time zone 'Asia/Baghdad')::date);
  v_disc    numeric := coalesce(p_discount, 0);
  v_price   numeric;
  v_struct  date;
  v_hand    date;
  v_issues  jsonb;
  v_warn    jsonb := '[]'::jsonb;
  v_rows    jsonb;
  v_totals  jsonb;
  v_sum     numeric;
  v_pct     numeric;
  v_n       int;
  v_last    numeric;
  v_adjust  numeric;
begin
  select * into pl from public.payment_plans where id = p_plan;
  if not found then
    raise exception 'الخطة غير موجودة أو غير متاحة لك';
  end if;
  select name into v_project from public.projects where id = pl.project_id;

  if p_base_price is null or p_base_price <= 0 then
    raise exception 'أدخل سعر الوحدة — لا تُحتسب خطة بلا سعر';
  end if;
  if p_base_price >= 1e15 then
    raise exception 'السعر خارج النطاق المعقول';
  end if;
  if v_disc < 0 then
    raise exception 'الخصم لا يكون سالباً';
  end if;
  if v_disc >= p_base_price then
    raise exception 'الخصم يساوي السعر أو يتجاوزه';
  end if;
  v_price := p_base_price - v_disc;
  if v_price < pl.rounding_unit then
    raise exception 'السعر التعاقدي أقل من وحدة التقريب (%)', pl.rounding_unit;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'component_id', i.component_id, 'sequence', i.sequence,
           'type_name', i.type_name, 'message', i.message)), '[]'::jsonb)
    into v_issues
    from public.payment_plan_issues(p_plan) i;

  if pl.status <> 'معتمدة' then
    v_warn := v_warn || jsonb_build_array(format('معاينة فقط — الخطة «%s» ولا تُعرض على الزبون', pl.status));
  end if;
  if pl.effective_from is not null and v_date < pl.effective_from then
    v_warn := v_warn || jsonb_build_array(format('الخطة لا تسري قبل %s', to_char(pl.effective_from, 'DD/MM/YYYY')));
  end if;
  if pl.effective_until is not null and v_date > pl.effective_until then
    v_warn := v_warn || jsonb_build_array(format('انتهى سريان الخطة في %s', to_char(pl.effective_until, 'DD/MM/YYYY')));
  end if;

  v_struct := coalesce(pl.structure_date,
                       (v_date + make_interval(months => pl.structure_after_months))::date);
  v_hand   := coalesce(pl.handover_date,
                       (v_date + make_interval(months => pl.handover_after_months))::date);

  -- خطة فيها خطأ لا تُحتسب: الرقم الخاطئ أسوأ من لا رقم
  if jsonb_array_length(v_issues) > 0 then
    return jsonb_build_object(
      'plan', jsonb_build_object('id', pl.id, 'name', pl.name, 'status', pl.status,
                                 'currency', pl.currency, 'rounding_unit', pl.rounding_unit,
                                 'project', v_project),
      'base_price', p_base_price, 'discount', v_disc, 'contract_price', v_price,
      'contract_date', v_date, 'issues', v_issues, 'warnings', v_warn,
      'rows', '[]'::jsonb, 'totals', '[]'::jsonb,
      'total_percentage', null, 'total_amount', null, 'installments_count', 0,
      'remaining', v_price, 'rounding_adjustment', 0);
  end if;

  with c as (
    select pc.*, t.name_ar, t.sort_order as type_sort
      from public.payment_plan_components pc
      join public.payment_component_types t on t.code = pc.type_code
     where pc.plan_id = p_plan and pc.enabled
  ), g as (
    select c.*, k,
           c.offset_months + k * coalesce(c.interval_months, 0) as m,
           case c.anchor
             when 'contract'  then v_date
             when 'structure' then v_struct
             when 'handover'  then v_hand
             else c.start_date
           end as anchor_date
      from c cross join lateral generate_series(0, c.installment_count - 1) k
  ), r as (
    select g.*,
           row_number() over (order by g.sequence, g.k) as nr,
           count(*)     over ()                         as n,
           (g.anchor_date + make_interval(months => g.m))::date as due,
           v_price * g.percentage / 100                         as exact,
           round(v_price * g.percentage / 100 / pl.rounding_unit) * pl.rounding_unit as amt
      from g
  ), f as (
    select r.*,
           case when r.nr = r.n then v_price - (sum(r.amt) over () - r.amt) else r.amt end as amount
      from r
  )
  select
    jsonb_agg(jsonb_build_object(
      'nr', f.nr,
      'component_id', f.id,
      'type_code', f.type_code,
      'type_name', f.name_ar,
      'label', coalesce(nullif(btrim(f.label), ''), f.name_ar),
      'index', f.k + 1,
      'of', f.installment_count,
      'percentage', f.percentage,
      'anchor', f.anchor,
      'due_date', f.due,
      'estimated', f.anchor in ('structure', 'handover') and f.due is not null,
      'due_label', case
         when f.due is not null then null
         when f.anchor = 'structure' then 'عند إنجاز الهيكل' || case when f.m > 0 then format(' + %s شهر', f.m) else '' end
         when f.anchor = 'handover'  then 'عند الاستلام'     || case when f.m > 0 then format(' + %s شهر', f.m) else '' end
         else 'غير محدد' end,
      'status', case when f.due is null then 'بانتظار الحدث' else 'مجدول' end,
      'exact_amount', trim_scale(f.exact),
      'amount', trim_scale(f.amount),
      'is_required', f.is_required
    ) order by f.nr),
    sum(f.amount), sum(f.percentage), count(*),
    max(f.amount) filter (where f.nr = f.n),
    max(f.amount - f.exact) filter (where f.nr = f.n)
    into v_rows, v_sum, v_pct, v_n, v_last, v_adjust
    from f;

  if v_last is null or v_last <= 0 then
    raise exception 'فرق التقريب أكبر من آخر قسط — صغّر وحدة التقريب لهذه الخطة';
  end if;

  select jsonb_agg(jsonb_build_object(
           'type_code', x.type_code, 'type_name', x.name_ar,
           'count', x.cnt, 'percentage', trim_scale(x.pct), 'amount', trim_scale(x.amt)) order by x.type_sort, x.first_seq)
    into v_totals
    from (
      -- من صفوف الجدول نفسها: ما يُجمع هنا هو ما يراه الزبون سطراً سطراً
      select e->>'type_code' as type_code, e->>'type_name' as name_ar,
             min(t.sort_order) as type_sort, min((e->>'nr')::int) as first_seq,
             count(*) as cnt,
             sum((e->>'percentage')::numeric) as pct,
             sum((e->>'amount')::numeric) as amt
        from jsonb_array_elements(v_rows) e
        join public.payment_component_types t on t.code = e->>'type_code'
       group by e->>'type_code', e->>'type_name'
    ) x;

  return jsonb_build_object(
    'plan', jsonb_build_object('id', pl.id, 'name', pl.name, 'status', pl.status,
                               'currency', pl.currency, 'rounding_unit', pl.rounding_unit,
                               'project', v_project, 'description', pl.description),
    'base_price', p_base_price,
    'discount', v_disc,
    'contract_price', v_price,
    'contract_date', v_date,
    'structure_date', v_struct,
    'handover_date', v_hand,
    'issues', v_issues,
    'warnings', v_warn,
    'rows', v_rows,
    'totals', coalesce(v_totals, '[]'::jsonb),
    'total_percentage', (select sum(c.percentage * c.installment_count)
                           from public.payment_plan_components c
                          where c.plan_id = p_plan and c.enabled),
    'total_amount', v_sum,
    'installments_count', v_n,
    'remaining', v_price - v_sum,
    'rounding_adjustment', v_adjust
  );
end $$;

comment on function public.payment_plan_quote(uuid, numeric, numeric, date) is
  'جدول أقساط للعرض (232): السعر − الخصم، كل قسط = السعر × النسبة ÷ 100 مقرّباً لوحدة الخطة، والفرق على آخر قسط. لا يُحفظ شيء.';


-- ------------------------------------------------------------
-- 9) دورة الحالة — الطريق الوحيد لتغييرها
--
-- security definer لسبب واحد: الحارس يمنع تغيير الحالة بالتحديث
-- المباشر، والدالة تفتحه بعلامة جلسة محلية بعد أن تتحقّق بنفسها من
-- الصلاحية. لا تكتب إلا صفّ الخطة المعنيّة.
-- ------------------------------------------------------------
create or replace function public.payment_plan_transition(p_plan uuid, p_to text, p_reason text default null)
returns text
language plpgsql security definer set search_path = public as $$
declare
  pl        public.payment_plans%rowtype;
  v_edit    boolean;
  v_approve boolean := public.payment_plan_can_approve();
  v_reason  text := nullif(btrim(coalesce(p_reason, '')), '');
  v_err     text;
begin
  select * into pl from public.payment_plans where id = p_plan for update;
  if not found then raise exception 'الخطة غير موجودة'; end if;
  v_edit := public.payment_plan_can_edit(pl.project_id);

  if not (v_edit or v_approve) then
    raise exception 'لا تملك صلاحية على خطط دفع هذا المشروع';
  end if;
  if p_to = pl.status then
    raise exception 'الخطة «%» أصلاً', pl.status;
  end if;

  -- الانتقالات المسموحة ومن يملكها
  if (pl.status, p_to) in (('مسودة', 'بانتظار الاعتماد')) then
    if not (v_edit or v_approve) then raise exception 'لا تملك إرسال الخطة للاعتماد'; end if;
  elsif (pl.status, p_to) in (('بانتظار الاعتماد', 'مسودة')) then
    null; -- الكاتب يسحبها، والمعتمِد يردّها
  elsif (pl.status, p_to) in (('بانتظار الاعتماد', 'معتمدة'), ('موقوفة', 'معتمدة'),
                              ('معتمدة', 'موقوفة'), ('موقوفة', 'مسودة'),
                              ('مسودة', 'مؤرشفة'), ('معتمدة', 'مؤرشفة'), ('موقوفة', 'مؤرشفة')) then
    if not v_approve then raise exception 'الاعتماد والإيقاف والأرشفة لمن يملك صلاحية الاعتماد'; end if;
  else
    raise exception 'لا يجوز نقل الخطة من «%» إلى «%»', pl.status, coalesce(p_to, '—');
  end if;

  if p_to in ('موقوفة', 'مؤرشفة') and v_reason is null then
    raise exception 'اكتب سبب % الخطة', case when p_to = 'موقوفة' then 'إيقاف' else 'أرشفة' end;
  end if;
  if pl.status = 'بانتظار الاعتماد' and p_to = 'مسودة' and v_approve and not v_edit and v_reason is null then
    raise exception 'اكتب سبب إرجاع الخطة';
  end if;

  -- لا اعتماد ولا إرسال لخطة فيها خطأ
  if p_to in ('بانتظار الاعتماد', 'معتمدة') then
    select string_agg(coalesce(i.type_name || ': ', '') || i.message, ' • ') into v_err
      from public.payment_plan_issues(p_plan) i;
    if v_err is not null then
      raise exception 'الخطة فيها أخطاء: %', v_err;
    end if;
  end if;

  perform set_config('tilal.plan_transition', 'on', true);
  update public.payment_plans set
    status        = p_to,
    status_reason = v_reason,
    submitted_by  = case when p_to = 'بانتظار الاعتماد' then auth.uid() else submitted_by end,
    submitted_at  = case when p_to = 'بانتظار الاعتماد' then now() else submitted_at end,
    approved_by   = case when p_to = 'معتمدة' then auth.uid() else approved_by end,
    approved_at   = case when p_to = 'معتمدة' then now() else approved_at end,
    is_default    = case when p_to = 'مؤرشفة' then false else is_default end
  where id = p_plan;
  perform set_config('tilal.plan_transition', '', true);

  return p_to;
end $$;

comment on function public.payment_plan_transition(uuid, text, text) is
  'تغيير حالة خطة الدفع (232): إرسال/سحب للكاتب؛ اعتماد/إيقاف/أرشفة/إرجاع لصاحب الاعتماد. لا اعتماد لخطة فيها أخطاء. يُسجَّل في audit_log.';


-- ------------------------------------------------------------
-- 10) الصلاحيات — وحدة في المصفوفة القائمة
-- ------------------------------------------------------------
insert into public.app_modules (code, name_ar, area, enforced, sort_order, note) values
  ('payment_plans', 'خطط الدفع', 'المشاريع', true, 24,
   '232: create = كتابة المسودّات وإرسالها؛ approve = الاعتماد والإيقاف والأرشفة. المعتمدة يقرؤها كل من يرى المشروع، ومشرف المشروع يكتب مسودّات مشروعه.')
on conflict (code) do nothing;

revoke all on function public.payment_plan_can_edit(uuid)                         from public, anon;
revoke all on function public.payment_plan_can_approve()                          from public, anon;
revoke all on function public.payment_plan_issues(uuid)                           from public, anon;
revoke all on function public.payment_plan_quote(uuid, numeric, numeric, date)    from public, anon;
revoke all on function public.payment_plan_transition(uuid, text, text)           from public, anon;
grant execute on function public.payment_plan_can_edit(uuid)                      to authenticated;
grant execute on function public.payment_plan_can_approve()                       to authenticated;
grant execute on function public.payment_plan_issues(uuid)                        to authenticated;
grant execute on function public.payment_plan_quote(uuid, numeric, numeric, date) to authenticated;
grant execute on function public.payment_plan_transition(uuid, text, text)        to authenticated;


-- ------------------------------------------------------------
-- 11) سجل التدقيق — المحفّز العام من 058
-- ------------------------------------------------------------
do $do$
declare t text;
begin
  foreach t in array array['payment_plans', 'payment_plan_components'] loop
    execute format('drop trigger if exists trg_audit_%1$s on public.%1$I', t);
    execute format(
      'create trigger trg_audit_%1$s after insert or update or delete on public.%1$I
         for each row execute function public.audit_row()', t);
  end loop;
end $do$;

notify pgrst, 'reload schema';

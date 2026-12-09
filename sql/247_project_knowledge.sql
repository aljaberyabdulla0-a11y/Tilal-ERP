-- ============================================================
-- 247: بنك معلومات المشاريع — مصدر واحد يقرؤه الموظف والوكيل
--
-- الغرض: كل ما يُسأل عنه في مشروع (الموقع، المساحات، الأسعار، خطط الدفع، التسليم، الخدمات، الوثائق،
-- الأسئلة الشائعة…) مكتوبٌ في مكان واحد داخل النظام. الموظف يفتح «ملف المشروع» فيجد كل شيء بدل أن يسأل،
-- ووكيل الرسائل (social-agent) يقرأ من نفس المكان — فما يُصحَّح مرة يصل للاثنين.
--
-- مصدران يُعرضان معاً:
--   أ) معلومات مكتوبة: project_knowledge — مدخلات بقسم وعنوان ونصّ ورابط اختياري. كل مدخل إما
--      «للموظفين والوكيل» (for_agent = true) أو «داخلي للموظفين فقط» (for_agent = false: هامش التفاوض،
--      ملاحظات المطوّر…) فلا يقوله الوكيل لزبون أبداً.
--   ب) معلومات حيّة من النظام لا تُكتب باليد فلا تتقادم:
--        • خطط الدفع المعتمدة (232–235) نصّاً مقروءاً: project_kb_plan_text(plan)
--        • ملخّص الوحدات لكل نوع (المساحات، الغرف، التوفّر، وأقلّ سعر إن سُمح): project_kb_units_text(project)
--          الأسعار من الوحدات لا تصل للوكيل إلا إذا فُعّل projects.kb_agent_unit_prices للمشروع (افتراضياً لا).
--
-- إضافات فقط: لا حذف ولا إعادة تسمية لشيء قائم، ولا تعديل لدالّة قائمة.
--   ١) projects.kb_agent_unit_prices (افتراضي false).
--   ٢) جدول project_knowledge + RLS + محفّز ختم + تدقيق audit_row().
--   ٣) project_knowledge_can_edit(project): المدير، مدير التسويق، ومشرف المشروع (can_manage_project).
--      المعلومات العامة عن الشركة (project_id فارغ): المدير ومدير التسويق فقط.
--   ٤) project_kb_plan_text / project_kb_units_text: بصلاحية المستدعي (security invoker) — يرى ما تسمح به RLS.
--   ٥) agent_project_knowledge(project_ids[]): ما يقرؤه الوكيل = (أ) للوكيل + (ب). service_role، ومعاينةً
--      لمن يدير الوكيل اليوم (can_manage_lead_intake).
--   ٦) نسخ مدخلات social_agent_kb الحالية (٢١ مدخلاً) إلى project_knowledge مرة واحدة (source_kb_id).
--      social_agent_kb يبقى كما هو: الوكيل المنشور اليوم يقرؤه، ويعود إليه نسخة v7 إن تعذّرت الدالّة.
--
-- ما لا تفعله: لا تمسّ الوكيل المنشور ولا إعداداته، ولا الوحدات ولا خطط الدفع ولا الأسعار.
-- العلاقة بخطّة مركز الذكاء (237–245، غير مطبّقة): هذه نسخة عملية خفيفة من 239/240؛ تلك تُبنى فوقها لاحقاً.
--
-- التطبيق: معاملة واحدة. إعادة التطبيق آمنة. الاختبارات: sql/247b_project_knowledge_tests.sql
-- التراجع: sql/247r_project_knowledge_rollback.sql   البيئة المعزولة: npm run test:sql247
-- ✅ مطبّقة على الإنتاج 2026-12-09 (طبّقها المالك من SQL Editor؛ تحقّق بعدها: كل الكائنات موجودة، نُسخ 21/21 من
--    social_agent_kb، ومخرجات agent_project_knowledge صحيحة). الواجهة على main ‏00ac7e9، وsocial-agent v7 منشور
--    (يقرأ agent_project_knowledge ويرجع إلى social_agent_kb إن فشل).
-- ============================================================

-- ------------------------------------------------------------ 0) فحص مسبق
do $$
declare missing text[] := '{}'; r text;
begin
  foreach r in array array['projects','units','payment_plans','payment_plan_components','payment_component_types',
                           'social_agent_kb','audit_log'] loop
    if to_regclass('public.' || r) is null then missing := missing || r; end if;
  end loop;
  foreach r in array array['is_admin()','is_marketing_manager()','can_manage_project(uuid)','my_account_active()',
                           'my_supervised_projects()','is_broker()','can_manage_lead_intake()','audit_row()',
                           'payment_plan_shares(uuid)'] loop
    if to_regprocedure('public.' || r) is null then missing := missing || r; end if;
  end loop;
  if to_regprocedure('auth.role()') is null then missing := missing || 'auth.role()'::text; end if;
  if cardinality(missing) > 0 then
    raise exception '247: متطلّبات مفقودة: %', array_to_string(missing, ', ');
  end if;
end $$;

-- ------------------------------------------------------------ 1) خيار الأسعار للوكيل
alter table public.projects add column if not exists kb_agent_unit_prices boolean not null default false;
comment on column public.projects.kb_agent_unit_prices is
  'هل يذكر الوكيل «تبدأ الأسعار من…» محسوباً من الوحدات المتاحة (247). افتراضياً لا: الأسعار للوكيل من المدخلات المكتوبة فقط.';

-- ------------------------------------------------------------ 2) الجدول
create table if not exists public.project_knowledge (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid references public.projects(id) on delete cascade,   -- فارغ = معلومات عامة عن الشركة
  section      text not null default 'أخرى',
  title        text not null,
  content      text not null,
  link_url     text,
  for_agent    boolean not null default true,
  is_active    boolean not null default true,
  sort_order   int not null default 100,
  source_kb_id uuid unique,                                              -- مدخل social_agent_kb المنسوخ منه (6)
  created_at   timestamptz not null default now(),
  created_by   uuid default auth.uid(),
  updated_at   timestamptz not null default now(),
  updated_by   uuid,
  constraint pk_section check (section in ('نظرة عامة','الموقع','الوحدات والمساحات','الأسعار','خطط الدفع',
                                           'التسليم والإنجاز','الخدمات والمميزات','الملكية والوثائق',
                                           'أسئلة شائعة','أخرى')),
  constraint pk_title   check (char_length(btrim(title)) between 1 and 120),
  constraint pk_content check (char_length(btrim(content)) between 1 and 4000),
  constraint pk_link    check (link_url is null or link_url ~ '^https://\S+$'),
  constraint pk_sort    check (sort_order between 0 and 10000)
);
comment on table public.project_knowledge is
  'بنك معلومات المشاريع (247): ما يحتاجه الموظف عن المشروع وما يقوله الوكيل. for_agent=false = داخلي لا يصل الوكيل.';

create index if not exists idx_project_knowledge_project on public.project_knowledge (project_id, section, sort_order);

-- ختم: تنظيف النصّ، ومن عدّل ومتى. created_by لا يُزوَّر.
create or replace function public.project_knowledge_stamp()
returns trigger language plpgsql set search_path = public as $fn$
begin
  new.title   := btrim(new.title);
  new.content := btrim(new.content);
  new.link_url := nullif(btrim(coalesce(new.link_url, '')), '');
  new.updated_at := now();
  new.updated_by := auth.uid();
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := coalesce(auth.uid(), new.created_by);
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.source_kb_id := old.source_kb_id;
  end if;
  return new;
end $fn$;
revoke all on function public.project_knowledge_stamp() from public, anon, authenticated;

drop trigger if exists trg_project_knowledge_stamp on public.project_knowledge;
create trigger trg_project_knowledge_stamp before insert or update on public.project_knowledge
  for each row execute function public.project_knowledge_stamp();

drop trigger if exists trg_audit_project_knowledge on public.project_knowledge;
create trigger trg_audit_project_knowledge after insert or update or delete on public.project_knowledge
  for each row execute function public.audit_row();

-- ------------------------------------------------------------ 3) الصلاحيات
create or replace function public.project_knowledge_can_edit(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $fn$
  select coalesce(public.my_account_active(), false)
     and (public.is_admin() or public.is_marketing_manager()
          or (p_project is not null and public.can_manage_project(p_project)));
$fn$;
comment on function public.project_knowledge_can_edit(uuid) is
  'كتابة بنك المعلومات (247): المدير، مدير التسويق، ومشرف المشروع. العامّ (project_id فارغ): المدير ومدير التسويق.';

alter table public.project_knowledge enable row level security;

-- القراءة: كل حساب نشط يرى معلومات المشاريع التي يراها (سياسة projects تقرّر)، والعامّة.
-- الوسيط (broker) لا يرى الداخلي. المحرّرون يرون المعطّل أيضاً. دوالّ مجموعة مرة للاستعلام (نمط 236).
drop policy if exists "p247 read" on public.project_knowledge;
create policy "p247 read" on public.project_knowledge for select to authenticated using (
  (select public.my_account_active())
  and (
    (is_active
      and (for_agent or not (select public.is_broker()))
      and (project_id is null or project_id in (select p.id from public.projects p)))
    or (select public.is_admin())
    or (select public.is_marketing_manager())
    or project_id in (select s.id from public.my_supervised_projects() s)
  ));

drop policy if exists "p247 insert" on public.project_knowledge;
create policy "p247 insert" on public.project_knowledge for insert to authenticated
  with check (public.project_knowledge_can_edit(project_id));
drop policy if exists "p247 update" on public.project_knowledge;
create policy "p247 update" on public.project_knowledge for update to authenticated
  using (public.project_knowledge_can_edit(project_id))
  with check (public.project_knowledge_can_edit(project_id));
drop policy if exists "p247 delete" on public.project_knowledge;
create policy "p247 delete" on public.project_knowledge for delete to authenticated
  using (public.project_knowledge_can_edit(project_id));

revoke all on public.project_knowledge from anon;
grant select, insert, update, delete on public.project_knowledge to authenticated;
grant all on public.project_knowledge to service_role;

-- ------------------------------------------------------------ 4) المعلومات الحيّة نصّاً
-- نسبة بلا أصفار زائدة: 12.5000 ⇒ 12.5، 10.0000 ⇒ 10
create or replace function public.project_kb_pct(p numeric)
returns text language sql immutable set search_path = public as $fn$
  select case when p is null then null
              else regexp_replace(regexp_replace(round(p, 4)::text, '(\.\d*?)0+$', '\1'), '\.$', '') end;
$fn$;

-- مبلغ بفواصل الآلاف: 95000000 ⇒ 95,000,000
create or replace function public.project_kb_money(p numeric)
returns text language sql immutable set search_path = public as $fn$
  select case when p is null then null else to_char(round(p), 'FM999,999,999,999,990') end;
$fn$;

-- خطة دفع معتمدة كما تُقال للزبون. بصلاحية المستدعي: خطة لا يراها ⇒ null.
create or replace function public.project_kb_plan_text(p_plan uuid)
returns text language plpgsql stable security invoker set search_path = public as $fn$
declare
  pl public.payment_plans%rowtype;
  c record;
  lines text[] := '{}';
  v_when text; v_what text; v_head text;
begin
  select * into pl from public.payment_plans where id = p_plan and status = 'معتمدة';
  if not found then return null; end if;

  for c in
    select pc.*, coalesce(nullif(btrim(pc.label), ''), t.name_ar, pc.type_code) as nm, s.unit_pct, s.contribution
      from public.payment_plan_components pc
      join public.payment_plan_shares(pl.id) s on s.component_id = pc.id
      left join public.payment_component_types t on t.code = pc.type_code
     where pc.plan_id = pl.id and pc.enabled
     order by pc.sequence
  loop
    if c.anchor = 'fixed_date' then
      v_when := 'بتاريخ ' || to_char(c.start_date, 'YYYY-MM-DD');
    elsif c.anchor = 'contract' then
      v_when := case when c.offset_months = 0 then 'عند توقيع العقد'
                     else 'بعد ' || c.offset_months || ' شهر من توقيع العقد' end;
    elsif c.anchor = 'structure' then
      v_when := case when c.offset_months = 0 then 'عند إنجاز الهيكل'
                     else 'بعد ' || c.offset_months || ' شهر من إنجاز الهيكل' end;
    else
      v_when := case when c.offset_months = 0 then 'عند الاستلام'
                     else 'بعد ' || c.offset_months || ' شهر من الاستلام' end;
    end if;

    if c.installment_count > 1 then
      v_what := c.nm || ': ' || public.project_kb_pct(c.unit_pct) || '% × ' || c.installment_count
             || coalesce(case when c.interval_months = 1 then ' (كل شهر)'
                              when c.interval_months = 12 then ' (كل سنة)'
                              when c.interval_months is not null then ' (كل ' || c.interval_months || ' شهر)' end, '')
             || ' = ' || public.project_kb_pct(c.contribution) || '%، تبدأ ' || v_when;
    else
      v_what := c.nm || ': ' || public.project_kb_pct(c.contribution) || '% ' || v_when;
    end if;
    lines := lines || ('- ' || v_what);
  end loop;

  if cardinality(lines) = 0 then return null; end if;

  v_head := 'خطة «' || pl.name || '»' || case when pl.is_default then ' (الخطة الأساسية)' else '' end
         || case when pl.currency <> 'IQD' then ' — بعملة ' || pl.currency else '' end;
  if pl.handover_after_months is not null then
    lines := lines || ('- الاستلام بعد ' || pl.handover_after_months || ' شهر من التعاقد');
  elsif pl.handover_date is not null then
    lines := lines || ('- موعد الاستلام المتوقع ' || to_char(pl.handover_date, 'YYYY-MM'));
  end if;
  if pl.effective_until is not null then
    lines := lines || ('- العرض سارٍ حتى ' || to_char(pl.effective_until, 'YYYY-MM-DD'));
  end if;

  return v_head
      || coalesce(E'\n' || nullif(btrim(pl.description), ''), '')
      || E'\n' || array_to_string(lines, E'\n');
end $fn$;

-- ملخّص الوحدات لكل نوع. بصلاحية المستدعي: يرى من الوحدات ما تسمح به RLS.
-- المساحة = space_m2 أو مساحة البناء أو الأرض. الأرقام من الوحدات المتاحة إن وُجدت، وإلا من الكل مع «غير متوفر حالياً».
create or replace function public.project_kb_units_text(p_project uuid, p_with_prices boolean default false)
returns text language sql stable security invoker set search_path = public as $fn$
  with u as (
    select unit_type, status, rooms, price,
           coalesce(space_m2, built_area_m2, land_area_m2) as m2
      from public.units
     where project_id = p_project and status <> 'موقوفة'
  ), t as (
    select unit_type,
           bool_or(status = 'متاحة') as has_available,
           min(m2)    filter (where status = 'متاحة') as a_min,  max(m2)    filter (where status = 'متاحة') as a_max,
           min(rooms) filter (where status = 'متاحة') as r_min,  max(rooms) filter (where status = 'متاحة') as r_max,
           min(price) filter (where status = 'متاحة' and price > 0) as p_min,
           min(m2) as all_a_min, max(m2) as all_a_max
      from u group by unit_type
  )
  select string_agg(
           '- ' || unit_type || ': '
           || case when has_available then
                coalesce(case when a_min = a_max then 'مساحة ' || public.project_kb_pct(a_min) || ' م²'
                              when a_min is not null then 'المساحات من ' || public.project_kb_pct(a_min) || ' إلى ' || public.project_kb_pct(a_max) || ' م²' end
                         || '، ', '')
                || coalesce(case when r_min = r_max then r_min || ' غرف، '
                                 when r_min is not null then 'من ' || r_min || ' إلى ' || r_max || ' غرف، ' end, '')
                || 'متوفر حالياً'
                || case when p_with_prices and p_min is not null then '، تبدأ الأسعار من ' || public.project_kb_money(p_min) || ' دينار' else '' end
              else
                coalesce(case when all_a_min = all_a_max then 'مساحة ' || public.project_kb_pct(all_a_min) || ' م²، '
                              when all_a_min is not null then 'المساحات من ' || public.project_kb_pct(all_a_min) || ' إلى ' || public.project_kb_pct(all_a_max) || ' م²، ' end, '')
                || 'غير متوفر حالياً'
              end,
           E'\n' order by unit_type)
    from t;
$fn$;

-- ------------------------------------------------------------ 5) ما يقرؤه الوكيل
-- نفس دلالة social-agent اليوم: صفحة مقيّدة بمشاريع ⇒ معلومات تلك المشاريع فقط؛ صفحة غير مقيّدة (null أو فارغة) ⇒
-- كل المشاريع النشطة + المعلومات العامة. المشاريع غير النشطة لا تُقرأ.
create or replace function public.agent_project_knowledge(p_project_ids uuid[] default null)
returns table (project_id uuid, topic text, content text, source text)
language plpgsql stable security definer set search_path = public as $fn$
#variable_conflict use_column
declare v_all boolean := p_project_ids is null or cardinality(p_project_ids) = 0;
begin
  if coalesce(auth.role(), '') <> 'service_role' and not coalesce(public.can_manage_lead_intake(), false) then
    raise exception 'معلومات الوكيل لمن يدير الوكيل' using errcode = '42501';
  end if;

  return query
  with prj as (
    select p.id, p.kb_agent_unit_prices
      from public.projects p
     where p.status = 'نشط' and (v_all or p.id = any (p_project_ids))
  )
  -- (أ) المكتوب: للوكيل والمفعّل فقط، بترتيب الأقسام ثم الترتيب اليدوي
  select k.project_id,
         case when k.section = 'أخرى' or strpos(k.title, k.section) > 0 then k.title else k.section || ' — ' || k.title end,
         k.content || coalesce(E'\nرابط: ' || k.link_url, ''),
         'مكتوب'::text
    from public.project_knowledge k
    left join prj on prj.id = k.project_id
   where k.is_active and k.for_agent
     and ((k.project_id is null and v_all) or prj.id is not null)
  union all
  -- (ب١) خطط الدفع المعتمدة الحيّة
  select x.project_id, 'خطط الدفع المعتمدة (من النظام)', x.txt, 'النظام'::text
    from (select pl.project_id, string_agg(public.project_kb_plan_text(pl.id), E'\n\n'
                   order by pl.is_default desc, pl.created_at) as txt
            from public.payment_plans pl join prj on prj.id = pl.project_id
           where pl.status = 'معتمدة'
             and (pl.effective_from is null or pl.effective_from <= current_date)
             and (pl.effective_until is null or pl.effective_until >= current_date)
           group by pl.project_id) x
   where x.txt is not null
  union all
  -- (ب٢) الوحدات الحيّة
  select prj.id, 'الوحدات والمساحات (من النظام)', public.project_kb_units_text(prj.id, prj.kb_agent_unit_prices), 'النظام'::text
    from prj
   where public.project_kb_units_text(prj.id, prj.kb_agent_unit_prices) is not null;
end $fn$;
comment on function public.agent_project_knowledge(uuid[]) is
  'ما يقرؤه وكيل الرسائل (247): المكتوب للوكيل + خطط الدفع المعتمدة + ملخّص الوحدات. service_role، ومعاينة لمن يدير الوكيل.';

-- ------------------------------------------------------------ 6) نسخ المعرفة الحالية مرة واحدة
insert into public.project_knowledge (project_id, section, title, content, for_agent, is_active, sort_order, source_kb_id)
select kb.project_id,
       case when kb.topic ~ 'دفع|قسط|أقساط'           then 'خطط الدفع'
            when kb.topic ~ 'سعر|أسعار'               then 'الأسعار'
            when kb.topic ~ 'موقع'                    then 'الموقع'
            when kb.topic ~ 'مساح|وحدات'              then 'الوحدات والمساحات'
            when kb.topic ~ 'تسليم|بناء|إنجاز|انجاز' then 'التسليم والإنجاز'
            when kb.topic ~ 'مميز|خدمات'              then 'الخدمات والمميزات'
            when kb.topic ~ 'ملكية|سند|وثائق'         then 'الملكية والوثائق'
            else 'أخرى' end,
       left(btrim(kb.topic), 120),
       left(btrim(kb.content), 4000),
       true,
       kb.is_active,
       (row_number() over (partition by kb.project_id order by kb.updated_at, kb.id) * 10)::int,
       kb.id
  from public.social_agent_kb kb
 where btrim(coalesce(kb.topic, '')) <> '' and btrim(coalesce(kb.content, '')) <> ''
on conflict (source_kb_id) do nothing;

-- ------------------------------------------------------------ 7) التنفيذ (الافتراضي في public: postgres و service_role فقط)
revoke all on function public.project_knowledge_can_edit(uuid)            from public, anon;
revoke all on function public.project_kb_pct(numeric)                     from public, anon;
revoke all on function public.project_kb_money(numeric)                   from public, anon;
revoke all on function public.project_kb_plan_text(uuid)                  from public, anon;
revoke all on function public.project_kb_units_text(uuid, boolean)        from public, anon;
revoke all on function public.agent_project_knowledge(uuid[])             from public, anon;
grant execute on function public.project_knowledge_can_edit(uuid)         to authenticated, service_role;
grant execute on function public.project_kb_pct(numeric)                  to authenticated, service_role;
grant execute on function public.project_kb_money(numeric)                to authenticated, service_role;
grant execute on function public.project_kb_plan_text(uuid)               to authenticated, service_role;
grant execute on function public.project_kb_units_text(uuid, boolean)     to authenticated, service_role;
grant execute on function public.agent_project_knowledge(uuid[])          to authenticated, service_role;

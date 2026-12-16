-- ============================================================
-- 251 — إضافة صفحة للوكيل وتفعيلها وتعطيلها من مركز الذكاء (غير مطبّقة)
--
-- كانت الصفحة تُضاف من SQL Editor وحده. دالّتان جديدتان، ولا جدول ولا عمود ولا سياسة ولا بيانات تتغيّر:
--   • ai_page_add: تُسجّل صفحة من تكامل Meta محفوظ في «التسويق ← التكاملات». معرّف الصفحة من التكامل
--     لا من المستخدم: رمز صفحةٍ لا يرسل باسم أخرى. تبدأ الصفحة **معطّلة** دائماً.
--   • ai_page_set_active: تفعيل وتعطيل. التفعيل يشترط رمزاً محفوظاً للتكامل.
--
-- من يملكهما: ai_agents:update بحساب فعّال، كتشغيل الوكيل نفسه: تفعيل صفحة والوكيل يعمل = ردٌّ على زبائنها.
-- لا تمسّ Meta: اشتراك الصفحة في التطبيق (messages وmessaging_postbacks) يُعمل هناك، وبدونه لا تصل رسائلها.
--
-- التطبيق: بعد 237 و246. الصق الملفّ كاملاً في SQL Editor؛ فيه معاملته. إعادة تطبيقه آمنة.
-- الاختبارات: npm run test:sql251   التراجع: sql/251r_ai_pages_rollback.sql
-- ============================================================
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

-- ------------------------------------------------------------ 0) فحص مسبق
do $$
declare r text;
begin
  foreach r in array array['has_permission(text,text)', 'my_account_active()', 'ai_log(text,uuid,uuid,uuid,text,text,jsonb,text,text)'] loop
    if to_regprocedure('public.' || r) is null then raise exception '251: % مفقودة — طبّق 237 أولاً', r; end if;
  end loop;
  if to_regclass('public.mkt_integration_secrets') is null
     or not exists (select 1 from pg_attribute where attrelid = 'public.mkt_integrations'::regclass and attname = 'is_candidate' and not attisdropped) then
    raise exception '251: طبّق 126 و246 أولاً';
  end if;
end $$;

-- ------------------------------------------------------------ 1) من يدير الصفحات (داخلية)
create or replace function public.ai_pages_guard()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not coalesce(public.my_account_active(), false) then
    raise exception 'لا صلاحية: الحساب غير فعّال.' using errcode = '42501';
  end if;
  if not coalesce(public.has_permission('ai_agents', 'update'), false) then
    raise exception 'لا صلاحية لإدارة صفحات الوكيل.' using errcode = '42501';
  end if;
end $$;

-- ------------------------------------------------------------ 2) إضافة صفحة
create or replace function public.ai_page_add(
  p_integration uuid, p_brand text, p_ig text, p_projects uuid[], p_default_project uuid, p_assign_to uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_page text; v_agent uuid;
  v_brand text := btrim(coalesce(p_brand, ''));
  v_ig text := nullif(btrim(coalesce(p_ig, '')), '');
  v_projects uuid[];
begin
  perform public.ai_pages_guard();
  if length(v_brand) not between 2 and 80 or v_ig !~ '^[0-9]{5,30}$' then raise exception 'بيانات الصفحة غير صحيحة.'; end if;

  select btrim(i.page_ref) into v_page from public.mkt_integrations i
   where i.id = p_integration and i.provider = 'meta' and not i.is_candidate and btrim(i.page_ref) ~ '^[0-9]{5,30}$';
  if v_page is null then raise exception 'التكامل لا يصلح لصفحة.'; end if;

  -- قائمة فارغة = كل المشاريع، كما تقرؤها الدالّة (null)
  select array_agg(distinct x) into v_projects from unnest(p_projects) x where x is not null;
  if exists (select 1 from unnest(v_projects) x where not exists (select 1 from public.projects p where p.id = x))
     or (p_default_project is not null and not exists (select 1 from public.projects p where p.id = p_default_project))
     or (p_default_project is not null and v_projects is not null and p_default_project <> all (v_projects)) then
    raise exception 'بيانات الصفحة غير صحيحة.';
  end if;
  if p_assign_to is not null and not exists (select 1 from public.employees e where e.id = p_assign_to and e.status = 'active') then
    raise exception 'الموظف غير موجود أو غير فعّال.';
  end if;

  if exists (select 1 from public.social_agent_pages where page_id = v_page) then raise exception 'الصفحة مسجّلة للوكيل مسبقاً.'; end if;
  if exists (select 1 from public.social_agent_pages where ig_account_id = v_ig) then raise exception 'حساب إنستغرام مربوط بصفحة أخرى.'; end if;

  select id into v_agent from public.ai_agents where runtime = 'social-agent-v5' limit 1;
  perform set_config('tilal.ai_rpc', 'on', true);
  begin
    insert into public.social_agent_pages (page_id, ig_account_id, brand_name, project_ids, default_project_id, integration_id, assign_to, is_active, agent_id)
    values (v_page, v_ig, v_brand, v_projects, p_default_project, p_integration, p_assign_to, false, v_agent);
  exception when unique_violation then raise exception 'الصفحة مسجّلة للوكيل مسبقاً.';   -- سبقه غيره بلحظة
  end;
  perform set_config('tilal.ai_rpc', '', true);
  perform public.ai_log('CONFIG_UPDATED', v_agent, null, null, 'employee', null,
                        jsonb_build_object('table', 'social_agent_pages', 'op', 'INSERT', 'page_id', v_page));
  return jsonb_build_object('page_id', v_page, 'is_active', false);
end $$;

-- ------------------------------------------------------------ 3) تفعيل وتعطيل
create or replace function public.ai_page_set_active(p_page text, p_active boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p public.social_agent_pages%rowtype;
begin
  perform public.ai_pages_guard();
  if p_active is null then raise exception 'بيانات الصفحة غير صحيحة.'; end if;
  select * into p from public.social_agent_pages where page_id = p_page for update;
  if p.page_id is null then raise exception 'الصفحة غير موجودة.'; end if;
  if p_active and not exists (select 1 from public.mkt_integration_secrets s where s.integration_id = p.integration_id) then
    raise exception 'لا رمز محفوظ لهذه الصفحة.';
  end if;
  if p.is_active <> p_active then
    perform set_config('tilal.ai_rpc', 'on', true);
    update public.social_agent_pages set is_active = p_active where page_id = p_page;
    perform set_config('tilal.ai_rpc', '', true);
    perform public.ai_log('CONFIG_UPDATED', p.agent_id, null, null, 'employee', null,
                          jsonb_build_object('table', 'social_agent_pages', 'op', 'UPDATE', 'page_id', p_page, 'field', 'is_active', 'to', p_active));
  end if;
  return jsonb_build_object('page_id', p_page, 'is_active', p_active);
end $$;

comment on function public.ai_page_add(uuid, text, text, uuid[], uuid, uuid) is 'يسجّل صفحة للوكيل من تكامل Meta محفوظ، معطّلةً. ai_agents:update.';
comment on function public.ai_page_set_active(text, boolean) is 'تفعيل صفحة الوكيل (بشرط رمزٍ محفوظ) وتعطيلها. ai_agents:update.';

revoke all on function public.ai_pages_guard()                                       from public, anon, authenticated;
revoke all on function public.ai_page_add(uuid, text, text, uuid[], uuid, uuid)      from public, anon;
revoke all on function public.ai_page_set_active(text, boolean)                      from public, anon;
grant execute on function public.ai_page_add(uuid, text, text, uuid[], uuid, uuid)   to authenticated;
grant execute on function public.ai_page_set_active(text, boolean)                   to authenticated;

commit;

-- النتيجة: صفّ واحد. الأعمدة true (الأخير ما دام الوكيل موقوفاً)
select count(*) = 3 and bool_and(p.prosecdef and p.proconfig = array['search_path=public']) as "الدوالّ الثلاث موجودة ومحميّة",
       bool_and(has_function_privilege('authenticated', p.oid, 'execute') = (p.proname <> 'ai_pages_guard'))
         and not bool_or(has_function_privilege('anon', p.oid, 'execute')) as "للمسجَّلين وحدهم",
       (select value = 'false'::jsonb from public.social_agent_settings where key = 'enabled') as "الوكيل متوقّف"
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('ai_pages_guard', 'ai_page_add', 'ai_page_set_active');

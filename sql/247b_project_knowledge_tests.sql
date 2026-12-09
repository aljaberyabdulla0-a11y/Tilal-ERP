-- ============================================================
-- 247b: اختبارات 247 (بنك معلومات المشاريع)
--
-- كتلة واحدة تنتهي دائماً باستثناء، فكل ما تكتبه يُتراجع عنه:
--   ROLLBACK_OK | …   نجحت كل الحالات
--   FAILED | …        تسمّي الحالات الفاشلة
--
-- للبيئة المعزولة (sql/isolated: clone_base + clone_marketing + clone_projects + seed_247). بيانات وهمية فقط.
-- المستخدمون: authenticated + request.jwt.claims، فتنطبق RLS فعلاً (لا postgres الذي يتجاوزها).
-- يفترض seed_247: مشروع «مشروع البذرة 247» ومدخلات social_agent_kb له قبل تطبيق 247 (حالة T10).
-- ============================================================

create or replace function pg_temp.as_user(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;

create or replace function pg_temp.as_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  set local role service_role;
end $$;

create or replace function pg_temp.as_owner() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;

grant execute on function pg_temp.as_user(uuid), pg_temp.as_service(), pg_temp.as_owner() to public;

do $$
declare
  f text[] := '{}';
  n int; s text; ok boolean; v_ids text[]; k_id uuid; v_by uuid;
  u_admin uuid := gen_random_uuid(); u_mgr uuid := gen_random_uuid(); u_sup uuid := gen_random_uuid();
  u_emp uuid := gen_random_uuid(); u_emp2 uuid := gen_random_uuid(); u_brk uuid := gen_random_uuid();
  u_off uuid := gen_random_uuid();
  e_mgr uuid := gen_random_uuid(); e_sup uuid := gen_random_uuid(); e_emp uuid := gen_random_uuid();
  e_emp2 uuid := gen_random_uuid(); e_off uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); p3 uuid := gen_random_uuid();
  c_brk uuid := gen_random_uuid();
  pl1 uuid := gen_random_uuid(); pl_draft uuid := gen_random_uuid(); pl_old uuid := gen_random_uuid(); pl2 uuid := gen_random_uuid();
  seed_p constant uuid := 'bbbbbbbb-0000-4000-8000-000000000001';
  kb_before int;
begin
  select count(*) into kb_before from public.social_agent_kb;

  -- ===================================================== بيانات وهمية (بصفة المالك)
  insert into auth.users (id) values (u_admin), (u_mgr), (u_sup), (u_emp), (u_emp2), (u_brk), (u_off);
  insert into public.profiles (id, role, role_code) values
    (u_admin, 'admin', 'admin'), (u_mgr, 'employee', 'marketing_manager'), (u_sup, 'supervisor', 'supervisor'),
    (u_emp, 'employee', 'employee'), (u_emp2, 'employee', 'employee'), (u_brk, 'broker', 'broker'),
    (u_off, 'employee', 'employee');
  insert into public.employees (id, user_id, full_name, employee_code, status) values
    (e_mgr, u_mgr, 'مديرة تسويق 247b', 'T247-1', 'active'),
    (e_sup, u_sup, 'مشرف 247b', 'T247-2', 'active'),
    (e_emp, u_emp, 'موظف 247b', 'T247-3', 'active'),
    (e_emp2, u_emp2, 'موظفة مشروع 2', 'T247-4', 'active'),
    (e_off, u_off, 'حساب منتهٍ', 'T247-5', 'terminated');
  insert into public.mkt_team (employee_id, mkt_role) values (e_mgr, 'مدير التسويق');

  -- P1 مشترك (بلا مشرف) يراه الجميع، P2 بمشرف (يراه المشرف وأعضاؤه)، P3 متوقف
  insert into public.projects (id, name, supervisor_id, status) values
    (p1, 'T247 مشروع مشترك', null, 'نشط'), (p2, 'T247 مشروع بمشرف', e_sup, 'نشط'), (p3, 'T247 مشروع متوقف', null, 'متوقف');
  insert into public.employee_projects (employee_id, project_id) values (e_emp2, p2);
  insert into public.broker_users (user_id, company_id) values (u_brk, c_brk);
  insert into public.broker_company_projects (company_id, project_id) values (c_brk, p1);

  insert into public.project_knowledge (project_id, section, title, content, for_agent, is_active, sort_order) values
    (p1,   'الموقع',            'T247 a الموقع P1',       'P1-AGENT-LOCATION',  true,  true,  10),
    (p1,   'الأسعار',           'T247 b هامش التفاوض',  'P1-INTERNAL-MARGIN', false, true,  20),
    (p1,   'أخرى',              'T247 c قديم',          'P1-INACTIVE',        true,  false, 30),
    (p2,   'الوحدات والمساحات', 'T247 d مساحات P2',     'P2-AGENT-AREAS',     true,  true,  10),
    (p2,   'الملكية والوثائق',  'T247 e ملاحظة المطوّر','P2-INTERNAL-DEV',    false, true,  20),
    (p2,   'أخرى',              'T247 f معطّل P2',      'P2-INACTIVE',        true,  false, 30),
    (p3,   'الموقع',            'T247 h موقع المتوقف',  'P3-STOPPED',         true,  true,  10),
    (null, 'نظرة عامة',         'T247 g عن الشركة',     'GENERAL-COMPANY',    true,  true,  10);

  -- ===================================================== T1 البنية والصلاحيات
  select count(*) into n from pg_class where oid = 'public.project_knowledge'::regclass and relrowsecurity;
  if n <> 1 then f := f || 'T1.1 RLS غير مفعّلة على project_knowledge'::text; end if;
  if has_table_privilege('anon', 'public.project_knowledge', 'select') then f := f || 'T1.2 anon يقرأ الجدول'::text; end if;
  if not has_function_privilege('authenticated', 'public.project_knowledge_can_edit(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.project_kb_plan_text(uuid)', 'execute')
     or not has_function_privilege('service_role', 'public.agent_project_knowledge(uuid[])', 'execute')
     or has_function_privilege('anon', 'public.agent_project_knowledge(uuid[])', 'execute')
     or has_function_privilege('anon', 'public.project_kb_units_text(uuid,boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.project_knowledge_stamp()', 'execute') then
    f := f || 'T1.3 صلاحيات التنفيذ ليست الحدّ الأدنى المقصود'::text;
  end if;
  select count(*) into n from public.projects where kb_agent_unit_prices;
  if n <> 0 then f := f || 'T1.4 kb_agent_unit_prices ليس false افتراضياً'::text; end if;

  -- ===================================================== T2 القراءة
  perform pg_temp.as_user(u_emp);
  select array_agg(left(title, 6) order by title) into v_ids from public.project_knowledge where title like 'T247%';
  perform pg_temp.as_owner();
  if v_ids is distinct from array['T247 a','T247 b','T247 g','T247 h'] then
    f := f || format('T2.1 الموظف يرى %s بدل a,b,g,h (المشترك والمتوقف + العامّ، بلا المعطّل ولا مشروع غيره)', v_ids);
  end if;

  perform pg_temp.as_user(u_emp2);
  select array_agg(left(title, 6) order by title) into v_ids from public.project_knowledge where title like 'T247%';
  perform pg_temp.as_owner();
  if v_ids is distinct from array['T247 a','T247 b','T247 d','T247 e','T247 g','T247 h'] then
    f := f || format('T2.2 عضوة P2 ترى %s بدل a,b,d,e,g,h', v_ids);
  end if;

  perform pg_temp.as_user(u_brk);
  select array_agg(left(title, 6) order by title) into v_ids from public.project_knowledge where title like 'T247%';
  perform pg_temp.as_owner();
  if v_ids is distinct from array['T247 a','T247 g'] then
    f := f || format('T2.3 الوسيط يرى %s بدل a,g (لا داخلي ولا مشروع خارج شركته)', v_ids);
  end if;

  perform pg_temp.as_user(u_sup);
  select array_agg(left(title, 6) order by title) into v_ids from public.project_knowledge where title like 'T247%';
  perform pg_temp.as_owner();
  if v_ids is distinct from array['T247 a','T247 b','T247 d','T247 e','T247 f','T247 g','T247 h'] then
    f := f || format('T2.4 المشرف يرى %s بدل a,b,d,e,f,g,h (ومعطّل مشروعه)', v_ids);
  end if;

  perform pg_temp.as_user(u_mgr);
  select count(*) into n from public.project_knowledge where title like 'T247%';
  perform pg_temp.as_owner();
  if n <> 8 then f := f || format('T2.5 مديرة التسويق ترى %s من 8', n); end if;

  perform pg_temp.as_user(u_off);
  select count(*) into n from public.project_knowledge;
  perform pg_temp.as_owner();
  if n <> 0 then f := f || format('T2.6 حساب منتهٍ يرى %s مدخلاً', n); end if;

  -- ===================================================== T3 الكتابة
  perform pg_temp.as_user(u_emp);
  ok := false;
  begin
    insert into public.project_knowledge (project_id, section, title, content) values (p1, 'الموقع', 'T247 x', 'x');
  exception when insufficient_privilege then ok := true;
  end;
  if not ok then f := f || 'T3.1 الموظف أضاف مدخلاً'::text; end if;
  update public.project_knowledge set content = 'HACKED' where title like 'T247 a%';
  delete from public.project_knowledge where title like 'T247 b%';
  perform pg_temp.as_owner();
  select count(*) into n from public.project_knowledge where title like 'T247 a%' and content = 'P1-AGENT-LOCATION';
  if n <> 1 then f := f || 'T3.2 الموظف عدّل مدخلاً'::text; end if;
  select count(*) into n from public.project_knowledge where title like 'T247 b%';
  if n <> 1 then f := f || 'T3.3 الموظف حذف مدخلاً'::text; end if;

  perform pg_temp.as_user(u_sup);
  begin
    insert into public.project_knowledge (project_id, section, title, content) values (p2, 'أسئلة شائعة', 'T247 s1 سؤال', 'جواب');
  exception when others then f := f || ('T3.4 المشرف لم يُضف لمشروعه: ' || sqlerrm);
  end;
  ok := false;
  begin
    insert into public.project_knowledge (project_id, section, title, content) values (p1, 'أخرى', 'T247 s2', 'x');
  exception when insufficient_privilege then ok := true;
  end;
  if not ok then f := f || 'T3.5 المشرف أضاف لمشروع لا يشرف عليه'::text; end if;
  ok := false;
  begin
    insert into public.project_knowledge (project_id, section, title, content) values (null, 'أخرى', 'T247 s3', 'x');
  exception when insufficient_privilege then ok := true;
  end;
  if not ok then f := f || 'T3.6 المشرف أضاف معلومة عامة عن الشركة'::text; end if;
  perform pg_temp.as_owner();

  perform pg_temp.as_user(u_mgr);
  begin
    insert into public.project_knowledge (project_id, section, title, content) values (null, 'أسئلة شائعة', 'T247 m1', 'عام');
    update public.project_knowledge set content = 'P2-AGENT-AREAS-v2' where title like 'T247 d%';
  exception when others then f := f || ('T3.7 مديرة التسويق لم تكتب: ' || sqlerrm);
  end;
  perform pg_temp.as_owner();

  -- ===================================================== T4 الختم
  select id, created_by into k_id, v_by from public.project_knowledge where title = 'T247 s1 سؤال';
  if v_by is distinct from u_sup then f := f || 'T4.1 created_by ليس المنشئ'::text; end if;
  perform pg_temp.as_user(u_mgr);
  update public.project_knowledge set created_by = u_mgr, source_kb_id = gen_random_uuid(), title = '  T247 s1 سؤال معدّل  '
   where id = k_id;
  perform pg_temp.as_owner();
  select count(*) into n from public.project_knowledge
   where id = k_id and created_by = u_sup and updated_by = u_mgr and source_kb_id is null and title = 'T247 s1 سؤال معدّل';
  if n <> 1 then f := f || 'T4.2 created_by/source_kb_id تغيّرا أو updated_by/التنظيف لم يُختما'::text; end if;

  -- ===================================================== T5 القيود
  ok := false;
  begin insert into public.project_knowledge (project_id, section, title, content) values (p1, 'قسم مخترع', 'T247 z', 'z');
  exception when check_violation then ok := true; end;
  if not ok then f := f || 'T5.1 قُبل قسم خارج القائمة'::text; end if;
  ok := false;
  begin insert into public.project_knowledge (project_id, section, title, content) values (p1, 'أخرى', '   ', 'z');
  exception when check_violation then ok := true; end;
  if not ok then f := f || 'T5.2 قُبل عنوان فارغ'::text; end if;
  ok := false;
  begin insert into public.project_knowledge (project_id, section, title, content, link_url) values (p1, 'أخرى', 'T247 z', 'z', 'http://x.y');
  exception when check_violation then ok := true; end;
  if not ok then f := f || 'T5.3 قُبل رابط غير https'::text; end if;

  -- ===================================================== T6 نصّ خطة الدفع
  insert into public.payment_plans (id, project_id, name, status, is_default, handover_after_months) values
    (pl1, p1, 'تقسيط 3 سنوات', 'معتمدة', true, 36),
    (pl_draft, p1, 'مسودة', 'مسودة', false, null),
    (pl_old, p1, 'عرض منتهٍ', 'معتمدة', false, null),
    (pl2, p2, 'خطة P2', 'معتمدة', true, null);
  update public.payment_plans set effective_until = current_date - 1 where id = pl_old;
  insert into public.payment_plan_components (plan_id, type_code, sequence, percentage, installment_count, interval_months, anchor, offset_months, fills_remainder) values
    (pl1, 'signing', 1, 20, 1, null, 'contract', 0, false),
    (pl1, 'monthly_pre', 2, 1, 36, 1, 'contract', 1, false),
    (pl1, 'handover', 3, 1, 1, null, 'handover', 0, true),
    (pl_draft, 'signing', 1, 100, 1, null, 'contract', 0, false),
    (pl_old, 'signing', 1, 100, 1, null, 'contract', 0, false),
    (pl2, 'signing', 1, 100, 1, null, 'contract', 0, false);

  perform pg_temp.as_user(u_emp);
  s := public.project_kb_plan_text(pl1);
  if s is null
     or position('خطة «تقسيط 3 سنوات» (الخطة الأساسية)' in s) = 0
     or position('- دفعة توقيع العقد: 20% عند توقيع العقد' in s) = 0
     or position('- قسط شهري قبل الاستلام: 1% × 36 (كل شهر) = 36%، تبدأ بعد 1 شهر من توقيع العقد' in s) = 0
     or position('- دفعة الاستلام: 44% عند الاستلام' in s) = 0
     or position('- الاستلام بعد 36 شهر من التعاقد' in s) = 0 then
    f := f || ('T6.1 نصّ الخطة غير المتوقّع: ' || coalesce(s, 'null'));
  end if;
  if public.project_kb_plan_text(pl_draft) is not null then f := f || 'T6.2 مسودة أعطت نصّاً'::text; end if;
  if public.project_kb_plan_text(pl2) is not null then f := f || 'T6.3 الموظف قرأ خطة مشروع لا يراه'::text; end if;
  perform pg_temp.as_owner();

  -- ===================================================== T7 ملخّص الوحدات
  insert into public.units (project, project_id, unit_type, space_m2, rooms, price, status) values
    ('x', p1, 'شقة', 120, 2, 100000000, 'متاحة'),
    ('x', p1, 'شقة', 150, 3,  90000000, 'متاحة'),
    ('x', p1, 'شقة', 200, 4,  50000000, 'مباعة'),
    ('x', p1, 'دار', 300, 5, 300000000, 'مباعة'),
    ('x', p1, 'محل', 40,  null, 1000,   'موقوفة');
  perform pg_temp.as_user(u_emp);
  s := public.project_kb_units_text(p1, false);
  if s is distinct from E'- دار: مساحة 300 م²، غير متوفر حالياً\n- شقة: المساحات من 120 إلى 150 م²، من 2 إلى 3 غرف، متوفر حالياً' then
    f := f || ('T7.1 ملخّص الوحدات: ' || coalesce(s, 'null'));
  end if;
  s := public.project_kb_units_text(p1, true);
  if position('، تبدأ الأسعار من 90,000,000 دينار' in coalesce(s, '')) = 0 or position('محل' in coalesce(s, '')) > 0 then
    f := f || ('T7.2 السعر أو الموقوفة: ' || coalesce(s, 'null'));
  end if;
  perform pg_temp.as_owner();

  -- ===================================================== T8 ما يقرؤه الوكيل
  perform pg_temp.as_user(u_emp);
  ok := false;
  begin perform * from public.agent_project_knowledge(null);
  exception when insufficient_privilege then ok := true; end;
  if not ok then f := f || 'T8.1 موظف عادي قرأ معرفة الوكيل'::text; end if;
  perform pg_temp.as_owner();

  perform pg_temp.as_service();
  select string_agg(topic || ' :: ' || content, E'\n' order by project_id nulls first, topic) into s from public.agent_project_knowledge(null);
  perform pg_temp.as_owner();
  if position('P1-AGENT-LOCATION' in s) = 0 or position('P2-AGENT-AREAS-v2' in s) = 0 or position('GENERAL-COMPANY' in s) = 0 then
    f := f || 'T8.2 ناقص: موقع P1 أو مساحات P2 المعدّلة أو العامّ'::text;
  end if;
  if position('INTERNAL' in s) > 0 then f := f || 'T8.3 معلومة داخلية وصلت الوكيل'::text; end if;
  if position('INACTIVE' in s) > 0 then f := f || 'T8.4 مدخل معطّل وصل الوكيل'::text; end if;
  if position('P3-STOPPED' in s) > 0 then f := f || 'T8.5 مشروع متوقف وصل الوكيل'::text; end if;
  if position('خطة «تقسيط 3 سنوات»' in s) = 0 or position('خطة P2' in s) = 0 then f := f || 'T8.6 خطط الدفع المعتمدة لم تصل'::text; end if;
  if position('عرض منتهٍ' in s) > 0 or position('خطة «مسودة»' in s) > 0 then f := f || 'T8.7 خطة منتهية أو مسودة وصلت'::text; end if;
  if position('المساحات من 120 إلى 150 م²' in s) = 0 then f := f || 'T8.8 ملخّص الوحدات لم يصل'::text; end if;
  if position('تبدأ الأسعار' in s) > 0 then f := f || 'T8.9 سعر الوحدات وصل والخيار مطفأ'::text; end if;
  if position('الموقع — T247' in s) > 0 or position('T247 a الموقع P1 ::' in s) = 0
     or position('الوحدات والمساحات — T247 d مساحات P2 ::' in s) = 0 then
    f := f || 'T8.10 عنوان المدخل للوكيل غير متوقّع (العنوان يحوي القسم ⇒ العنوان وحده)'::text;
  end if;

  update public.projects set kb_agent_unit_prices = true where id = p1;
  perform pg_temp.as_service();
  select string_agg(content, E'\n') into s from public.agent_project_knowledge(array[p1]);
  perform pg_temp.as_owner();
  if position('تبدأ الأسعار من 90,000,000 دينار' in coalesce(s, '')) = 0 then f := f || 'T8.11 الخيار مفعّل والسعر لم يصل'::text; end if;

  perform pg_temp.as_service();
  select string_agg(content, E'\n') into s from public.agent_project_knowledge(array[p2]);
  perform pg_temp.as_owner();
  if position('P2-AGENT-AREAS-v2' in coalesce(s, '')) = 0 or position('GENERAL-COMPANY' in coalesce(s, '')) > 0
     or position('P1-' in coalesce(s, '')) > 0 then
    f := f || 'T8.12 صفحة مقيّدة بـP2 لا تقرأ P2 وحده (كما يفعل الوكيل اليوم)'::text;
  end if;

  perform pg_temp.as_user(u_mgr);
  begin
    select count(*) into n from public.agent_project_knowledge(null);
    if n = 0 then f := f || 'T8.13 معاينة مديرة التسويق فارغة'::text; end if;
  exception when others then f := f || ('T8.13 مديرة التسويق لا تعاين: ' || sqlerrm);
  end;
  perform pg_temp.as_owner();

  -- ===================================================== T9 التدقيق
  select count(*) into n from public.audit_log where table_name = 'project_knowledge' and operation = 'INSERT' and actor = u_sup;
  if n <> 1 then f := f || 'T9.1 إضافة المشرف ليست في audit_log'::text; end if;
  select count(*) into n from public.audit_log where table_name = 'project_knowledge' and operation = 'UPDATE' and actor = u_mgr;
  if n < 2 then f := f || 'T9.2 تعديلات مديرة التسويق ليست في audit_log'::text; end if;

  -- ===================================================== T10 نسخ المعرفة الحالية (من seed_247)
  select count(*) into n from public.project_knowledge where source_kb_id is not null;
  if n <> (select count(*) from public.social_agent_kb where btrim(topic) <> '' and btrim(content) <> '') then
    f := f || format('T10.1 نُسخ %s مدخلاً', n);
  end if;
  -- T10.2 على بيانات البذرة وحدها (البيئة المعزولة). على الإنتاج: كل منسوخ له قسم غير «أخرى» إلا ما لا يطابق.
  if exists (select 1 from public.projects where id = seed_p) then
    select count(*) into n from public.project_knowledge k join public.social_agent_kb kb on kb.id = k.source_kb_id
     where (kb.topic = 'خطط الدفع (فلل)'    and k.section = 'خطط الدفع' and k.project_id = seed_p)
        or (kb.topic = 'الملكية والتواصل'   and k.section = 'الملكية والوثائق')
        or (kb.topic = 'الاسم والموقع'      and k.section = 'الموقع')
        or (kb.topic = 'حالة البناء والتسليم' and k.section = 'التسليم والإنجاز')
        or (kb.topic = 'قديم معطّل'         and not k.is_active)
        or (kb.topic = 'عن تلال'            and k.project_id is null and k.section = 'أخرى');
    if n <> 6 then f := f || format('T10.2 تصنيف المنسوخ: %s من 6 صحيحة', n); end if;
  end if;
  -- المنسوخ يطابق مصدره نصّاً وحالةً ومشروعاً
  select count(*) into n from public.project_knowledge k join public.social_agent_kb kb on kb.id = k.source_kb_id
   where k.content is distinct from left(btrim(kb.content), 4000) or k.is_active <> kb.is_active
      or k.project_id is distinct from kb.project_id or not k.for_agent;
  if n <> 0 then f := f || format('T10.4 %s منسوخاً لا يطابق مصدره', n); end if;
  select count(*) into n from public.social_agent_kb;
  if n <> kb_before then f := f || 'T10.3 social_agent_kb تغيّر'::text; end if;

  -- =====================================================
  if cardinality(f) = 0 then
    raise exception 'ROLLBACK_OK | T1–T10 (البنية والصلاحيات، القراءة لكل دور + الوسيط بلا داخلي + الحساب المنتهي، الكتابة للمحرّرين وحدهم، الختم، القيود، نصّ خطة الدفع، ملخّص الوحدات، ما يقرؤه الوكيل بلا داخلي/معطّل/متوقف/منتهٍ وبالسعر عند الخيار فقط، التدقيق، النسخ)';
  else
    raise exception 'FAILED | %', array_to_string(f, ' ; ');
  end if;
end $$;

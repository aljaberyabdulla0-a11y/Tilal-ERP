-- ============================================================
-- 250b — اختبارات 250 (تعديل تعليمات الصفحة)
--
-- للبيئة المعزولة وحدها: npm run test:sql250. لا تُشغَّل على الإنتاج: تُنشئ مستخدمين وصفحات.
-- كتلة واحدة تنتهي دائماً باستثناء ⇒ كل ما تكتبه يتراجع: ROLLBACK_OK | …  أو  FAILED | …
-- ============================================================
create or replace function pg_temp.as_user(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
  set local role authenticated;
end $$;
create or replace function pg_temp.as_owner() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;
create or replace function pg_temp.save(p_page text, p_text text, p_seen text) returns text language plpgsql as $$
declare r jsonb;
begin
  r := public.ai_page_set_instructions(p_page, p_text, p_seen);
  return 'ok ' || coalesce(r ->> 'persona', '(null)');
exception when others then return sqlstate || ' ' || sqlerrm;
end $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_owner(), pg_temp.save(text, text, text) to public;

do $$
declare
  f text[] := '{}'; n int := 0; r record; got text; v_now text; n_log int; n_aud int; a record; l record;
  before_p jsonb; after_p jsonb; other_p jsonb; e_mkt uuid := gen_random_uuid(); e_omkt uuid := gen_random_uuid();
  u_admin uuid := gen_random_uuid(); u_admin_x uuid := gen_random_uuid(); u_fol uuid := gen_random_uuid(); u_mkt uuid := gen_random_uuid();
  u_smgr uuid := gen_random_uuid(); u_sup uuid := gen_random_uuid(); u_emp uuid := gen_random_uuid(); u_gm uuid := gen_random_uuid();
  o_admin uuid := gen_random_uuid(); o_fol uuid := gen_random_uuid(); o_mkt uuid := gen_random_uuid();
begin
  insert into public.employees (id, user_id, full_name, employee_code, status) values
    (gen_random_uuid(), u_admin, 'مدير 250b', 'T250-1', 'active'), (gen_random_uuid(), u_fol, 'متابعة 250b', 'T250-2', 'active'),
    (e_mkt, u_mkt, 'تسويق 250b', 'T250-3', 'active'), (gen_random_uuid(), u_smgr, 'مبيعات 250b', 'T250-4', 'active'),
    (gen_random_uuid(), u_sup, 'مشرف 250b', 'T250-5', 'active'), (gen_random_uuid(), u_emp, 'موظف 250b', 'T250-6', 'active'),
    (gen_random_uuid(), o_admin, 'مدير منتهٍ 250b', 'T250-7', 'inactive'), (gen_random_uuid(), o_fol, 'متابعة منتهية 250b', 'T250-8', 'inactive'),
    (e_omkt, o_mkt, 'تسويق منتهٍ 250b', 'T250-9', 'inactive');
  insert into public.mkt_team (employee_id, mkt_role) values (e_mkt, 'مدير التسويق'), (e_omkt, 'مدير التسويق');
  insert into public.profiles (id, email, role, role_code) values
    (u_admin, 'a@250b.test', 'admin', 'admin'), (u_admin_x, 'x@250b.test', 'admin', 'admin'),   -- الثاني بلا صفّ موظف
    (u_fol, 'f@250b.test', 'followup_manager', 'followup_manager'), (u_mkt, 'm@250b.test', 'employee', 'employee'),
    (u_smgr, 'g@250b.test', 'supervisor', 'sales_manager'), (u_sup, 's@250b.test', 'supervisor', 'supervisor'),
    (u_emp, 'e@250b.test', 'employee', 'employee'),
    (o_admin, 'oa@250b.test', 'admin', 'admin'), (o_fol, 'of@250b.test', 'followup_manager', 'followup_manager'), (o_mkt, 'om@250b.test', 'employee', 'employee');
  insert into public.social_agent_pages (page_id, brand_name, persona, is_active) values
    ('2500001', 'صفحة 250b', 'قديم', true), ('2500002', 'صفحة أخرى 250b', 'لا يُمسّ', true);
  select to_jsonb(p) into other_p from public.social_agent_pages p where page_id = '2500002';

  -- ============================ T1 من يُقبل ومن يُرفض، وكل رفضٍ بلا أثر
  for r in select * from (values
      ('المدير', u_admin, 'ok'), ('مدير بلا صفّ موظف', u_admin_x, 'ok'), ('مدير المتابعة', u_fol, 'ok'), ('مدير التسويق', u_mkt, 'ok'),
      ('مدير المبيعات', u_smgr, 'لا صلاحية لتعديل'), ('المشرف', u_sup, 'لا صلاحية لتعديل'), ('الموظف', u_emp, 'لا صلاحية لتعديل'),
      ('مدير معطّل', o_admin, 'الحساب غير فعّال'), ('مدير متابعة معطّل', o_fol, 'الحساب غير فعّال'), ('مدير تسويق معطّل', o_mkt, 'الحساب غير فعّال'),
      ('بلا جلسة', null::uuid, 'تسجيل الدخول')) x(who, uid, want)
  loop
    update public.social_agent_pages set persona = 'قديم' where page_id = '2500001';
    select to_jsonb(p) into before_p from public.social_agent_pages p where page_id = '2500001';
    select count(*) into n_log from public.ai_activity_log; select count(*) into n_aud from public.audit_log;
    perform pg_temp.as_user(r.uid);
    got := pg_temp.save('2500001', 'جديد من ' || r.who, 'قديم');
    perform pg_temp.as_owner();
    n := n + 1;
    select to_jsonb(p) into after_p from public.social_agent_pages p where page_id = '2500001';
    if r.want = 'ok' then
      if got <> 'ok جديد من ' || r.who then f := f || format('T1 %s: %s', r.who, got); end if;
      -- persona وحدها تتغيّر
      if after_p <> before_p || jsonb_build_object('persona', 'جديد من ' || r.who) then f := f || format('T1 %s: تغيّر غير المقصود', r.who); end if;
      if (select count(*) from public.ai_activity_log) <> n_log + 1 or (select count(*) from public.audit_log) <> n_aud + 1 then
        f := f || format('T1 %s: السجلّ ليس حدثاً واحداً', r.who);
      end if;
    else
      if got not like '42501 %' || r.want || '%' then f := f || format('T1 %s: %s', r.who, got); end if;
      if after_p <> before_p or (select count(*) from public.ai_activity_log) <> n_log or (select count(*) from public.audit_log) <> n_aud then
        f := f || format('T1 %s: رُفض وترك أثراً', r.who);
      end if;
    end if;
  end loop;

  -- ============================ T2 ما يُسجَّل: النصّان كاملان في التدقيق، والأطوال وحدها في النشاط
  update public.social_agent_pages set persona = 'قديم' where page_id = '2500001';
  perform pg_temp.as_user(u_mkt); got := pg_temp.save('2500001', 'نصّ جديد', 'قديم'); perform pg_temp.as_owner();
  select * into a from public.audit_log order by at desc, id desc limit 1;
  if a.table_name <> 'social_agent_pages' or a.old_data ->> 'persona' <> 'قديم' or a.new_data ->> 'persona' <> 'نصّ جديد'
     or a.actor <> u_mkt or a.changed_fields <> '{persona}' then f := f || format('T2 التدقيق: %s', to_jsonb(a)); end if;
  select * into l from public.ai_activity_log order by id desc limit 1;
  if l.event_type <> 'CONFIG_UPDATED' or l.actor_user_id <> u_mkt or l.metadata ->> 'page_id' <> '2500001'
     or (l.metadata ->> 'from_length')::int <> 4 or (l.metadata ->> 'to_length')::int <> 8 or l.metadata::text like '%جديد%' then
    f := f || format('T2 النشاط: %s', to_jsonb(l));
  end if;

  -- ============================ T3 تعديلان متزامنان: الثاني يُرفض ولا يضيع الأول
  perform pg_temp.as_user(u_admin); got := pg_temp.save('2500001', 'تعديل المدير', 'قديم'); perform pg_temp.as_owner();
  if got not like '%تغيّرت التعليمات بعد فتحها%' then f := f || ('T3.1 ' || got); end if;
  select persona into v_now from public.social_agent_pages where page_id = '2500001';
  if v_now <> 'نصّ جديد' then f := f || ('T3.2 ' || v_now); end if;
  perform pg_temp.as_user(u_admin); got := pg_temp.save('2500001', 'تعديل المدير', null); perform pg_temp.as_owner();
  if got not like '%تغيّرت التعليمات بعد فتحها%' then f := f || ('T3.3 رآها فارغة: ' || got); end if;

  -- ============================ T4 النصّ: التنظيف، بلا تغيير، الإزالة، الإضافة من فراغ، الطول، صفحة غير موجودة
  perform pg_temp.as_user(u_admin);
  got := pg_temp.save('2500001', E'  \r\n# عنوان\r\n\r\n- سطر  \r\n', 'نصّ جديد');
  if got <> E'ok # عنوان\n\n- سطر' then f := f || ('T4.1 ' || got); end if;
  perform pg_temp.as_owner(); select count(*) into n_log from public.ai_activity_log; select count(*) into n_aud from public.audit_log; perform pg_temp.as_user(u_admin);
  got := pg_temp.save('2500001', E'# عنوان\n\n- سطر\n', E'# عنوان\n\n- سطر');
  perform pg_temp.as_owner();
  if got not like 'ok %' or (select count(*) from public.ai_activity_log) <> n_log or (select count(*) from public.audit_log) <> n_aud then f := f || ('T4.2 بلا تغيير: ' || got); end if;
  perform pg_temp.as_user(u_admin);
  got := pg_temp.save('2500001', E' \n ', E'# عنوان\n\n- سطر');
  if got <> 'ok (null)' then f := f || ('T4.3 الإزالة: ' || got); end if;
  got := pg_temp.save('2500001', repeat('ع', 6000), '');
  if got <> 'ok ' || repeat('ع', 6000) then f := f || ('T4.4 6000 من فراغ: ' || left(got, 80)); end if;
  got := pg_temp.save('2500001', repeat('ع', 6001), repeat('ع', 6000));
  if got not like '%أطول من 6000%' then f := f || ('T4.5 6001: ' || left(got, 80)); end if;
  got := pg_temp.save('999', 'x', null);
  if got not like '%الصفحة غير موجودة%' then f := f || ('T4.6 ' || got); end if;
  got := pg_temp.save(null, 'x', null);
  if got not like '%الصفحة غير موجودة%' then f := f || ('T4.7 ' || got); end if;
  perform pg_temp.as_owner();

  -- ============================ T5 الصفحة الأخرى لم تُمسّ، والمحفّز يعود يعمل بعد الدالّة في المعاملة نفسها
  if (select to_jsonb(p) from public.social_agent_pages p where page_id = '2500002') <> other_p then f := f || 'T5.1 الصفحة الأخرى تغيّرت'::text; end if;
  select count(*) into n_log from public.ai_activity_log;
  update public.social_agent_pages set brand_name = 'اسم آخر' where page_id = '2500002';
  if (select count(*) from public.ai_activity_log) <> n_log + 1 then f := f || 'T5.2 المحفّز بقي صامتاً'::text; end if;
  if has_function_privilege('anon', 'public.ai_page_set_instructions(text,text,text)', 'execute') then f := f || 'T5.3 anon ينفّذ'::text; end if;

  if cardinality(f) > 0 then raise exception 'FAILED | % | %', cardinality(f), array_to_string(f, E'\n'); end if;
  raise exception 'ROLLBACK_OK | % حساباً، والسجلّ، والتعديل المتزامن، وتنظيف النصّ وحدوده', n;
end $$;

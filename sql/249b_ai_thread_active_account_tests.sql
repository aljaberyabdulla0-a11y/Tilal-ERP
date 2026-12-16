-- ============================================================
-- 249b — اختبارات 249 (الحساب غير الفعّال لا يتحكّم بالمحادثات)
--
-- للبيئة المعزولة وحدها: npm run test:sql249. لا تُشغَّل على الإنتاج: تُنشئ مستخدمين ومحادثات.
-- كتلة واحدة تنتهي دائماً باستثناء ⇒ كل ما تكتبه يتراجع: ROLLBACK_OK | …  أو  FAILED | …
-- كل حساب يُجرَّب بجلسة صالحة (role authenticated + request.jwt.claims)، ومحادثة تقبل الإجراء فعلاً،
-- فلا يُرفض إلا لسبب يخصّ الحساب أو نطاقه. النتيجة تُقارن بالرسالة لا بمجرّد وقوع خطأ.
-- ============================================================
create or replace function pg_temp.as_user(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;
create or replace function pg_temp.as_owner() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;
-- ينادي الدالّة كما تناديها الواجهة: بالمعرّف وحده (والموظف في الإسناد)
create or replace function pg_temp.call_fn(p_fn text, p_thread uuid, p_emp uuid) returns text language plpgsql as $$
begin
  case p_fn
    when 'takeover' then perform public.ai_thread_takeover(p_thread);
    when 'release'  then perform public.ai_thread_release(p_thread);
    when 'assign'   then perform public.ai_thread_assign(p_thread, p_emp);
    when 'close'    then perform public.ai_thread_close(p_thread);
  end case;
  return 'ok';
exception when others then return sqlstate || ' ' || sqlerrm;
end $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_owner(), pg_temp.call_fn(text, uuid, uuid) to public;

do $$
declare
  f text[] := '{}'; n int := 0; r record; fn text; got text; want text; before_t jsonb; after_t jsonb; n_log int; n_not int; v_agent uuid;
  u_admin uuid := gen_random_uuid(); u_admin_x uuid := gen_random_uuid(); u_fol uuid := gen_random_uuid(); u_mkt uuid := gen_random_uuid();
  u_smgr uuid := gen_random_uuid(); u_sup uuid := gen_random_uuid(); u_emp uuid := gen_random_uuid();
  o_admin uuid := gen_random_uuid(); o_fol uuid := gen_random_uuid(); o_mkt uuid := gen_random_uuid(); o_smgr uuid := gen_random_uuid(); o_sup uuid := gen_random_uuid();
  e_mkt uuid := gen_random_uuid(); e_omkt uuid := gen_random_uuid(); e_sup uuid := gen_random_uuid(); e_osup uuid := gen_random_uuid();
  e_emp uuid := gen_random_uuid(); e_out uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
  t_in uuid; t_out uuid;
begin
  -- ============================ بيانات وهمية: نسخة فعّالة ونسخة معطّلة من كل دور
  insert into public.projects (id, name, supervisor_id) values (p1, 'مشروع-249b-أ', e_sup), (p2, 'مشروع-249b-ب', null);
  insert into public.employees (id, user_id, full_name, employee_code, status, project_id) values
    (gen_random_uuid(), u_admin, 'مدير 249b', 'T249-1', 'active', null),
    (gen_random_uuid(), u_fol, 'متابعة 249b', 'T249-2', 'active', null),
    (e_mkt, u_mkt, 'تسويق 249b', 'T249-3', 'active', null),
    (gen_random_uuid(), u_smgr, 'مبيعات 249b', 'T249-4', 'active', null),
    (e_sup, u_sup, 'مشرف 249b', 'T249-5', 'active', p1),
    (e_emp, u_emp, 'موظف 249b', 'T249-6', 'active', p1),
    (e_out, null, 'موظف خارج الفريق 249b', 'T249-7', 'active', p2),
    (gen_random_uuid(), o_admin, 'مدير منتهٍ 249b', 'T249-8', 'inactive', null),
    (gen_random_uuid(), o_fol, 'متابعة منتهية 249b', 'T249-9', 'inactive', null),
    (e_omkt, o_mkt, 'تسويق منتهٍ 249b', 'T249-10', 'inactive', null),
    (gen_random_uuid(), o_smgr, 'مبيعات منتهية 249b', 'T249-11', 'inactive', null),
    (e_osup, o_sup, 'مشرف منتهٍ 249b', 'T249-12', 'inactive', p1);
  insert into public.mkt_team (employee_id, mkt_role) values (e_mkt, 'مدير التسويق'), (e_omkt, 'مدير التسويق');
  insert into public.profiles (id, email, role, role_code) values
    (u_admin, 'a@249b.test', 'admin', 'admin'), (u_admin_x, 'x@249b.test', 'admin', 'admin'),      -- الثاني بلا صفّ موظف
    (u_fol, 'f@249b.test', 'followup_manager', 'followup_manager'),
    (u_mkt, 'm@249b.test', 'employee', 'employee'),                                                  -- كما في الإنتاج: دوره من mkt_team
    (u_smgr, 'g@249b.test', 'supervisor', 'sales_manager'), (u_sup, 's@249b.test', 'supervisor', 'supervisor'),
    (u_emp, 'e@249b.test', 'employee', 'employee'),
    (o_admin, 'oa@249b.test', 'admin', 'admin'), (o_fol, 'of@249b.test', 'followup_manager', 'followup_manager'),
    (o_mkt, 'om@249b.test', 'employee', 'employee'), (o_smgr, 'og@249b.test', 'supervisor', 'sales_manager'),
    (o_sup, 'os@249b.test', 'supervisor', 'supervisor');
  insert into public.clients (id, name, owner_id) values (c1, 'عميل داخل 249b', e_emp), (c2, 'عميل خارج 249b', e_out);
  insert into public.social_agent_pages (page_id, brand_name, is_active) values ('test-page-249b', 'صفحة 249b', true);
  insert into public.social_agent_threads (platform, page_id, user_ref, client_id) values ('messenger', 'test-page-249b', 'in', c1) returning id into t_in;
  insert into public.social_agent_threads (platform, page_id, user_ref, client_id) values ('messenger', 'test-page-249b', 'out', c2) returning id into t_out;

  -- ============================ T1 كل حساب × كل دالّة × محادثة داخل نطاق المشرف وخارجه
  -- in_ok / out_ok: 'ok' أو جزء من رسالة الرفض المتوقّعة
  for r in select * from (values
      ('المدير',                  u_admin,   'ok', 'ok'),
      ('مدير بلا صفّ موظف',        u_admin_x, 'ok', 'ok'),
      ('مدير المتابعة',            u_fol,     'ok', 'ok'),
      ('مدير التسويق',             u_mkt,     'ok', 'ok'),
      ('مدير المبيعات',            u_smgr,    'ok', 'ok'),
      ('المشرف',                  u_sup,     'ok', 'خارج نطاقك'),
      ('الموظف (قراءة)',           u_emp,     'لا صلاحية ل', 'لا صلاحية ل'),
      ('مدير معطّل',               o_admin,   'الحساب غير فعّال', 'الحساب غير فعّال'),
      ('مدير متابعة معطّل',         o_fol,     'الحساب غير فعّال', 'الحساب غير فعّال'),
      ('مدير تسويق معطّل',          o_mkt,     'الحساب غير فعّال', 'الحساب غير فعّال'),
      ('مدير مبيعات معطّل',         o_smgr,    'الحساب غير فعّال', 'الحساب غير فعّال'),
      ('مشرف معطّل',               o_sup,     'الحساب غير فعّال', 'الحساب غير فعّال')) x(who, uid, in_ok, out_ok)
  loop
    foreach fn in array array['takeover', 'release', 'assign', 'close'] loop
      for i in 1..2 loop
        want := case i when 1 then r.in_ok else r.out_ok end;
        -- حالة البداية: ما يجعل الإجراء يغيّر شيئاً فعلاً
        update public.social_agent_threads
           set status = case fn when 'release' then 'human' else 'bot' end, taken_over_by = null, taken_over_at = null,
               closed_at = null, closed_by = null, assigned_employee_id = null, assigned_at = null, assigned_by = null
         where id in (t_in, t_out);
        select to_jsonb(t) into before_t from public.social_agent_threads t where id = case i when 1 then t_in else t_out end;
        select count(*) into n_log from public.ai_activity_log; select count(*) into n_not from public.notifications;

        perform pg_temp.as_user(r.uid);
        got := pg_temp.call_fn(fn, (before_t ->> 'id')::uuid, e_emp);
        perform pg_temp.as_owner();
        n := n + 1;

        select to_jsonb(t) into after_t from public.social_agent_threads t where id = (before_t ->> 'id')::uuid;
        if want = 'ok' then
          if got <> 'ok' then f := f || format('T1 %s/%s/%s: رُفض: %s', r.who, fn, i, got);
          elsif after_t = before_t or (select count(*) from public.ai_activity_log) <> n_log + 1 then
            f := f || format('T1 %s/%s/%s: قُبل بلا أثر أو بلا سجلّ', r.who, fn, i);
          end if;
        elsif got = 'ok' then f := f || format('T1 %s/%s/%s: قُبل', r.who, fn, i);
        else
          if got not like '42501 %' || want || '%' then f := f || format('T1 %s/%s/%s: رسالة أخرى: %s', r.who, fn, i, got); end if;
          if after_t <> before_t or (select count(*) from public.ai_activity_log) <> n_log or (select count(*) from public.notifications) <> n_not then
            f := f || format('T1 %s/%s/%s: رُفض وترك أثراً', r.who, fn, i);
          end if;
        end if;
      end loop;
    end loop;
  end loop;

  -- ============================ T2 التعطيل أثناء الجلسة: الرمز نفسه، والرفض من النداء التالي
  update public.social_agent_threads set status = 'bot', taken_over_by = null where id = t_in;
  perform pg_temp.as_user(u_fol);
  got := pg_temp.call_fn('takeover', t_in, null);
  perform pg_temp.as_owner();
  if got <> 'ok' then f := f || ('T2.1 قبل التعطيل: ' || got); end if;
  update public.employees set status = 'inactive' where user_id = u_fol;
  perform pg_temp.as_user(u_fol);
  got := pg_temp.call_fn('release', t_in, null);
  perform pg_temp.as_owner();
  if got not like '42501 %الحساب غير فعّال%' then f := f || ('T2.2 بعد التعطيل: ' || got); end if;
  -- محادثته لا تعلق: يرجعها مدير فعّال
  perform pg_temp.as_user(u_admin);
  got := pg_temp.call_fn('release', t_in, null);
  perform pg_temp.as_owner();
  if got <> 'ok' then f := f || ('T2.3 مدير يرجع محادثة المعطّل: ' || got); end if;
  update public.employees set status = 'active' where user_id = u_fol;
  perform pg_temp.as_user(u_fol);
  got := pg_temp.call_fn('close', t_in, null);
  perform pg_temp.as_owner();
  if got <> 'ok' then f := f || ('T2.4 بعد إعادة التفعيل: ' || got); end if;

  -- ============================ T3 تشغيل الوكيل وإيقافه: لم يتغيّر
  select id into v_agent from public.ai_agents where code = 'social-main';
  for r in select * from (values ('المدير', u_admin, true), ('مدير معطّل', o_admin, false), ('مدير المتابعة', u_fol, false),
                                 ('مدير التسويق', u_mkt, false), ('مدير المبيعات', u_smgr, false), ('المشرف', u_sup, false)) x(who, uid, allowed) loop
    perform pg_temp.as_user(r.uid);
    begin perform public.ai_agent_set_state(v_agent, 'stopped'); got := 'ok'; exception when others then got := sqlerrm; end;
    perform pg_temp.as_owner();
    if (got = 'ok') <> r.allowed or (not r.allowed and got not like '%لا صلاحية%') then f := f || format('T3 %s: %s', r.who, got); end if;
  end loop;

  if cardinality(f) > 0 then raise exception 'FAILED | % | %', cardinality(f), array_to_string(f, E'\n'); end if;
  raise exception 'ROLLBACK_OK | % نداء × نطاق، والتعطيل أثناء الجلسة، وتشغيل الوكيل', n;
end $$;

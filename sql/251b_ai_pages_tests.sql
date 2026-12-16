-- ============================================================
-- 251b — اختبارات 251 (إضافة صفحة وتفعيلها)
--
-- للبيئة المعزولة وحدها: npm run test:sql251. لا تُشغَّل على الإنتاج.
-- كتلة واحدة تنتهي دائماً باستثناء ⇒ ROLLBACK_OK | …  أو  FAILED | …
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
create or replace function pg_temp.add_page(i uuid, b text, ig text, pr uuid[], d uuid, a uuid) returns text language plpgsql as $$
begin return 'ok ' || public.ai_page_add(i, b, ig, pr, d, a)::text; exception when others then return sqlstate || ' ' || sqlerrm; end $$;
create or replace function pg_temp.turn(p text, v boolean) returns text language plpgsql as $$
begin return 'ok ' || public.ai_page_set_active(p, v)::text; exception when others then return sqlstate || ' ' || sqlerrm; end $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_owner(), pg_temp.add_page(uuid, text, text, uuid[], uuid, uuid), pg_temp.turn(text, boolean) to public;

do $$
declare
  f text[] := '{}'; n int := 0; r record; got text; n_log int; n_aud int; pg public.social_agent_pages%rowtype;
  u_admin uuid := gen_random_uuid(); u_mm uuid := gen_random_uuid(); u_fol uuid := gen_random_uuid(); u_mkt uuid := gen_random_uuid(); u_sm uuid := gen_random_uuid();
  u_emp uuid := gen_random_uuid(); o_admin uuid := gen_random_uuid(); e_mkt uuid := gen_random_uuid(); e_ok uuid := gen_random_uuid(); e_out uuid := gen_random_uuid();
  i_ok uuid := gen_random_uuid(); i_two uuid := gen_random_uuid(); i_nopage uuid := gen_random_uuid(); i_google uuid := gen_random_uuid(); i_cand uuid := gen_random_uuid(); i_notoken uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid();
begin
  insert into public.projects (id, name) values (p1, 'مشروع-251-أ'), (p2, 'مشروع-251-ب');
  insert into public.employees (id, user_id, full_name, employee_code, status) values
    (gen_random_uuid(), u_admin, 'مدير 251b', 'T251-1', 'active'), (gen_random_uuid(), u_fol, 'متابعة 251b', 'T251-2', 'active'), (e_mkt, u_mkt, 'تسويق 251b', 'T251-3', 'active'),
    (gen_random_uuid(), o_admin, 'مدير منتهٍ 251b', 'T251-4', 'inactive'), (e_ok, u_emp, 'موظف 251b', 'T251-5', 'active'), (e_out, null, 'موظف منتهٍ 251b', 'T251-6', 'inactive');
  insert into public.mkt_team (employee_id, mkt_role) values (e_mkt, 'مدير التسويق');
  insert into auth.users (id) select unnest(array[u_admin, u_mm, u_fol, u_mkt, u_sm, u_emp, o_admin]) on conflict do nothing;
  insert into public.profiles (id, email, role, role_code) values
    (u_admin, 'a@251b.test', 'admin', 'admin'), (u_mm, 'mm@251b.test', 'employee', 'marketing_manager'), (u_fol, 'f@251b.test', 'followup_manager', 'followup_manager'),
    (u_mkt, 'm@251b.test', 'employee', 'employee'), (u_sm, 's@251b.test', 'supervisor', 'sales_manager'), (u_emp, 'e@251b.test', 'employee', 'employee'), (o_admin, 'oa@251b.test', 'admin', 'admin');
  insert into public.mkt_integrations (id, provider, name, page_ref, account_ref, is_active, is_candidate) values
    (i_ok, 'meta', 'ت1', '2510001', 'a1', true, false), (i_two, 'meta', 'ت2', ' 2510002 ', 'a2', true, false), (i_nopage, 'meta', 'ت3', null, 'a3', true, false),
    (i_google, 'google_ads', 'ت4', '2510004', 'a4', true, false), (i_cand, 'meta', 'ت5', '2510005', 'a5', false, true), (i_notoken, 'meta', 'ت6', '2510006', 'a6', true, false);
  insert into public.mkt_integration_secrets (integration_id, vault_secret_id) values (i_ok, gen_random_uuid()), (i_two, gen_random_uuid());

  -- ============================ T1 من يُقبل ومن يُرفض، وكل رفضٍ بلا أثر
  for r in select * from (values ('المدير', u_admin, 'ok'), ('مدير تسويق برمز الدور', u_mm, 'ok'), ('مدير المتابعة', u_fol, 'لا صلاحية لإدارة'), ('مدير التسويق (دوره موظف)', u_mkt, 'لا صلاحية لإدارة'),
      ('مدير المبيعات', u_sm, 'لا صلاحية لإدارة'), ('الموظف', u_emp, 'لا صلاحية لإدارة'), ('مدير معطّل', o_admin, 'الحساب غير فعّال'), ('بلا جلسة', null::uuid, 'تسجيل الدخول')) x(who, uid, want) loop
    delete from public.social_agent_pages where page_id = '2510001';
    insert into public.social_agent_pages (page_id, brand_name, integration_id, is_active) values ('2510099', 'قائمة', i_ok, false) on conflict (page_id) do update set is_active = false;
    select count(*) into n_log from public.ai_activity_log; select count(*) into n_aud from public.audit_log;
    perform pg_temp.as_user(r.uid);
    got := pg_temp.add_page(i_ok, 'صفحة', null, null, null, null);
    if r.want = 'ok' and got <> 'ok {"page_id": "2510001", "is_active": false}' or r.want <> 'ok' and got not like '42501 %' || r.want || '%' then f := f || format('T1 إضافة %s: %s', r.who, got); end if;
    got := pg_temp.turn('2510099', true);
    if (got like 'ok %') <> (r.want = 'ok') or r.want <> 'ok' and got not like '42501 %' || r.want || '%' then f := f || format('T1 تفعيل %s: %s', r.who, got); end if;
    perform pg_temp.as_owner();
    n := n + 2;
    if (select count(*) from public.ai_activity_log) <> n_log + 2 * (r.want = 'ok')::int
       or (select count(*) from public.audit_log) <> n_aud + 2 * (r.want = 'ok')::int
       or (r.want <> 'ok' and exists (select 1 from public.social_agent_pages where page_id = '2510001' or (page_id = '2510099' and is_active))) then f := f || format('T1 %s: السجلّ أو الأثر', r.who); end if;
  end loop;
  delete from public.social_agent_pages where page_id in ('2510001', '2510099');

  -- ============================ T2 الصفّ كما طُلب، ومعطّل، ومعرّفه من التكامل منظَّفاً
  perform pg_temp.as_user(u_admin);
  got := pg_temp.add_page(i_two, '  أبراج  ', ' 17840001 ', array[p1, p2, p1], p1, e_ok);
  perform pg_temp.as_owner();
  select * into pg from public.social_agent_pages where page_id = '2510002';
  if pg.page_id is null or pg.brand_name <> 'أبراج' or pg.ig_account_id <> '17840001' or cardinality(pg.project_ids) <> 2 or pg.default_project_id <> p1 or pg.assign_to <> e_ok
     or pg.integration_id <> i_two or pg.is_active or pg.persona is not null or pg.agent_id is null then f := f || format('T2 %s | %s', got, to_jsonb(pg)); end if;

  -- ============================ T3 المرفوض
  perform pg_temp.as_user(u_admin);
  for r in select * from (values
      ('بلا معرّف صفحة', pg_temp.add_page(i_nopage, 'صفحة', null, null, null, null), 'التكامل لا يصلح'), ('ليس Meta', pg_temp.add_page(i_google, 'صفحة', null, null, null, null), 'التكامل لا يصلح'),
      ('مرشّح', pg_temp.add_page(i_cand, 'صفحة', null, null, null, null), 'التكامل لا يصلح'), ('تكامل غير موجود', pg_temp.add_page(gen_random_uuid(), 'صفحة', null, null, null, null), 'التكامل لا يصلح'),
      ('تكرار', pg_temp.add_page(i_two, 'صفحة', null, null, null, null), 'مسجّلة للوكيل مسبقاً'), ('إنستغرام مأخوذ', pg_temp.add_page(i_ok, 'صفحة', '17840001', null, null, null), 'إنستغرام مربوط'),
      ('إنستغرام باسم', pg_temp.add_page(i_ok, 'صفحة', '@tilal', null, null, null), 'غير صحيحة'), ('اسم فارغ', pg_temp.add_page(i_ok, '  ', null, null, null, null), 'غير صحيحة'),
      ('اسم طويل', pg_temp.add_page(i_ok, repeat('س', 81), null, null, null, null), 'غير صحيحة'), ('مشروع غير موجود', pg_temp.add_page(i_ok, 'صفحة', null, array[gen_random_uuid()], null, null), 'غير صحيحة'),
      ('الافتراضي خارج القائمة', pg_temp.add_page(i_ok, 'صفحة', null, array[p1], p2, null), 'غير صحيحة'), ('موظف منتهٍ', pg_temp.add_page(i_ok, 'صفحة', null, null, null, e_out), 'غير موجود أو غير فعّال'),
      ('تفعيل صفحة غير موجودة', pg_temp.turn('999', true), 'الصفحة غير موجودة'), ('تفعيل بلا قيمة', pg_temp.turn('2510002', null), 'غير صحيحة')) x(what, res, want) loop
    if r.res not like '%' || r.want || '%' or r.res like 'ok %' then f := f || format('T3 %s: %s', r.what, r.res); end if;
  end loop;
  -- قائمة مشاريع فارغة = كل المشاريع
  got := pg_temp.add_page(i_ok, 'صفحة', '', '{}', p2, null);
  perform pg_temp.as_owner();
  if got not like 'ok %' or (select project_ids is not null or default_project_id <> p2 or ig_account_id is not null from public.social_agent_pages where page_id = '2510001') then f := f || ('T3 كل المشاريع: ' || got); end if;

  -- ============================ T4 التفعيل: يشترط الرمز، والتكرار بلا سجلّ، والتعطيل لا يشترط شيئاً
  perform pg_temp.as_user(u_admin); got := pg_temp.add_page(i_notoken, 'بلا رمز', null, null, null, null) || pg_temp.turn('2510006', true); perform pg_temp.as_owner();
  if got not like '%لا رمز محفوظ%' then f := f || ('T4.1 ' || got); end if;
  select count(*) into n_log from public.ai_activity_log;
  perform pg_temp.as_user(u_admin); got := pg_temp.turn('2510002', true) || pg_temp.turn('2510002', true); perform pg_temp.as_owner();
  if not (select is_active from public.social_agent_pages where page_id = '2510002') or (select count(*) from public.ai_activity_log) <> n_log + 1 then f := f || ('T4.2 ' || got); end if;
  delete from public.mkt_integration_secrets where integration_id = i_two;
  perform pg_temp.as_user(u_admin); got := pg_temp.turn('2510002', false); perform pg_temp.as_owner();
  if got not like 'ok %' or (select is_active from public.social_agent_pages where page_id = '2510002') then f := f || ('T4.3 ' || got); end if;
  perform pg_temp.as_user(u_admin);
  begin perform public.ai_pages_guard(); f := f || 'T5 الحارس يُنادى مباشرةً'::text; exception when insufficient_privilege then null; end;
  perform pg_temp.as_owner();

  if cardinality(f) > 0 then raise exception 'FAILED | % | %', cardinality(f), array_to_string(f, E'\n'); end if;
  raise exception 'ROLLBACK_OK | % نداء صلاحية، والصفّ المحفوظ، و14 مدخلاً مرفوضاً، والتفعيل', n;
end $$;

-- ============================================================
-- 237b — اختبارات 237 (أساس مركز الذكاء)
--
-- كتلة واحدة تنتهي دائماً باستثناء ⇒ كل ما تكتبه يتراجع:
--   ROLLBACK_OK | …   نجحت كل الحالات
--   FAILED | …        يذكر الحالات الفاشلة
--
-- تُنشئ بياناتها الوهمية بنفسها (حسابات، موظفون، مشاريع، عملاء، صفحة، محادثات) — لا تعتمد على بيانات حقيقية.
-- مكتوبة للبيئة المعزولة (sql/isolated — PGlite بنسخة بنية الإنتاج)، حيث profiles بلا مفتاح أجنبي إلى auth.users.
-- الأدوار: الكتابات بصلاحية v5 تُنفَّذ بـset local role service_role؛ المستخدمون بـauthenticated + request.jwt.claims
-- (RLS مفعّلة فعلاً — لا postgres الذي يتجاوزها).
-- ============================================================

create or replace function pg_temp.as_user(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;

create or replace function pg_temp.as_role(p_role text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
  execute format('set local role %I', p_role);
end $$;

create or replace function pg_temp.as_owner() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;

-- الافتراضي في Supabase يسحب EXECUTE من PUBLIC لكل دالّة جديدة — حتى المؤقّتة
grant execute on function pg_temp.as_user(uuid), pg_temp.as_role(text), pg_temp.as_owner() to public;

do $$
declare
  f text[] := '{}';
  n int; n2 int; v jsonb; b boolean; s text; r record;
  -- الحسابات
  u_admin uuid := gen_random_uuid(); u_mkt uuid := gen_random_uuid(); u_smgr uuid := gen_random_uuid();
  u_sup uuid := gen_random_uuid(); u_emp1 uuid := gen_random_uuid(); u_emp2 uuid := gen_random_uuid();
  u_viewer uuid := gen_random_uuid(); u_off uuid := gen_random_uuid();
  -- الموظفون
  e_mkt uuid := gen_random_uuid(); e_smgr uuid := gen_random_uuid(); e_sup uuid := gen_random_uuid();
  e1 uuid := gen_random_uuid(); e2 uuid := gen_random_uuid(); e_off uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); c_off uuid := gen_random_uuid();
  v_page text := 'test-page-237b';
  v_agent uuid; tA uuid; tB uuid; tC uuid; tD uuid; v_intake uuid; v_msg uuid;
  v_enabled_before jsonb;
  v_key boolean; v_st text; v_md text; v_was boolean; v_act text;
begin
  -- ===================================================== T1 البنية والبذرة
  select id into v_agent from public.ai_agents where code = 'social-main';
  select count(*) into n from public.ai_agents;
  if v_agent is null or n <> 1 then f := f || format('T1.1 ai_agents: %s rows, social-main=%s', n, v_agent); end if;
  select (s2.value = 'true'::jsonb) = (a.status = 'running') into b
    from public.ai_agents a, public.social_agent_settings s2 where a.id = v_agent and s2.key = 'enabled';
  if b is not true then f := f || 'T1.2 حالة social-main لا تطابق social_agent_settings.enabled'::text; end if;
  select count(*) into n from public.social_agent_pages where agent_id is null;
  if n <> 0 then f := f || format('T1.3 %s صفحة بلا agent_id', n); end if;
  select count(*) into n from public.app_modules where code like 'ai\_%';
  if n <> 4 then f := f || format('T1.4 app_modules ai_*: %s', n); end if;
  select count(*) into n from public.role_permissions where module like 'ai\_%';
  if n <> 19 then f := f || format('T1.5 role_permissions ai_*: %s (expected 19)', n); end if;
  select count(*) into n from pg_publication_tables where pubname = 'supabase_realtime'
     and tablename in ('social_agent_threads', 'social_agent_messages', 'ai_activity_log', 'ai_agents');
  if n <> 4 then f := f || format('T1.6 realtime tables: %s', n); end if;
  if not has_function_privilege('authenticated', 'public.ai_thread_takeover(uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.ai_thread_takeover(uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.ai_log(text,uuid,uuid,uuid,text,text,jsonb,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.ai_apply_runtime(uuid)', 'execute')
     or has_table_privilege('authenticated', 'public.ai_activity_log', 'insert')
     or has_table_privilege('authenticated', 'public.ai_agents', 'update') then
    f := f || 'T1.7 صلاحيات التنفيذ/الجداول ليست الأدنى المقصودة'::text;
  end if;
  select value into v_enabled_before from public.social_agent_settings where key = 'enabled';

  -- ===================================================== البيانات الوهمية
  insert into public.projects (id, name, supervisor_id) values (p1, 'مشروع-237b-أ', e_sup), (p2, 'مشروع-237b-ب', null);
  insert into public.employees (id, user_id, full_name, employee_code, status, project_id) values
    (e_mkt,  u_mkt,  'مدير تسويق 237b', 'T237-1', 'active', null),
    (e_smgr, u_smgr, 'مدير مبيعات 237b', 'T237-2', 'active', null),
    (e_sup,  u_sup,  'مشرف 237b',       'T237-3', 'active', p1),
    (e1,     u_emp1, 'موظف أ 237b',      'T237-4', 'active', p1),
    (e2,     u_emp2, 'موظف ب 237b',      'T237-5', 'active', p2),
    (e_off,  u_off,  'موظف موقوف 237b',  'T237-6', 'inactive', p1);
  insert into public.mkt_team (employee_id, mkt_role) values (e_mkt, 'مدير التسويق');
  insert into public.profiles (id, email, role, role_code) values
    (u_admin, 'admin@237b.test', 'admin', 'admin'),
    (u_mkt, 'mkt@237b.test', 'marketing', 'marketing_manager'),
    (u_smgr, 'smgr@237b.test', 'supervisor', 'sales_manager'),
    (u_sup, 'sup@237b.test', 'supervisor', 'supervisor'),
    (u_emp1, 'e1@237b.test', 'employee', 'employee'),
    (u_emp2, 'e2@237b.test', 'employee', 'sales_employee'),
    (u_viewer, 'viewer@237b.test', 'viewer', 'viewer'),
    (u_off, 'off@237b.test', 'employee', 'employee');
  insert into public.clients (id, name, owner_id) values (c1, 'عميل أ', e1), (c2, 'عميل ب', e2), (c_off, 'عميل موقوف', e_off);
  insert into public.social_agent_pages (page_id, brand_name, is_active) values (v_page, 'صفحة اختبار 237b', true);
  update public.social_agent_pages set agent_id = v_agent where page_id = v_page;

  -- ===================================================== T2 مسار كتابة v5 (service_role) — المحفّزات تسجّل ولا تعطّل
  perform pg_temp.as_role('service_role');
  insert into public.social_agent_threads (platform, page_id, user_ref) values ('messenger', v_page, 'cust-A')
    on conflict (platform, page_id, user_ref) do nothing;
  insert into public.social_agent_threads (platform, page_id, user_ref) values ('messenger', v_page, 'cust-A')
    on conflict (platform, page_id, user_ref) do nothing;                                    -- إعادة Meta
  insert into public.social_agent_threads (platform, page_id, user_ref) values ('instagram', v_page, 'cust-B') on conflict do nothing;
  insert into public.social_agent_threads (platform, page_id, user_ref) values ('messenger', v_page, 'cust-C') on conflict do nothing;
  insert into public.social_agent_threads (platform, page_id, user_ref) values ('messenger', v_page, 'cust-D') on conflict do nothing;
  select id into tA from public.social_agent_threads where page_id = v_page and user_ref = 'cust-A';
  select id into tB from public.social_agent_threads where page_id = v_page and user_ref = 'cust-B';
  select id into tC from public.social_agent_threads where page_id = v_page and user_ref = 'cust-C';
  select id into tD from public.social_agent_threads where page_id = v_page and user_ref = 'cust-D';
  update public.social_agent_threads set client_id = c1 where id = tA;
  update public.social_agent_threads set client_id = c2 where id = tB;
  update public.social_agent_threads set client_id = c_off where id = tD;
  insert into public.social_agent_messages (thread_id, direction, external_mid, body) values (tA, 'in', 'mid.237b.1', 'مرحبا') returning id into v_msg;
  insert into public.social_agent_messages (thread_id, direction, body, model, tool_calls, tokens_in, tokens_out)
    values (tA, 'out', 'أهلاً بيك', 'claude-sonnet-5-5', '[{"name":"save_lead","input":{},"result":"x","error":false}]', 110, 25);
  insert into public.social_agent_messages (thread_id, direction, external_mid, body, model) values (tA, 'out', 'mid.237b.2', 'ردّ موظف', 'human')
    on conflict (external_mid) do nothing;
  insert into public.social_agent_messages (thread_id, direction, external_mid, body) values (tB, 'in', 'mid.237b.3', 'سؤال');
  update public.social_agent_threads set status = 'human' where id = tC;                                    -- echo / handoff_to_human
  insert into public.crm_lead_intake (provider, external_id, raw) values ('social_agent', tB::text || ':964770', '{}') returning id into v_intake;
  update public.social_agent_threads set lead_intake_id = v_intake, handed_off_at = now() where id = tB;
  insert into public.mkt_event_errors (source, message, context) values ('social-agent', 'Claude 529: overloaded', jsonb_build_object('mid', 'mid.237b.3'));
  insert into public.mkt_event_errors (source, message, context) values ('meta-leads', 'unrelated', '{}');
  perform pg_temp.as_owner();

  select count(*) into n from public.social_agent_threads where page_id = v_page and agent_id = v_agent;
  if n <> 4 then f := f || format('T2.1 agent_id التلقائي: %s/4', n); end if;
  select count(*) into n from public.ai_activity_log where thread_id = tA and event_type = 'CONVERSATION_STARTED';
  if n <> 1 then f := f || format('T2.2 CONVERSATION_STARTED لـtA: %s (إعادة Meta لا تُكرّر)', n); end if;
  select count(*) into n from public.ai_activity_log
   where message_id = v_msg and event_type = 'MESSAGE_RECEIVED' and actor_kind = 'customer' and (metadata ->> 'chars')::int = 5
     and not (metadata ? 'body');
  if n <> 1 then f := f || 'T2.3 MESSAGE_RECEIVED بلا نصّ الرسالة'::text; end if;
  select count(*) into n from public.ai_activity_log
   where thread_id = tA and event_type = 'RESPONSE_SENT' and metadata -> 'tools' = '["save_lead"]'::jsonb
     and (metadata ->> 'tokens_in')::int = 110;
  if n <> 1 then f := f || 'T2.4 RESPONSE_SENT بالأدوات والرموز'::text; end if;
  select count(*) into n from public.ai_activity_log where thread_id = tA and event_type = 'HUMAN_MESSAGE_SENT';
  if n <> 1 then f := f || 'T2.5 HUMAN_MESSAGE_SENT'::text; end if;
  select count(*) into n from public.ai_activity_log
   where thread_id = tC and event_type = 'HUMAN_HANDOFF' and actor_kind = 'agent' and metadata ->> 'via' = 'agent_runtime';
  if n <> 1 then f := f || 'T2.6 HUMAN_HANDOFF من v5'::text; end if;
  select count(*) into n from public.ai_activity_log
   where thread_id = tB and event_type = 'LEAD_CREATED' and metadata ->> 'lead_intake_id' = v_intake::text;
  if n <> 1 then f := f || 'T2.7 LEAD_CREATED'::text; end if;
  select count(*) into n from public.ai_activity_log
   where thread_id = tB and event_type = 'RESPONSE_FAILED' and status = 'failed' and error like 'Claude 529%';
  if n <> 1 then f := f || 'T2.8 RESPONSE_FAILED مربوط بمحادثته'::text; end if;
  select count(*) into n from public.ai_activity_log where error = 'unrelated';
  if n <> 0 then f := f || 'T2.9 خطأ meta-leads سُجّل خطأً'::text; end if;

  -- ===================================================== T3 المحفّزات لا تُسقط كتابة v5 أبداً
  alter table public.ai_activity_log add constraint ai_tmp_block_237b check (false) not valid;
  begin
    perform pg_temp.as_role('service_role');
    insert into public.social_agent_messages (thread_id, direction, external_mid, body) values (tA, 'in', 'mid.237b.fs', 'تجربة');
    update public.social_agent_threads set last_user_msg_at = now(), status = 'bot' where id = tC;
    insert into public.social_agent_threads (platform, page_id, user_ref) values ('messenger', v_page, 'cust-FS');
    perform pg_temp.as_owner();
  exception when others then
    perform pg_temp.as_owner();
    f := f || ('T3.1 فشل محفّز أسقط كتابة v5: ' || sqlerrm);
  end;
  select count(*) into n from public.social_agent_messages where external_mid = 'mid.237b.fs';
  if n <> 1 then f := f || 'T3.2 رسالة v5 لم تُحفظ والسجلّ معطّل'::text; end if;
  alter table public.ai_activity_log drop constraint ai_tmp_block_237b;

  -- ===================================================== T4 السجلّ للإلحاق فقط
  begin
    update public.ai_activity_log set summary = 'x' where thread_id = tA;
    f := f || 'T4.1 تعديل السجلّ مسموح'::text;
  exception when others then null; end;
  begin
    delete from public.ai_activity_log where thread_id = tA;
    f := f || 'T4.2 حذف من السجلّ مسموح'::text;
  exception when others then null; end;

  -- ===================================================== T5 الرؤية بالنطاق (RLS حقيقية)
  for r in select * from (values
      ('admin', u_admin, 4), ('mkt', u_mkt, 4), ('smgr', u_smgr, 4), ('sup', u_sup, 2),
      ('emp1', u_emp1, 1), ('emp2', u_emp2, 1), ('viewer', u_viewer, 0), ('off', u_off, 0)) x(who, uid, expected)
  loop
    perform pg_temp.as_user(r.uid);
    select count(*) into n from public.social_agent_threads where page_id = v_page and user_ref in ('cust-A','cust-B','cust-C','cust-D');
    perform pg_temp.as_owner();
    if n <> r.expected then f := f || format('T5 %s يرى %s محادثة (المتوقّع %s)', r.who, n, r.expected); end if;
  end loop;
  -- sup: tA (عميل موظف فريقه) + tD (عميل موظف موقوف من فريقه — الرؤية بالفريق لا بحالة الموظف)
  perform pg_temp.as_user(u_emp1);
  select count(*) into n from public.social_agent_messages where thread_id in (tA, tB);
  select count(*) into n2 from public.ai_activity_log where thread_id = tB;
  perform pg_temp.as_owner();
  if n <> (select count(*) from public.social_agent_messages where thread_id = tA) then f := f || format('T5.m emp1 يرى %s رسالة', n); end if;
  if n2 <> 0 then f := f || 'T5.l emp1 يرى نشاط محادثة ليست له'::text; end if;
  perform pg_temp.as_user(u_viewer);
  select count(*) into n from public.ai_agents;
  perform pg_temp.as_owner();
  if n <> 1 then f := f || 'T5.v المُطالِع (تحليلات) لا يرى بطاقة الوكيل'::text; end if;
  perform pg_temp.as_user(u_emp1);
  select count(*) into n from public.ai_activity_log where thread_id is null;
  perform pg_temp.as_owner();
  if n <> 0 then f := f || 'T5.a الموظف يرى أحداث الوكيل العامّة'::text; end if;

  -- ===================================================== T6 الاستلام والإرجاع والإسناد والإغلاق
  -- موظف بصلاحية قراءة فقط
  perform pg_temp.as_user(u_emp1);
  begin perform public.ai_thread_takeover(tA); f := f || 'T6.1 موظف (قراءة) استلم محادثة'::text;
  exception when others then if sqlerrm not like '%لا صلاحية%' then f := f || ('T6.1 ' || sqlerrm); end if; end;
  perform pg_temp.as_owner();
  -- anon لا ينادي أصلاً
  perform pg_temp.as_role('anon');
  begin perform public.ai_thread_takeover(tA); f := f || 'T6.2 anon نادى الاستلام'::text;
  exception when insufficient_privilege then null; when others then f := f || ('T6.2 ' || sqlerrm); end;
  perform pg_temp.as_owner();
  -- المشرف خارج فريقه
  perform pg_temp.as_user(u_sup);
  begin perform public.ai_thread_takeover(tB); f := f || 'T6.3 المشرف استلم خارج فريقه'::text;
  exception when others then if sqlerrm not like '%خارج نطاقك%' then f := f || ('T6.3 ' || sqlerrm); end if; end;
  -- المشرف داخل فريقه
  v := public.ai_thread_takeover(tA, 'متابعة');
  v := public.ai_thread_takeover(tA);                                    -- مكرّر ⇒ بلا أثر
  perform pg_temp.as_owner();
  select count(*) into n from public.social_agent_threads where id = tA and status = 'human' and taken_over_by = u_sup;
  if n <> 1 then f := f || 'T6.4 استلام المشرف'::text; end if;
  select count(*) into n from public.ai_activity_log
   where thread_id = tA and event_type = 'HUMAN_TAKEOVER' and actor_user_id = u_sup and actor_name = 'مشرف 237b';
  if n <> 1 then f := f || format('T6.5 HUMAN_TAKEOVER بالفاعل (مرة واحدة): %s', n); end if;
  select count(*) into n from public.ai_activity_log where thread_id = tA and event_type = 'HUMAN_HANDOFF';
  if n <> 0 then f := f || 'T6.6 محفّز المحادثة كرّر حدث الدالّة'::text; end if;
  -- مدير المبيعات (all) يستلم من المشرف؛ المشرف لا يرجع ما ليس له
  perform pg_temp.as_user(u_smgr);
  v := public.ai_thread_takeover(tA);
  perform pg_temp.as_user(u_sup);
  begin perform public.ai_thread_release(tA); f := f || 'T6.7 المشرف أرجع محادثة مدير'::text;
  exception when others then if sqlerrm not like '%مستلمة من موظف آخر%' then f := f || ('T6.7 ' || sqlerrm); end if; end;
  perform pg_temp.as_user(u_smgr);
  v := public.ai_thread_release(tA);
  perform pg_temp.as_owner();
  select count(*) into n from public.social_agent_threads where id = tA and status = 'bot' and taken_over_by is null;
  if n <> 1 then f := f || 'T6.8 الإرجاع للوكيل'::text; end if;
  -- الإسناد
  perform pg_temp.as_user(u_sup);
  v := public.ai_thread_assign(tA, e1, 'تابعه');
  begin perform public.ai_thread_assign(tA, e2); f := f || 'T6.9 المشرف أسند خارج فريقه'::text;
  exception when others then if sqlerrm not like '%خارج فريقك%' then f := f || ('T6.9 ' || sqlerrm); end if; end;
  begin perform public.ai_thread_assign(tA, e_off); f := f || 'T6.10 إسناد لموظف موقوف'::text;
  exception when others then if sqlerrm not like '%غير فعّال%' then f := f || ('T6.10 ' || sqlerrm); end if; end;
  perform pg_temp.as_owner();
  select count(*) into n from public.notifications where user_id = u_emp1 and entity_id = tA and category = 'social_agent';
  if n <> 1 then f := f || 'T6.11 إشعار الإسناد'::text; end if;
  -- إسناد محادثة بلا عميل يجعلها مرئية للموظف المُسنَد
  perform pg_temp.as_user(u_smgr);
  v := public.ai_thread_assign(tC, e1);
  perform pg_temp.as_user(u_emp1);
  select count(*) into n from public.social_agent_threads where id in (tA, tB, tC, tD);
  perform pg_temp.as_owner();
  if n <> 2 then f := f || format('T6.12 الموظف المُسنَد يرى %s (المتوقّع 2)', n); end if;
  -- الإغلاق وإعادة الفتح
  perform pg_temp.as_user(u_smgr);
  v := public.ai_thread_close(tB, 'انتهى');
  perform pg_temp.as_owner();
  select count(*) into n from public.social_agent_threads where id = tB and status = 'closed' and closed_by = u_smgr;
  if n <> 1 then f := f || 'T6.13 الإغلاق'::text; end if;
  perform pg_temp.as_user(u_smgr);
  v := public.ai_thread_release(tB);
  perform pg_temp.as_owner();
  select count(*) into n from public.social_agent_threads where id = tB and status = 'bot' and closed_at is null;
  if n <> 1 then f := f || 'T6.14 إعادة الفتح'::text; end if;
  select count(*) into n from public.ai_activity_log where thread_id in (tA, tB, tC)
     and event_type in ('HUMAN_TAKEOVER', 'RETURNED_TO_AGENT', 'CONVERSATION_ASSIGNED', 'CONVERSATION_CLOSED') and actor_kind = 'employee';
  if n <> 7 then f := f || format('T6.15 أحداث الدوالّ: %s (المتوقّع 7)', n); end if;

  -- ===================================================== T7 التحكّم بالوكيل ⇒ مفتاح v5 الفعلي
  perform pg_temp.as_user(u_sup);
  begin perform public.ai_agent_set_state(v_agent, 'stopped'); f := f || 'T7.1 المشرف أوقف الوكيل'::text;
  exception when others then if sqlerrm not like '%لا صلاحية%' then f := f || ('T7.1 ' || sqlerrm); end if; end;
  perform pg_temp.as_user(u_smgr);
  begin perform public.ai_agent_set_state(v_agent, 'stopped'); f := f || 'T7.2 مدير المبيعات أوقف الوكيل'::text;
  exception when others then if sqlerrm not like '%لا صلاحية%' then f := f || ('T7.2 ' || sqlerrm); end if; end;
  perform pg_temp.as_owner();
  select count(*) into n2 from public.audit_log where table_name in ('ai_agents', 'social_agent_settings');

  perform pg_temp.as_user(u_mkt);
  v := public.ai_agent_set_state(v_agent, 'running', 'بداية الاختبار');   -- قد يكون مشغّلاً: بلا أثر
  v := public.ai_agent_set_state(v_agent, 'stopped', 'اختبار');
  perform pg_temp.as_owner();
  if (select value from public.social_agent_settings where key = 'enabled') <> 'false'::jsonb
     or (select status from public.ai_agents where id = v_agent) <> 'stopped' then
    f := f || 'T7.3 الإيقاف لم يصل مفتاح v5'::text;
  end if;
  perform pg_temp.as_user(u_mkt);
  v := public.ai_agent_set_state(v_agent, 'paused');
  v := public.ai_agent_set_state(v_agent, 'running');
  perform pg_temp.as_owner();
  if (select value from public.social_agent_settings where key = 'enabled') <> 'true'::jsonb then
    f := f || 'T7.4 الاستئناف لم يُشغّل v5'::text;
  end if;
  select count(*) into n from public.ai_activity_log
   where agent_id = v_agent and thread_id is null and actor_user_id = u_mkt
     and event_type in ('AGENT_STOPPED', 'AGENT_PAUSED', 'AGENT_RESUMED');
  if n <> 3 then f := f || format('T7.5 أحداث الحالة: %s (المتوقّع 3)', n); end if;
  perform pg_temp.as_user(u_mkt);
  begin perform public.ai_agent_set_mode(v_agent, 'supervised'); f := f || 'T7.6 «المراقَب» قُبل على v5'::text;
  exception when feature_not_supported then null; when others then f := f || ('T7.6 ' || sqlerrm); end;
  v := public.ai_agent_set_mode(v_agent, 'manual');
  perform pg_temp.as_owner();
  if (select value from public.social_agent_settings where key = 'enabled') <> 'false'::jsonb
     or (v ->> 'runtime_enabled')::boolean then
    f := f || 'T7.7 الوضع اليدوي لم يوقف ردود v5'::text;
  end if;
  perform pg_temp.as_user(u_mkt);
  v := public.ai_agent_set_mode(v_agent, 'autonomous');
  select count(*) into n from public.ai_activity_log where agent_id = v_agent;   -- كمرجع لما بعد
  v := public.ai_agent_set_state(v_agent, 'running');                            -- بلا أثر
  perform pg_temp.as_owner();
  if (select count(*) from public.ai_activity_log where agent_id = v_agent) <> n then f := f || 'T7.8 النداء المكرّر سجّل حدثاً'::text; end if;
  if (select count(*) from public.audit_log where table_name in ('ai_agents', 'social_agent_settings')) <= n2 then
    f := f || 'T7.9 لا صفوف في audit_log لتغيير الحالة'::text;
  end if;
  select count(*) into n from public.ai_activity_log where event_type = 'CONFIG_UPDATED' and metadata ->> 'key' = 'enabled';
  if n <> 0 then f := f || 'T7.10 الدالّة سجّلت CONFIG_UPDATED مكرّراً'::text; end if;
  perform pg_temp.as_user(u_admin);
  v := public.ai_agent_set_state(v_agent, 'paused');
  perform pg_temp.as_owner();
  if (select status from public.ai_agents where id = v_agent) <> 'paused' then f := f || 'T7.11 مدير النظام'::text; end if;

  -- ===================================================== T10 المفتاح الفعلي وai_agents لا يتعارضان بعد أي نداء
  -- الوكيل يعمل ما لم تكن القيمة false حرفياً (social-agent: settings.enabled === false)
  -- (أ) الحالة الواقعية: شُغّل المفتاح مباشرةً والجدول يقول stopped ⇒ الإيقاف يوقف فعلاً
  update public.ai_agents set status = 'stopped', mode = 'autonomous' where id = v_agent;
  update public.social_agent_settings set value = 'true' where key = 'enabled';
  perform pg_temp.as_user(u_mkt);
  v := public.ai_agent_set_state(v_agent, 'stopped', 'إيقاف بعد تغيير مباشر');
  perform pg_temp.as_owner();
  if (select value from public.social_agent_settings where key = 'enabled') <> 'false'::jsonb then
    f := f || 'T10.1 الإيقاف لم يغيّر enabled والوكيل ما زال يردّ'::text;
  end if;
  if (v ->> 'runtime_enabled')::boolean or v ->> 'status' <> 'stopped' then f := f || 'T10.2 النتيجة الراجعة'::text; end if;
  select count(*) into n from public.ai_activity_log
   where agent_id = v_agent and event_type = 'AGENT_STOPPED' and actor_user_id = u_mkt
     and metadata ->> 'from' = 'running' and metadata ->> 'drift_fixed' = 'true';
  if n <> 1 then f := f || format('T10.3 حدث الإيقاف بعد التعارض: %s', n); end if;

  -- (ب) قيمة ليست منطقية: الوكيل يعدّها تشغيلاً، فالإيقاف يكتب false
  update public.social_agent_settings set value = '"false"' where key = 'enabled';
  perform pg_temp.as_user(u_mkt);
  v := public.ai_agent_set_state(v_agent, 'stopped');
  perform pg_temp.as_owner();
  if (select value from public.social_agent_settings where key = 'enabled') <> 'false'::jsonb then f := f || 'T10.4 قيمة نصّية'::text; end if;

  -- (ج) تشغيل ⇒ إيقاف ⇒ إعادة تشغيل ⇒ إيقاف مؤقّت ⇒ استئناف، مع إيقاف مباشر في الوسط
  foreach v_act in array array['running', 'stopped', 'running', 'DIRECT_OFF', 'running', 'paused', 'running', 'stopped'] loop
    if v_act = 'DIRECT_OFF' then
      update public.social_agent_settings set value = 'false' where key = 'enabled';
      continue;
    end if;
    perform pg_temp.as_user(u_mkt);
    v := public.ai_agent_set_state(v_agent, v_act);
    perform pg_temp.as_owner();
    select a.status, (select s2.value is distinct from 'false'::jsonb from public.social_agent_settings s2 where s2.key = 'enabled')
      into v_st, v_key from public.ai_agents a where a.id = v_agent;
    if v_st <> v_act or v_key <> (v_act = 'running') or (v ->> 'runtime_enabled')::boolean <> v_key then
      f := f || format('T10.5 %s ⇒ status=%s enabled=%s', v_act, v_st, v_key);
    end if;
  end loop;

  -- (د) كل الحالات: 3 حالات × وضعان × مفتاحان × 5 نداءات = 60
  n2 := 0;
  for r in select st, md, k, act
             from unnest(array['running', 'paused', 'stopped']) st, unnest(array['autonomous', 'manual']) md,
                  unnest(array[true, false]) k, unnest(array['running', 'paused', 'stopped', 'autonomous', 'manual']) act loop
    n2 := n2 + 1;
    update public.ai_agents set status = r.st, mode = r.md where id = v_agent;
    update public.social_agent_settings set value = to_jsonb(r.k) where key = 'enabled';
    perform pg_temp.as_user(u_mkt);
    if r.act in ('autonomous', 'manual') then v := public.ai_agent_set_mode(v_agent, r.act);
    else v := public.ai_agent_set_state(v_agent, r.act); end if;
    perform pg_temp.as_owner();
    select a.status, a.mode, (select s2.value is distinct from 'false'::jsonb from public.social_agent_settings s2 where s2.key = 'enabled')
      into v_st, v_md, v_key from public.ai_agents a where a.id = v_agent;
    s := format('%s/%s/enabled=%s + %s ⇒ %s/%s/enabled=%s', r.st, r.md, r.k, r.act, v_st, v_md, v_key);
    if v_key <> (v_st = 'running' and v_md = 'autonomous') then f := f || ('T10.6 تعارض: ' || s); end if;
    if (v ->> 'runtime_enabled')::boolean <> v_key then f := f || ('T10.7 النتيجة الراجعة: ' || s); end if;
    if r.act not in (v_st, v_md) then f := f || ('T10.8 لم يُنفَّذ الطلب: ' || s); end if;
    if r.act in ('paused', 'stopped', 'manual') and v_key then f := f || ('T10.9 ما زال يردّ: ' || s); end if;
    -- تغيير الوضع لا يشغّل وكيلاً متوقّفاً (إلا استئناف running/manual إلى autonomous، وهو المقصود منه)
    v_was := r.k or (r.st = 'running' and r.md = 'manual');
    if r.act = 'autonomous' and v_key and not v_was then f := f || ('T10.10 الوضع شغّل الوكيل: ' || s); end if;
    -- النداء نفسه مرّة ثانية: بلا أثر وبلا حدث
    select count(*) into n from public.ai_activity_log where agent_id = v_agent;
    perform pg_temp.as_user(u_mkt);
    if r.act in ('autonomous', 'manual') then v := public.ai_agent_set_mode(v_agent, r.act);
    else v := public.ai_agent_set_state(v_agent, r.act); end if;
    perform pg_temp.as_owner();
    if (select count(*) from public.ai_activity_log where agent_id = v_agent) <> n then f := f || ('T10.11 التكرار سجّل حدثاً: ' || s); end if;
  end loop;
  if n2 <> 60 then f := f || format('T10.12 عدد الحالات %s', n2); end if;

  -- ===================================================== T8 لا كتابة مباشرة من الواجهة
  perform pg_temp.as_user(u_mkt);
  update public.social_agent_threads set status = 'closed' where id = tA;
  get diagnostics n = row_count;
  begin insert into public.ai_activity_log (event_type, actor_kind) values ('RUNTIME_ERROR', 'system'); f := f || 'T8.2 إدراج مباشر في السجلّ'::text;
  exception when insufficient_privilege then null; end;
  begin update public.ai_agents set status = 'stopped'; f := f || 'T8.3 تعديل مباشر لـai_agents'::text;
  exception when insufficient_privilege then null; end;
  perform pg_temp.as_owner();
  if n <> 0 then f := f || 'T8.1 تعديل مباشر لحالة المحادثة نجح'::text; end if;

  -- ===================================================== T9 المعرفة والإعدادات ⇒ نشاط + تدقيق
  perform pg_temp.as_user(u_mkt);
  insert into public.social_agent_kb (project_id, topic, content) values (p1, 'موضوع 237b', 'محتوى');
  perform pg_temp.as_owner();
  select count(*) into n from public.ai_activity_log
   where event_type = 'KNOWLEDGE_UPDATED' and actor_user_id = u_mkt and metadata ->> 'topic' = 'موضوع 237b';
  if n <> 1 then f := f || 'T9.1 KNOWLEDGE_UPDATED'::text; end if;
  select count(*) into n from public.audit_log where table_name = 'social_agent_kb' and actor = u_mkt and operation = 'INSERT';
  if n <> 1 then f := f || 'T9.2 audit_log للمعرفة'::text; end if;
  update public.social_agent_settings set value = '15' where key = 'max_history';
  select count(*) into n from public.ai_activity_log
   where event_type = 'CONFIG_UPDATED' and metadata ->> 'key' = 'max_history' and actor_kind = 'system';
  if n <> 1 then f := f || 'T9.3 CONFIG_UPDATED للإعدادات'::text; end if;

  -- =====================================================
  if cardinality(f) = 0 then
    raise exception 'ROLLBACK_OK | T1–T10 (structure, v5 write path, fail-safe triggers, append-only, scoped RLS ×8 roles, takeover/release/assign/close, agent control → v5 switch, switch/table drift ×60, no direct writes, knowledge/config audit)';
  else
    raise exception 'FAILED | %', array_to_string(f, ' ; ');
  end if;
end $$;

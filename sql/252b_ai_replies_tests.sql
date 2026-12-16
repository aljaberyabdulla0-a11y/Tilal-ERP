-- ============================================================
-- 252b — اختبارات 252 (المسودّات والموافقة والإرسال ووضع الوكيل)
--
-- للبيئة المعزولة وحدها: npm run test:sql252. لا تُشغَّل على الإنتاج.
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
create or replace function pg_temp.claim(p_user uuid, t uuid, b text, r uuid default null) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as_user(p_user);
  begin v := 'ok ' || public.ai_reply_claim(t, b, r)::text; exception when others then v := sqlstate || ' ' || sqlerrm; end;
  perform pg_temp.as_owner();
  return v;
end $$;
create or replace function pg_temp.reject(p_user uuid, r uuid) returns text language plpgsql as $$
declare v text;
begin
  perform pg_temp.as_user(p_user);
  begin v := 'ok ' || public.ai_draft_reject(r)::text; exception when others then v := sqlstate || ' ' || sqlerrm; end;
  perform pg_temp.as_owner();
  return v;
end $$;
grant execute on function pg_temp.as_user(uuid), pg_temp.as_owner() to public;

do $$
declare
  f text[] := '{}'; n int := 0; r record; got text; d1 uuid; d2 uuid; x public.ai_replies%rowtype; v_agent uuid; v_not int; v_seen int;
  u_admin uuid := gen_random_uuid(); u_fol uuid := gen_random_uuid(); u_mkt uuid := gen_random_uuid(); u_sup uuid := gen_random_uuid(); u_emp uuid := gen_random_uuid(); o_admin uuid := gen_random_uuid();
  e_mkt uuid := gen_random_uuid(); e_sup uuid := gen_random_uuid(); e_emp uuid := gen_random_uuid(); e_out uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid(); p2 uuid := gen_random_uuid(); c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); i1 uuid := gen_random_uuid(); t1 uuid; t2 uuid; t_ig uuid;
begin
  insert into public.projects (id, name, supervisor_id) values (p1, 'مشروع-252-أ', e_sup), (p2, 'مشروع-252-ب', null);
  insert into public.employees (id, user_id, full_name, employee_code, status, project_id) values
    (gen_random_uuid(), u_admin, 'مدير 252b', 'T252-1', 'active', null), (gen_random_uuid(), u_fol, 'متابعة 252b', 'T252-2', 'active', null), (e_mkt, u_mkt, 'تسويق 252b', 'T252-3', 'active', null),
    (e_sup, u_sup, 'مشرف 252b', 'T252-4', 'active', p1), (e_emp, u_emp, 'موظف 252b', 'T252-5', 'active', p1), (e_out, null, 'خارج 252b', 'T252-6', 'active', p2), (gen_random_uuid(), o_admin, 'منتهٍ 252b', 'T252-7', 'inactive', null);
  insert into public.mkt_team (employee_id, mkt_role) values (e_mkt, 'مدير التسويق');
  insert into auth.users (id) select unnest(array[u_admin, u_fol, u_mkt, u_sup, u_emp, o_admin]) on conflict do nothing;
  insert into public.profiles (id, email, role, role_code) values (u_admin, 'a@252b.test', 'admin', 'admin'), (u_fol, 'f@252b.test', 'followup_manager', 'followup_manager'), (u_mkt, 'm@252b.test', 'employee', 'employee'),
    (u_sup, 's@252b.test', 'supervisor', 'supervisor'), (u_emp, 'e@252b.test', 'employee', 'employee'), (o_admin, 'o@252b.test', 'admin', 'admin');
  insert into public.clients (id, name, owner_id) values (c1, 'عميل 252b', e_emp), (c2, 'عميل خارج 252b', e_out);
  insert into public.mkt_integrations (id, provider, name, page_ref, account_ref) values (i1, 'meta', 'ت252', '2520001', 'a252');
  insert into public.mkt_integration_secrets (integration_id, vault_secret_id) values (i1, gen_random_uuid());
  insert into public.social_agent_pages (page_id, brand_name, integration_id, assign_to, is_active) values ('2520001', 'صفحة 252b', i1, e_mkt, true);
  insert into public.social_agent_threads (platform, page_id, user_ref, client_id, last_user_msg_at) values ('messenger', '2520001', 'a', c1, now()) returning id into t1;
  insert into public.social_agent_threads (platform, page_id, user_ref, client_id, last_user_msg_at) values ('messenger', '2520001', 'b', c2, now()) returning id into t2;
  insert into public.social_agent_threads (platform, page_id, user_ref, last_user_msg_at) values ('instagram', '2520001', 'c', now()) returning id into t_ig;

  -- ============================ T1 المسودّة: واحدة معلّقة، الأقدم تُبطَل، وإشعار واحد
  select count(*) into v_not from public.notifications;
  d1 := public.ai_draft_save(t1, ' مسودّة أولى ', 'claude-x', '[{"name":"save_lead"}]', 10, 5);
  d2 := public.ai_draft_save(t1, 'مسودّة ثانية', 'claude-x');
  if (select status from public.ai_replies where id = d1) <> 'superseded' or (select status from public.ai_replies where id = d2) <> 'pending' or (select body from public.ai_replies where id = d1) <> 'مسودّة أولى' then f := f || 'T1.1 الإبطال'::text; end if;
  if (select count(*) from public.notifications) <> v_not + 1 or not exists (select 1 from public.notifications where user_id = u_mkt and entity_id = t1) then f := f || 'T1.2 الإشعار'::text; end if;
  update public.social_agent_threads set status = 'human', taken_over_by = u_fol where id = t1;
  if public.ai_draft_save(t1, 'متأخّرة', 'x') is not null then f := f || 'T1.3 مسودّة بعد الاستلام'::text; end if;
  update public.social_agent_threads set status = 'closed', taken_over_by = null where id = t1;
  if public.ai_draft_save(t1, 'متأخّرة', 'x') is not null then f := f || 'T1.4 مسودّة لمنتهية'::text; end if;
  update public.social_agent_threads set status = 'bot' where id = t1;

  -- ============================ T2 من يوافق: الصلاحية والنطاق
  for r in select * from (values ('المدير', u_admin, 'ok', 'ok'), ('مدير المتابعة', u_fol, 'ok', 'ok'), ('مدير التسويق', u_mkt, 'ok', 'ok'), ('المشرف', u_sup, 'ok', 'خارج نطاقك'),
      ('الموظف', u_emp, 'لا صلاحية ل', 'لا صلاحية ل'), ('مدير معطّل', o_admin, 'الحساب غير فعّال', 'الحساب غير فعّال'), ('بلا جلسة', null::uuid, 'تسجيل الدخول', 'تسجيل الدخول')) q(who, uid, w1, w2) loop
    delete from public.ai_replies;
    d1 := public.ai_draft_save(t1, 'نصّ', 'm'); d2 := public.ai_draft_save(t2, 'نصّ', 'm');
    got := pg_temp.claim(r.uid, t1, 'نصّ', d1);
    if (r.w1 = 'ok' and got <> 'ok ' || d1) or (r.w1 <> 'ok' and got not like '42501 %' || r.w1 || '%') then f := f || format('T2 موافقة %s داخل: %s', r.who, got); end if;
    got := pg_temp.reject(r.uid, d2);
    if (r.w2 = 'ok' and got not like 'ok %') or (r.w2 = 'خارج نطاقك' and got not like '%لم تعد متاحة%') or (r.w2 not in ('ok', 'خارج نطاقك') and got not like '42501 %' || r.w2 || '%') then f := f || format('T2 رفض %s خارج: %s', r.who, got); end if;
    got := pg_temp.claim(r.uid, t2, 'نصّ', null);
    if r.w2 <> 'ok' and got not like '42501 %' || r.w2 || '%' then f := f || format('T2 إرسال %s خارج: %s', r.who, got); end if;
    if r.w1 <> 'ok' and exists (select 1 from public.ai_replies where status <> 'pending') then f := f || format('T2 %s ترك أثراً', r.who); end if;
    n := n + 3;
  end loop;
  -- القراءة بالنطاق نفسه، ولا كتابة مباشرة
  delete from public.ai_replies; d1 := public.ai_draft_save(t1, 'نصّ', 'm'); d2 := public.ai_draft_save(t2, 'نصّ', 'm');
  perform pg_temp.as_user(u_sup); select count(*) into v_seen from public.ai_replies; perform pg_temp.as_owner();
  if v_seen <> 1 then f := f || format('T2 المشرف يقرأ %s', v_seen); end if;
  perform pg_temp.as_user(u_admin);
  begin update public.ai_replies set status = 'sent'; f := f || 'T2 كتابة مباشرة'::text; exception when insufficient_privilege then null; end;
  begin perform public.ai_reply_finish(d1, 'sent', 'm1', null); f := f || 'T2 ختمٌ من مستخدم'::text; exception when insufficient_privilege then null; end;
  begin perform public.ai_draft_save(t1, 'x', 'm'); f := f || 'T2 مسودّة من مستخدم'::text; exception when insufficient_privilege then null; end;
  perform pg_temp.as_owner();

  -- ============================ T3 الإرسال مرّة واحدة: الحجز، ثم الختم، ثم لا شيء بعده
  got := pg_temp.claim(u_admin, t1, E' نصّ معدّل \r\n', d1);
  select * into x from public.ai_replies where id = d1;
  if got <> 'ok ' || d1 or x.status <> 'sending' or x.sent_body <> 'نصّ معدّل' or x.body <> 'نصّ' or x.reviewed_by <> u_admin then f := f || ('T3.1 ' || got); end if;
  if pg_temp.claim(u_fol, t1, 'ثانية', d1) not like '%قيد الإرسال%' then f := f || 'T3.2 حجزان'::text; end if;
  if public.ai_reply_finish(d1, 'sent', 'mid-1', null) <> 'sent' or public.ai_reply_finish(d1, 'sent', 'mid-1', null) <> 'sent' then f := f || 'T3.3 الختم'::text; end if;
  if (select count(*) from public.social_agent_messages where thread_id = t1 and direction = 'out' and body = 'نصّ معدّل' and model = 'm' and external_mid = 'mid-1') <> 1
     or (select last_bot_msg_at is null from public.social_agent_threads where id = t1) or (select message_id is null from public.ai_replies where id = d1) then f := f || 'T3.4 الحفظ في المحادثة'::text; end if;
  if pg_temp.claim(u_admin, t1, 'مرّة أخرى', d1) not like '%لم تعد متاحة%' then f := f || 'T3.5 إعادة إرسال المُرسَل'::text; end if;

  -- ============================ T4 رفض Meta يعيد المسودّة؛ والانقطاع لا يعيدها؛ والحجز العالق لا يحبس
  perform pg_temp.claim(u_admin, t2, 'نصّ', d2);
  got := public.ai_reply_finish(d2, 'refused', null, 'Meta 400');
  if got <> 'pending' or (select error from public.ai_replies where id = d2) <> 'Meta 400' then f := f || 'T4.1'::text; end if;
  perform pg_temp.claim(u_admin, t2, 'نصّ', d2);
  if public.ai_reply_finish(d2, 'unknown', null, 'timeout') <> 'failed' or pg_temp.claim(u_admin, t2, 'نصّ', d2) not like '%لم تعد متاحة%' then f := f || 'T4.2'::text; end if;
  d2 := public.ai_draft_save(t2, 'نصّ', 'm'); perform pg_temp.claim(u_admin, t2, 'نصّ', d2);
  update public.ai_replies set reviewed_at = now() - interval '3 minutes' where id = d2;
  d1 := public.ai_draft_save(t2, 'تالية', 'm');
  got := pg_temp.claim(u_admin, t2, 'تالية', d1);
  if got <> 'ok ' || d1 or (select status from public.ai_replies where id = d2) <> 'failed' then f := f || 'T4.3 الحجز العالق'::text; end if;
  perform public.ai_reply_finish(d1, 'sent', 'mid-2', null);

  -- ============================ T5 ردّ الموظف: محادثة بيده فقط، ويُبطل المسودّة
  d1 := public.ai_draft_save(t1, 'مسودّة', 'm');
  if pg_temp.claim(u_admin, t1, 'ردّي') not like '%استلم المحادثة قبل%' then f := f || 'T5.1 والوكيل فيها'::text; end if;
  update public.social_agent_threads set status = 'human', taken_over_by = u_fol where id = t1;
  if pg_temp.claim(u_sup, t1, 'ردّي') not like '42501 %مستلمة من موظف آخر%' then f := f || 'T5.2 بيد غيره'::text; end if;
  got := pg_temp.claim(u_fol, t1, 'ردّي');
  if got like 'ok %' then perform public.ai_reply_finish(substr(got, 4)::uuid, 'sent', 'mid-3', null); end if;
  if got not like 'ok %' or not exists (select 1 from public.social_agent_messages where external_mid = 'mid-3' and model = 'human' and body = 'ردّي')
     or (select status from public.ai_replies where id = d1) <> 'superseded' then f := f || ('T5.3 ' || got); end if;
  -- صدى Meta سبق الختم: لا تتكرّر الرسالة
  got := pg_temp.claim(u_fol, t1, 'ردّ ثانٍ');
  insert into public.social_agent_messages (thread_id, direction, external_mid, body, model) values (t1, 'out', 'mid-4', 'ردّ ثانٍ', 'human');
  perform public.ai_reply_finish(substr(got, 4)::uuid, 'sent', 'mid-4', null);
  if (select count(*) from public.social_agent_messages where body = 'ردّ ثانٍ') <> 1 or (select message_id is null from public.ai_replies where id = substr(got, 4)::uuid) then f := f || 'T5.4 الصدى'::text; end if;

  -- ============================ T6 الحدود
  if pg_temp.claim(u_fol, t1, ' ') not like '%الردّ فارغ%' then f := f || 'T6.1'::text; end if;
  if pg_temp.claim(u_fol, t1, repeat('ا', 2001)) not like '%أطول من حدّ%' then f := f || 'T6.2'::text; end if;
  update public.social_agent_threads set status = 'human' where id = t_ig;
  if pg_temp.claim(u_fol, t_ig, repeat('ا', 1001)) not like '%أطول من حدّ%' then f := f || 'T6.3'::text; end if;
  update public.social_agent_threads set last_user_msg_at = now() - interval '25 hours' where id = t1;
  if pg_temp.claim(u_fol, t1, 'متأخّر') not like '%انتهت نافذة الردّ%' then f := f || 'T6.4'::text; end if;
  update public.social_agent_threads set last_user_msg_at = now(), status = 'closed' where id = t1;
  if pg_temp.claim(u_fol, t1, 'لمنتهية') not like '%المحادثة مغلقة%' then f := f || 'T6.5'::text; end if;
  delete from public.mkt_integration_secrets where integration_id = i1;
  if pg_temp.claim(u_fol, t_ig, 'بلا رمز') not like '%لا رمز محفوظ%' then f := f || 'T6.6'::text; end if;

  -- ============================ T7 الوضع: الموافقة تُبقي enabled=false دائماً
  select id into v_agent from public.ai_agents where code = 'social-main';
  for r in select * from (values (1, 'mode', 'autonomous', null, null), (2, 'state', 'running', true, false), (3, 'mode', 'supervised', false, true), (4, 'state', 'stopped', false, false),
                                 (5, 'state', 'running', false, true), (6, 'mode', 'autonomous', true, false), (7, 'mode', 'supervised', false, true), (8, 'mode', 'manual', false, false), (9, 'state', 'stopped', false, false), (10, 'mode', 'supervised', false, false), (11, 'mode', 'autonomous', false, false)) q(i, what, v, on_, review) order by i loop
    perform pg_temp.as_user(u_admin);
    if r.what = 'mode' then perform public.ai_agent_set_mode(v_agent, r.v); else perform public.ai_agent_set_state(v_agent, r.v); end if;
    perform pg_temp.as_owner();
    if r.on_ is not null and ((select value from public.social_agent_settings where key = 'enabled') <> to_jsonb(r.on_) or (select value from public.social_agent_settings where key = 'review') <> to_jsonb(r.review)) then
      f := f || format('T7.%s %s=%s: enabled=%s review=%s', r.i, r.what, r.v, (select value from public.social_agent_settings where key = 'enabled'), (select value from public.social_agent_settings where key = 'review'));
    end if;
  end loop;
  perform pg_temp.as_user(u_fol);
  begin perform public.ai_agent_set_mode(v_agent, 'supervised'); f := f || 'T7 مدير المتابعة غيّر الوضع'::text; exception when insufficient_privilege then null; end;
  perform pg_temp.as_owner();

  if cardinality(f) > 0 then raise exception 'FAILED | % | %', cardinality(f), array_to_string(f, E'\n'); end if;
  raise exception 'ROLLBACK_OK | % نداء صلاحية، والإرسال مرّة واحدة، ورفض Meta والانقطاع، وردّ الموظف، والحدود، والوضع', n;
end $$;

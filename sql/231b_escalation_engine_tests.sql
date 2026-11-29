-- ============================================================
-- اختبارات 231 — محرّك التصعيد. كتلة واحدة تنتهي باستثناء ROLLBACK_OK فلا يبقى منها أثر.
-- الزمن محاكى: tilal.esc_now و p_at — لا انتظار ولا اعتماد على الساعة.
-- التركيب: E صاحب المهام · S مشرفه · M مدير القسم D · G المدير العام · X منسّق قسم D2 ·
--          S2 مشرف بديل (س٨) · Y موظف لا علاقة له.
-- ============================================================
do $t$
declare
  E public.employees%rowtype; S public.employees%rowtype; M public.employees%rowtype; G public.employees%rowtype;
  X public.employees%rowtype; S2 public.employees%rowtype; Y public.employees%rowtype;
  v_d uuid; v_d2 uuid; v_d3 uuid;
  T0 constant timestamptz := '2030-01-07 09:00:00+03';   -- الاثنين
  c1 uuid; c3 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid; c8b uuid; c9 uuid; cx2 uuid; cx3 uuid; cx4 uuid; cb uuid;
  v_t6 uuid; v_t7 uuid; v_b uuid; v_client uuid; v_nid uuid;
  v_ids uuid[] := '{}'; v_tmp uuid;
  v_n int; v_m int; v_j jsonb; v_ts timestamptz; v_txt text;
  v_log text := '';
  i int;
begin
  -- ---------- التركيب ----------
  select array_agg(id order by full_name) into v_ids from (
    select em.id, em.full_name from public.employees em join public.profiles pr on pr.id = em.user_id
     where em.status = 'active' and em.end_date is null and pr.role_code not in ('admin', 'followup_manager', 'broker')
     order by em.full_name limit 7) z;
  if coalesce(array_length(v_ids, 1), 0) < 7 then raise exception 'FIX: not enough employees'; end if;
  select * into E  from public.employees where id = v_ids[1];
  select * into S  from public.employees where id = v_ids[2];
  select * into M  from public.employees where id = v_ids[3];
  select * into G  from public.employees where id = v_ids[4];
  select * into X  from public.employees where id = v_ids[5];
  select * into S2 from public.employees where id = v_ids[6];
  select * into Y  from public.employees where id = v_ids[7];

  update public.company_settings set work_start_time = '10:00', work_end_time = '18:00', work_days = '{0,1,2,3,4,6}' where id = 1;
  update public.esc_settings set general_manager_employee_id = G.id, fallback_employee_id = null, digest_threshold = 5,
                                 min_note_chars = 10, legacy_cutoff_at = null, max_cycles_before_bump = 3 where id = 1;
  update public.employees set manager_id = null where id = any (v_ids);
  insert into public.departments (code, name_ar, unit_type, status, manager_id) values ('ZZ-ESC-T1', 'قسم اختبار ١', 'قسم فرعي', 'نشط', M.id) returning id into v_d;
  insert into public.departments (code, name_ar, unit_type, status, manager_id) values ('ZZ-ESC-T2', 'قسم اختبار ٢', 'قسم فرعي', 'نشط', null) returning id into v_d2;
  insert into public.departments (code, name_ar, unit_type, status, manager_id) values ('ZZ-ESC-T3', 'قسم اختبار ٣', 'قسم فرعي', 'نشط', S.id) returning id into v_d3;
  update public.employees set manager_id = S.id, department_id = v_d, project_id = null where id = E.id;
  update public.employees set project_id = null where id in (S2.id, Y.id);
  select * into E from public.employees where id = E.id;

  insert into public.esc_case_types (code, label_ar, module, max_level, notify_due_soon) values ('test.case', 'اختبار', 'test', 3, true);
  insert into public.esc_sla_rules (case_type, stage, hours, business_hours, reminder_hours) values
    ('test.case', -1, 2, false, null), ('test.case', 0, 1, false, null), ('test.case', 1, 2, false, null),
    ('test.case', 2, 2, false, null), ('test.case', 3, 2, false, null);
  insert into public.esc_sla_rules (case_type, department_id, stage, hours, business_hours) values
    ('task.general', v_d, -1, 2, false), ('task.general', v_d, 0, 1, false), ('task.general', v_d, 1, 2, false);
  insert into public.esc_chain_levels (department_id, level, label_ar, resolver, resolver_arg) values
    (v_d2, 1, 'منسّق القسم', 'employee', X.id::text), (v_d2, 2, 'المدير العام', 'general_manager', null);
  perform set_config('request.jwt.claims', '', true);

  -- ---------- T0 ساعات العمل والعطل ----------
  if public.esc_add_hours('2030-01-10 17:00+03', 2, true) <> '2030-01-12 11:00+03'::timestamptz then
    raise exception 'T0 business hours: %', public.esc_add_hours('2030-01-10 17:00+03', 2, true);
  end if;
  insert into public.company_holidays (holiday_date, name_ar) values ('2030-01-12', 'عطلة اختبار');
  if public.esc_add_hours('2030-01-10 17:00+03', 2, true) <> '2030-01-13 11:00+03'::timestamptz
     or public.esc_add_hours('2030-01-10 17:00+03', 2, false) <> '2030-01-10 19:00+03'::timestamptz then
    raise exception 'T0 holiday/calendar';
  end if;
  v_log := v_log || 'T0 ';

  -- ---------- س١ تأخّر الموظف ⇒ إشعاره ثم المشرف وحده ----------
  c1 := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'س١', null, E.id, v_d, 'عادية', null, T0, p_at => T0 - interval '5 hours');
  perform public.esc_advance(c1, T0 - interval '3 hours');
  if (select status from public.esc_cases where id = c1) <> 'pending' or exists (select 1 from public.esc_notices where case_id = c1) then
    raise exception 'S1a pending';
  end if;
  perform public.esc_advance(c1, T0 - interval '1 hour');
  perform public.esc_advance(c1, T0 - interval '1 hour');
  if (select status from public.esc_cases where id = c1) <> 'due_soon'
     or (select count(*) from public.esc_notices where case_id = c1 and kind = 'due_soon' and employee_id = E.id) <> 1 then
    raise exception 'S1b due soon once';
  end if;
  perform public.esc_advance(c1, T0 + interval '10 minutes');
  if (select status from public.esc_cases where id = c1) <> 'overdue'
     or (select count(*) from public.esc_notices where case_id = c1 and kind = 'overdue') <> 1 then
    raise exception 'S1c overdue';
  end if;
  perform public.esc_advance(c1, T0 + interval '30 minutes');
  if exists (select 1 from public.esc_escalations where case_id = c1) then raise exception 'S1d escalated too early'; end if;
  perform public.esc_advance(c1, T0 + interval '61 minutes');
  perform public.esc_advance(c1, T0 + interval '62 minutes');   -- مكرر: لا أثر
  perform public.esc_flush(T0 + interval '62 minutes');
  if (select current_level from public.esc_cases where id = c1) <> 1
     or (select count(*) from public.esc_escalations where case_id = c1) <> 1
     or (select to_employee_id from public.esc_escalations where case_id = c1) <> S.id
     or exists (select 1 from public.esc_notices where case_id = c1 and employee_id in (M.id, G.id))
     or exists (select 1 from public.notifications where entity_id = c1 and user_id in (M.user_id, G.user_id))
     or not exists (select 1 from public.notifications where entity_id = c1 and user_id = S.user_id and kind = 'تصعيد') then
    raise exception 'S1e only supervisor';
  end if;
  v_log := v_log || 'S1 ';

  -- ---------- س٢ المشرف يتصرّف ⇒ يتوقف التصعيد إلى الأعلى ----------
  perform set_config('request.jwt.claims', json_build_object('sub', S.user_id, 'role', 'authenticated')::text, true);
  perform set_config('tilal.esc_now', (T0 + interval '90 minutes')::text, true);
  v_j := public.esc_record_action(c1, 'remind_employee', 'اتصلت بالموظف ونبّهته', null, null, null);
  if not (v_j->>'stopped')::boolean or (v_j->>'until')::timestamptz <> T0 + interval '150 minutes' then
    raise exception 'S2a action %', v_j;
  end if;
  perform set_config('request.jwt.claims', '', true);
  if (select status from public.esc_cases where id = c1) <> 'in_progress'
     or (select outcome from public.esc_escalations where case_id = c1) <> 'acted'
     or not exists (select 1 from public.esc_notices where case_id = c1 and employee_id = E.id and kind = 'owner_ping') then
    raise exception 'S2b stopped/owner pinged';
  end if;
  perform public.esc_advance(c1, T0 + interval '140 minutes');
  perform public.esc_advance(c1, T0 + interval '4 hours');      -- بعد انقضاء مهلة المشرف الأصلية
  if exists (select 1 from public.esc_notices where case_id = c1 and employee_id in (M.id, G.id))
     or (select count(*) from public.esc_escalations where case_id = c1 and cycle = 2 and level = 1 and to_employee_id = S.id) <> 1 then
    raise exception 'S2c restart at supervisor, not manager';
  end if;
  v_log := v_log || 'S2 ';

  -- ---------- س٣ المشرف لا يتصرّف ⇒ مدير القسم وحده (والمشاهدة ليست إجراءً) ----------
  c3 := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'س٣', null, E.id, v_d, 'عادية', null, T0, p_at => T0);
  perform public.esc_advance(c3, T0 + interval '1 minute');
  perform public.esc_advance(c3, T0 + interval '61 minutes');
  perform public.esc_flush(T0 + interval '61 minutes');
  select notification_id into v_nid from public.esc_notices where case_id = c3 and employee_id = S.id and kind = 'escalated';
  update public.notifications set is_read = true where id = v_nid;
  if not exists (select 1 from public.esc_events where case_id = c3 and event = 'viewed')
     or (select read_at from public.esc_notices where notification_id = v_nid) is null then
    raise exception 'S3a viewed not logged';
  end if;
  perform public.esc_advance(c3, T0 + interval '182 minutes');
  if (select current_level from public.esc_cases where id = c3) <> 2
     or (select outcome from public.esc_escalations where case_id = c3 and level = 1) <> 'no_action'
     or (select to_employee_id from public.esc_escalations where case_id = c3 and level = 2) <> M.id
     or exists (select 1 from public.esc_notices where case_id = c3 and employee_id = G.id) then
    raise exception 'S3b manager only';
  end if;
  v_log := v_log || 'S3 ';

  -- ---------- س٤ مدير القسم يتصرّف ⇒ لا وصول للمدير العام ----------
  perform set_config('request.jwt.claims', json_build_object('sub', M.user_id, 'role', 'authenticated')::text, true);
  perform set_config('tilal.esc_now', (T0 + interval '200 minutes')::text, true);
  v_j := public.esc_record_action(c3, 'decision', 'قرار: يُنجزها الموظف قبل الخميس', T0 + interval '2 days', null, null);
  perform set_config('request.jwt.claims', '', true);
  if not (v_j->>'stopped')::boolean or (select status from public.esc_cases where id = c3) <> 'rescheduled'
     or (select current_level from public.esc_cases where id = c3) <> 0 or (select cycle from public.esc_cases where id = c3) <> 2 then
    raise exception 'S4a %', v_j;
  end if;
  perform public.esc_advance(c3, T0 + interval '6 hours');
  perform public.esc_advance(c3, T0 + interval '1 day');
  if exists (select 1 from public.esc_notices where case_id = c3 and employee_id = G.id)
     or (select status from public.esc_cases where id = c3) <> 'rescheduled' then
    raise exception 'S4b GM reached';
  end if;
  v_log := v_log || 'S4 ';

  -- ---------- س٥ لا أحد يتصرّف ⇒ المدير العام، بسجلّ كامل ----------
  c5 := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'س٥', null, E.id, v_d, 'عادية', null, T0, p_at => T0);
  perform public.esc_advance(c5, T0 + interval '1 minute');
  perform public.esc_advance(c5, T0 + interval '61 minutes');
  perform public.esc_advance(c5, T0 + interval '182 minutes');
  perform public.esc_advance(c5, T0 + interval '303 minutes');
  perform public.esc_advance(c5, T0 + interval '424 minutes');   -- بعد مهلة المدير العام: لا مستوى أعلى
  if (select current_level from public.esc_cases where id = c5) <> 3
     or not (select exhausted from public.esc_cases where id = c5)
     or (select string_agg(outcome, ',' order by level) from public.esc_escalations where case_id = c5) <> 'no_action,no_action,open'
     or (select to_employee_id from public.esc_escalations where case_id = c5 and level = 3) <> G.id
     or (select count(*) from public.esc_escalations where case_id = c5) <> 3 then
    raise exception 'S5 GM trail';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', S.user_id, 'role', 'authenticated')::text, true);
  v_j := public.esc_case_detail(c5);
  if jsonb_array_length(v_j->'escalations') <> 3 or (v_j->'my'->>'role') <> 'holder'
     or not exists (select 1 from jsonb_array_elements(v_j->'events') ev where ev->>'event' = 'escalated') then
    raise exception 'S5 detail';
  end if;
  -- المشرف متأخّر عن مستوى الحالة: إجراؤه يُسجَّل ولا يوقف تصعيدها
  perform set_config('tilal.esc_now', (T0 + interval '430 minutes')::text, true);
  v_j := public.esc_record_action(c5, 'contact_logged', 'تواصلت متأخراً مع الموظف', null, null, null);
  if (v_j->>'stopped')::boolean or (select outcome from public.esc_escalations where case_id = c5 and level = 3) <> 'open' then
    raise exception 'S5 late action stopped it';
  end if;
  perform set_config('request.jwt.claims', '', true);
  v_log := v_log || 'S5 ';

  -- ---------- س٦ إنجاز المهمة قبل التصعيد ⇒ يتوقف كل شيء ----------
  insert into public.tasks (title, assigned_to, status, priority, due_date, due_time, department_id, created_by)
  values ('مهمة س٦', E.user_id, 'جديدة', 'متوسطة', '2030-01-07', '12:00', v_d, G.user_id) returning id into v_t6;
  perform public.esc_sync_tasks(T0);
  select id into c6 from public.esc_cases where source_id = v_t6 and resolved_at is null;
  if c6 is null or (select due_at from public.esc_cases where id = c6) <> T0 + interval '3 hours'
     or (select department_id from public.esc_cases where id = c6) <> v_d then
    raise exception 'S6a task case';
  end if;
  perform public.esc_advance(c6, T0 + interval '190 minutes');
  update public.tasks set status = 'منجزة', completed_at = now() where id = v_t6;
  perform public.esc_sync_tasks(T0 + interval '200 minutes');
  perform public.esc_advance(c6, T0 + interval '8 hours');
  if (select status from public.esc_cases where id = c6) <> 'completed'
     or exists (select 1 from public.esc_escalations where case_id = c6)
     or exists (select 1 from public.esc_notices where case_id = c6 and employee_id <> E.id) then
    raise exception 'S6b completion';
  end if;
  perform public.esc_sync_tasks(T0 + interval '9 hours');
  if (select count(*) from public.esc_cases where source_id = v_t6) <> 1 then raise exception 'S6c reopened'; end if;
  v_log := v_log || 'S6 ';

  -- ---------- س٧ تعديل الموعد ⇒ إعادة احتساب بلا تكرار ----------
  insert into public.tasks (title, assigned_to, status, priority, due_date, due_time, department_id, created_by)
  values ('مهمة س٧', E.user_id, 'جديدة', 'متوسطة', '2030-01-07', '12:00', v_d, G.user_id) returning id into v_t7;
  perform public.esc_sync_tasks(T0);
  select id into c7 from public.esc_cases where source_id = v_t7;
  perform public.esc_advance(c7, T0 + interval '190 minutes');
  update public.tasks set due_date = '2030-01-09' where id = v_t7;
  perform public.esc_sync_tasks(T0 + interval '200 minutes');
  perform public.esc_advance(c7, T0 + interval '245 minutes');
  if (select count(*) from public.esc_cases where source_id = v_t7) <> 1
     or (select status from public.esc_cases where id = c7) <> 'rescheduled'
     or (select due_at from public.esc_cases where id = c7) <> '2030-01-09 12:00+03'::timestamptz
     or exists (select 1 from public.esc_escalations where case_id = c7) then
    raise exception 'S7a reschedule';
  end if;
  update public.tasks set due_date = '2030-01-07', due_time = '08:00' where id = v_t7;
  perform public.esc_sync_tasks(T0 + interval '210 minutes');
  perform public.esc_advance(c7, T0 + interval '211 minutes');
  perform public.esc_advance(c7, T0 + interval '272 minutes');
  if (select count(*) from public.esc_escalations where case_id = c7) <> 1 then raise exception 'S7b escalate'; end if;
  update public.tasks set due_date = '2030-01-10' where id = v_t7;
  perform public.esc_sync_tasks(T0 + interval '280 minutes');
  perform public.esc_advance(c7, T0 + interval '281 minutes');
  perform public.esc_sync_tasks(T0 + interval '282 minutes');
  if (select count(*) from public.esc_escalations where case_id = c7) <> 1
     or (select count(*) from public.esc_cases where source_id = v_t7) <> 1
     or (select status from public.esc_cases where id = c7) <> 'escalated'
     or not exists (select 1 from public.esc_events where case_id = c7 and event = 'source_due_changed') then
    raise exception 'S7c due change after escalation';
  end if;
  v_log := v_log || 'S7 ';

  -- ---------- س٨ نقل الموظف ⇒ التاريخ محفوظ والتسلسل الجديد للاحق ----------
  c8 := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'س٨', null, E.id, v_d, 'عادية', null, T0, p_at => T0);
  perform public.esc_advance(c8, T0 + interval '1 minute');
  perform public.esc_advance(c8, T0 + interval '61 minutes');
  v_txt := S.full_name;
  update public.employees set manager_id = S2.id where id = E.id;
  c8b := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'س٨ب', null, E.id, v_d, 'عادية', null, T0, p_at => T0);
  perform public.esc_advance(c8b, T0 + interval '1 minute');
  perform public.esc_advance(c8b, T0 + interval '61 minutes');
  if (select to_name from public.esc_escalations where case_id = c8 and level = 1) <> v_txt
     or (select to_employee_id from public.esc_escalations where case_id = c8b and level = 1) <> S2.id then
    raise exception 'S8 transfer';
  end if;
  update public.employees set manager_id = S.id where id = E.id;
  v_log := v_log || 'S8 ';

  -- ---------- س٩ قسم آخر ⇒ تسلسله هو ----------
  c9 := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'س٩', null, E.id, v_d2, 'عادية', null, T0, p_at => T0);
  perform public.esc_advance(c9, T0 + interval '1 minute');
  perform public.esc_advance(c9, T0 + interval '61 minutes');
  perform public.esc_advance(c9, T0 + interval '182 minutes');
  if (select to_employee_id from public.esc_escalations where case_id = c9 and level = 1) <> X.id
     or (select to_employee_id from public.esc_escalations where case_id = c9 and level = 2) <> G.id
     or exists (select 1 from public.esc_escalations where case_id = c9 and to_employee_id in (S.id, M.id)) then
    raise exception 'S9 department chain';
  end if;
  v_log := v_log || 'S9 ';

  -- ---------- X2 الشخص نفسه في مستويين ⇒ يُتخطّى المكرّر ----------
  cx2 := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'X2', null, E.id, v_d3, 'عادية', null, T0, p_at => T0);
  perform public.esc_advance(cx2, T0 + interval '1 minute');
  perform public.esc_advance(cx2, T0 + interval '61 minutes');
  perform public.esc_advance(cx2, T0 + interval '182 minutes');
  if (select to_employee_id from public.esc_escalations where case_id = cx2 and level = 1) <> S.id
     or (select to_employee_id from public.esc_escalations where case_id = cx2 and level = 3) <> G.id
     or exists (select 1 from public.esc_escalations where case_id = cx2 and level = 2)
     or not exists (select 1 from public.esc_events where case_id = cx2 and event = 'chain_skip' and detail->>'reason' = 'same_person') then
    raise exception 'X2 same person';
  end if;
  v_log := v_log || 'X2 ';

  -- ---------- X3 بلا مشرف مباشر ⇒ مدير القسم مباشرة ----------
  cx3 := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'X3', null, S2.id, v_d, 'عادية', null, T0, p_at => T0);
  perform public.esc_advance(cx3, T0 + interval '1 minute');
  perform public.esc_advance(cx3, T0 + interval '61 minutes');
  if (select min(level) from public.esc_escalations where case_id = cx3) <> 2
     or (select to_employee_id from public.esc_escalations where case_id = cx3) <> M.id then
    raise exception 'X3 no supervisor';
  end if;
  v_log := v_log || 'X3 ';

  -- ---------- X4 إجراء صاحب المهمة لا يوقف التصعيد، وإجراء المسؤولين محظور عليه ----------
  cx4 := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'X4', null, E.id, v_d, 'عادية', null, T0, p_at => T0);
  perform public.esc_advance(cx4, T0 + interval '1 minute');
  perform set_config('request.jwt.claims', json_build_object('sub', E.user_id, 'role', 'authenticated')::text, true);
  perform set_config('tilal.esc_now', (T0 + interval '20 minutes')::text, true);
  v_j := public.esc_record_action(cx4, 'owner_delay_reason', 'العميل لم يردّ على الاتصالات', null, 'client_unreachable', null);
  begin
    perform public.esc_record_action(cx4, 'decision', 'أقرّر إيقاف التصعيد', null, null, null);
    raise exception 'X4 owner used manager action';
  exception when others then if sqlerrm like 'X4%' then raise; end if;
  end;
  begin
    perform public.esc_record_action(cx4, 'progress_update', 'قصير', null, null, null);
    raise exception 'X4 short note accepted';
  exception when others then if sqlerrm like 'X4%' then raise; end if;
  end;
  perform set_config('request.jwt.claims', '', true);
  perform public.esc_advance(cx4, T0 + interval '61 minutes');
  if (v_j->>'stopped')::boolean or (select current_level from public.esc_cases where id = cx4) <> 1
     or (select delay_reason from public.esc_cases where id = cx4) <> 'client_unreachable' then
    raise exception 'X4 owner stopped escalation';
  end if;
  v_log := v_log || 'X4 ';

  -- ---------- X5 الرؤية (RLS) والصلاحية ----------
  perform set_config('request.jwt.claims', json_build_object('sub', Y.user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into v_n from public.esc_cases where id in (c1, c3, c5);
  select count(*) into v_m from public.esc_events where case_id = c1;
  reset role;
  if v_n <> 0 or v_m <> 0 then raise exception 'X5 stranger sees % cases', v_n; end if;
  begin
    perform public.esc_record_action(c1, 'decision', 'محاولة من خارج الخط', null, null, null);
    raise exception 'X5 stranger acted';
  exception when others then if sqlerrm like 'X5%' then raise; end if;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', S.user_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into v_n from public.esc_cases where id in (c1, c3, c5, c9);
  select count(*) into v_m from public.esc_escalations where case_id = c1;
  reset role;
  -- c9 في قسم آخر لكن صاحبها E يتبع S في خط الإدارة ⇒ يراها؛ والغريب Y لا يرى شيئاً (أعلاه)
  if v_n <> 4 or v_m < 1 then raise exception 'X5 supervisor sees % (want 4: his line)', v_n; end if;
  v_log := v_log || 'X5 ';

  -- ---------- X6 السجلّ غير قابل للتعديل ----------
  begin
    update public.esc_events set event = 'x' where case_id = c1;
    raise exception 'X6 events mutable';
  exception when others then if sqlerrm like 'X6%' then raise; end if;
  end;
  begin
    delete from public.esc_actions where case_id = c1;
    raise exception 'X6 actions deletable';
  exception when others then if sqlerrm like 'X6%' then raise; end if;
  end;
  v_log := v_log || 'X6 ';

  -- ---------- X7 الكثرة ⇒ إشعار ملخّص واحد ----------
  perform public.esc_flush(T0 + interval '2 hours');
  v_ids := '{}';
  for i in 1 .. 6 loop
    v_tmp := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'X7-' || i, null, E.id, v_d, 'عادية', null, T0 + interval '1 day', p_at => T0);
    v_ids := array_append(v_ids, v_tmp);
  end loop;
  foreach v_tmp in array v_ids loop perform public.esc_advance(v_tmp, T0 + interval '1 day 1 minute'); end loop;
  foreach v_tmp in array v_ids loop perform public.esc_advance(v_tmp, T0 + interval '1 day 61 minutes'); end loop;
  v_ts := clock_timestamp();
  perform public.esc_flush(T0 + interval '1 day 61 minutes');
  if (select count(distinct notification_id) from public.esc_notices where case_id = any (v_ids) and employee_id = S.id) <> 1
     or not (select bool_and(digest) from public.esc_notices where case_id = any (v_ids) and employee_id = S.id)
     or (select count(*) from public.notifications where user_id = S.user_id and entity_type = 'esc_digest' and created_at >= now()) < 1 then
    raise exception 'X7 digest';
  end if;
  v_log := v_log || 'X7 ';

  -- ---------- X8 خروق CRM: التوجيه عبر المحرّك + مرآة 075 + الإغلاق ----------
  select id into v_client from public.clients limit 1;
  insert into public.crm_sla_breaches (rule_code, entity_type, entity_id, client_id, owner_id, owner_name, severity, due_at, detected_at)
  values ('followup_overdue', 'client', gen_random_uuid(), v_client, E.id, E.full_name, 'عالية', T0 - interval '1 hour', T0)
  returning id into v_b;
  perform public.esc_sync_crm(T0);
  select id into cb from public.esc_cases where source_id = v_b and resolved_at is null;
  if cb is null or (select case_type from public.esc_cases where id = cb) <> 'crm.followup_overdue'
     or (select department_id from public.esc_cases where id = cb) <> v_d then
    raise exception 'X8a crm case';
  end if;
  perform public.esc_advance(cb, T0 + interval '1 minute');
  -- مهلة الموظف ساعتا عمل: الاثنين 09:00 قبل الدوام ⇒ 10:00 + ساعتان = 12:00
  if (select stage_deadline_at from public.esc_cases where id = cb) <> T0 + interval '3 hours' then
    raise exception 'X8b business deadline %', (select stage_deadline_at from public.esc_cases where id = cb);
  end if;
  perform public.esc_advance(cb, T0 + interval '181 minutes');
  if not exists (select 1 from public.crm_escalations where breach_id = v_b and level = 2 and to_user_id = S.user_id)
     or (select escalation_level from public.crm_sla_breaches where id = v_b) <> 2 then
    raise exception 'X8c crm mirror';
  end if;
  update public.crm_sla_breaches set resolved_at = now(), resolution = 'تواصل' where id = v_b;
  perform public.esc_sync_crm(T0 + interval '190 minutes');
  if (select status from public.esc_cases where id = cb) <> 'completed'
     or (select outcome from public.esc_escalations where case_id = cb) <> 'resolved' then
    raise exception 'X8d crm close';
  end if;
  v_log := v_log || 'X8 ';

  -- ---------- X9 الإرث لا يُصعَّد ----------
  v_tmp := public.esc_upsert_case('test.case', 'test', gen_random_uuid(), 'X9', null, E.id, v_d, 'عادية', null, T0, p_is_legacy => true, p_at => T0);
  perform public.esc_advance(v_tmp, T0 + interval '10 hours');
  if exists (select 1 from public.esc_escalations where case_id = v_tmp) or exists (select 1 from public.esc_notices where case_id = v_tmp) then
    raise exception 'X9 legacy escalated';
  end if;
  v_log := v_log || 'X9 ';

  -- ---------- X10 لوحة المشرف ----------
  perform set_config('request.jwt.claims', json_build_object('sub', S.user_id, 'role', 'authenticated')::text, true);
  perform set_config('tilal.esc_now', (T0 + interval '1 day 70 minutes')::text, true);
  v_j := public.esc_board();
  if jsonb_array_length(v_j->'inbox') < 6 or (v_j->'me'->>'is_admin')::boolean then
    raise exception 'X10 board inbox %', jsonb_array_length(v_j->'inbox');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', M.user_id, 'role', 'authenticated')::text, true);
  v_j := public.esc_board();
  if not exists (select 1 from jsonb_array_elements(v_j->'no_action') z where (z->>'employee_id')::uuid = S.id) then
    raise exception 'X10 manager sees supervisor no-action';
  end if;
  perform set_config('request.jwt.claims', '', true);
  v_log := v_log || 'X10 ';

  raise exception 'ROLLBACK_OK | %', v_log;
end $t$;

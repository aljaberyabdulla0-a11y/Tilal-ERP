-- ============================================================
-- 249 — دوالّ المحادثات الأربع ترفض الحساب غير الفعّال (مطبّقة على Production بتاريخ 2026-12-16)
--
-- الثغرة: ai_conv_can('update') تمرّ من can_manage_lead_intake()، وهذه لا تفحص حالة الموظف. فمن أُنهيت
-- خدمته وهو مدير أو مدير متابعة يبقى قادراً على استلام المحادثات وإرجاعها وإسنادها وإغلاقها حتى تنتهي جلسته.
--
-- التغيير: سطر فحص واحد في أول كل دالّة، بعد تسجيل الدخول وقبل الصلاحية. بقيّة كل دالّة نسخة 237 حرفاً:
-- الصلاحيات والنطاق والأقفال والسجلّ كما هي. من لا صفّ له في employees فعّالٌ، كما في بقيّة النظام.
--
-- لا تمسّ: ai_agent_set_state (تفحص الحساب أصلاً من has_permission)، ولا can_manage_lead_intake ولا ai_conv_can
-- (تستعملهما سياسات وشاشات أخرى)، ولا جداول ولا سياسات ولا بيانات.
--
-- التطبيق: الصق الملفّ كاملاً في SQL Editor؛ فيه معاملته. إعادة تطبيقه آمنة.
-- ⚠️ إعادة تطبيق 237 تُلغي هذا الإصلاح: طبّق 249 بعدها.
-- الاختبارات: npm run test:sql249   التراجع: sql/249r_ai_thread_active_account_rollback.sql
-- الخطة: docs/AI_249_ACTIVE_ACCOUNT.md
-- ============================================================
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

-- ------------------------------------------------------------ 0) فحص مسبق
-- الموجود الآن يجب أن يكون نسخة 237 أو 249 حرفاً (CRLF لا يُحسب فرقاً)؛ أي نسخة أخرى ⇒ توقّف بلا أثر.
do $$
declare r record; v_md5 text;
begin
  if to_regprocedure('public.my_account_active()') is null then raise exception '249: my_account_active() مفقودة'; end if;
  for r in select * from (values
    ('public.ai_thread_takeover(uuid,text)', '1f4b6292c2c64f815df17aabd746838c', '4b9b6b7f33e2f6120bcc836d5e8a8e4a'),
    ('public.ai_thread_release(uuid,text)', 'e9ea88ca3448ea5b44f5c8a4d9085f80', '81db25cb0b4884d52c89327715d9506d'),
    ('public.ai_thread_assign(uuid,uuid,text)', '6ee3fcfa1984c845a40cd273e9f05bec', '5c7a894b1471019286ec90ef2131f6d4'),
    ('public.ai_thread_close(uuid,text)', 'dbc4929cae6952bd1c31b6238fb72294', '88ea67478eacc7f1dddf44ed000ad91d')
  ) x(sig, v237, v249) loop
    if to_regprocedure(r.sig) is null then raise exception '249: % مفقودة — 237 غير مطبّقة', r.sig; end if;
    select md5(replace(p.prosrc, chr(13), '')) into v_md5 from pg_proc p where p.oid = to_regprocedure(r.sig);
    if v_md5 not in (r.v237, r.v249) then
      raise exception '249: % ليست نسخة 237 ولا 249 (%) — راجعها قبل التطبيق', r.sig, v_md5;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------ 1) الدوالّ الأربع
-- create or replace يُبقي المالك والصلاحيات الممنوحة.

create or replace function public.ai_thread_takeover(p_thread uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.social_agent_threads%rowtype; v_from text;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not coalesce(public.my_account_active(), false) then
    raise exception 'لا صلاحية: الحساب غير فعّال.' using errcode = '42501';
  end if;
  if not public.ai_conv_can('update') then raise exception 'لا صلاحية لاستلام المحادثات.' using errcode = '42501'; end if;
  if p_thread is null or p_thread not in (select public.ai_visible_thread_ids()) then
    raise exception 'المحادثة غير موجودة أو خارج نطاقك.' using errcode = '42501';
  end if;
  select * into t from public.social_agent_threads where id = p_thread for update;
  if t.status = 'closed' then raise exception 'المحادثة مغلقة — أعِد فتحها أولاً.'; end if;
  if t.status = 'human' and t.taken_over_by = auth.uid() then return to_jsonb(t); end if;
  if t.status = 'human' and t.taken_over_by is not null and not public.ai_conv_sees_all() then
    raise exception 'المحادثة مستلمة من موظف آخر.' using errcode = '42501';
  end if;
  v_from := t.status;
  perform set_config('tilal.ai_rpc', 'on', true);
  update public.social_agent_threads
     set status = 'human', taken_over_by = auth.uid(), taken_over_at = now()
   where id = p_thread
   returning * into t;
  perform set_config('tilal.ai_rpc', '', true);
  perform public.ai_log('HUMAN_TAKEOVER', t.agent_id, t.id, null, 'employee', p_note,
                        jsonb_build_object('from', v_from));
  return to_jsonb(t);
end $$;

create or replace function public.ai_thread_release(p_thread uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.social_agent_threads%rowtype; v_from text;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not coalesce(public.my_account_active(), false) then
    raise exception 'لا صلاحية: الحساب غير فعّال.' using errcode = '42501';
  end if;
  if not public.ai_conv_can('update') then raise exception 'لا صلاحية لإرجاع المحادثات.' using errcode = '42501'; end if;
  if p_thread is null or p_thread not in (select public.ai_visible_thread_ids()) then
    raise exception 'المحادثة غير موجودة أو خارج نطاقك.' using errcode = '42501';
  end if;
  select * into t from public.social_agent_threads where id = p_thread for update;
  if t.status = 'bot' then return to_jsonb(t); end if;
  if t.status = 'human' and t.taken_over_by is not null and t.taken_over_by <> auth.uid()
     and not public.ai_conv_sees_all() then
    raise exception 'المحادثة مستلمة من موظف آخر — يرجعها هو أو مدير.' using errcode = '42501';
  end if;
  v_from := t.status;
  perform set_config('tilal.ai_rpc', 'on', true);
  update public.social_agent_threads
     set status = 'bot', taken_over_by = null, taken_over_at = null, closed_at = null, closed_by = null
   where id = p_thread
   returning * into t;
  perform set_config('tilal.ai_rpc', '', true);
  perform public.ai_log('RETURNED_TO_AGENT', t.agent_id, t.id, null, 'employee', p_note,
                        jsonb_build_object('from', v_from));
  return to_jsonb(t);
end $$;

create or replace function public.ai_thread_assign(p_thread uuid, p_employee uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.social_agent_threads%rowtype; v_prev uuid; v_user uuid; v_name text;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not coalesce(public.my_account_active(), false) then
    raise exception 'لا صلاحية: الحساب غير فعّال.' using errcode = '42501';
  end if;
  if not public.ai_conv_can('update') then raise exception 'لا صلاحية لإسناد المحادثات.' using errcode = '42501'; end if;
  if p_thread is null or p_thread not in (select public.ai_visible_thread_ids()) then
    raise exception 'المحادثة غير موجودة أو خارج نطاقك.' using errcode = '42501';
  end if;
  if p_employee is not null then
    select e.user_id, e.full_name into v_user, v_name
      from public.employees e where e.id = p_employee and e.status = 'active';
    if v_name is null then raise exception 'الموظف غير موجود أو غير فعّال.'; end if;
    if not public.ai_conv_sees_all() and p_employee not in (select s.id from public.my_scope_employees() s) then
      raise exception 'لا يمكنك الإسناد لموظف خارج فريقك.' using errcode = '42501';
    end if;
  end if;
  select * into t from public.social_agent_threads where id = p_thread for update;
  v_prev := t.assigned_employee_id;
  if v_prev is not distinct from p_employee then return to_jsonb(t); end if;
  perform set_config('tilal.ai_rpc', 'on', true);
  update public.social_agent_threads
     set assigned_employee_id = p_employee, assigned_at = now(), assigned_by = auth.uid()
   where id = p_thread
   returning * into t;
  perform set_config('tilal.ai_rpc', '', true);
  perform public.ai_log('CONVERSATION_ASSIGNED', t.agent_id, t.id, null, 'employee', p_note,
                        jsonb_build_object('employee_id', p_employee, 'previous_employee_id', v_prev));
  if v_user is not null and v_user is distinct from auth.uid() then
    insert into public.notifications (user_id, title, body, kind, priority, category, entity_type, entity_id)
    values (v_user, 'محادثة أُسندت إليك',
            left(coalesce(t.user_name, 'زبون') || ' على ' ||
                 case t.platform when 'instagram' then 'إنستغرام' else 'ماسنجر' end ||
                 coalesce(' — ' || p_note, ''), 500),
            'عام', 'عالية', 'social_agent', 'social_agent_thread', t.id);
  end if;
  return to_jsonb(t);
end $$;

create or replace function public.ai_thread_close(p_thread uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.social_agent_threads%rowtype; v_from text;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not coalesce(public.my_account_active(), false) then
    raise exception 'لا صلاحية: الحساب غير فعّال.' using errcode = '42501';
  end if;
  if not public.ai_conv_can('update') then raise exception 'لا صلاحية لإغلاق المحادثات.' using errcode = '42501'; end if;
  if p_thread is null or p_thread not in (select public.ai_visible_thread_ids()) then
    raise exception 'المحادثة غير موجودة أو خارج نطاقك.' using errcode = '42501';
  end if;
  select * into t from public.social_agent_threads where id = p_thread for update;
  if t.status = 'closed' then return to_jsonb(t); end if;
  if t.status = 'human' and t.taken_over_by is not null and t.taken_over_by <> auth.uid()
     and not public.ai_conv_sees_all() then
    raise exception 'المحادثة مستلمة من موظف آخر.' using errcode = '42501';
  end if;
  v_from := t.status;
  perform set_config('tilal.ai_rpc', 'on', true);
  update public.social_agent_threads
     set status = 'closed', closed_at = now(), closed_by = auth.uid()
   where id = p_thread
   returning * into t;
  perform set_config('tilal.ai_rpc', '', true);
  perform public.ai_log('CONVERSATION_CLOSED', t.agent_id, t.id, null, 'employee', p_note,
                        jsonb_build_object('from', v_from));
  return to_jsonb(t);
end $$;

commit;

-- النتيجة: صفّ واحد، وكل الأعمدة true
select count(*) filter (where md5(replace(p.prosrc, chr(13), '')) = x.want) = 4 as "الدوالّ الأربع = 249",
       bool_and(p.prosecdef and p.proconfig = array['search_path=public']
                and has_function_privilege('authenticated', p.oid, 'execute')
                and not has_function_privilege('anon', p.oid, 'execute')) as "الصلاحيات كما كانت",
       (select value = 'false'::jsonb from public.social_agent_settings where key = 'enabled') as "الوكيل متوقّف"
  from (values
    ('public.ai_thread_takeover(uuid,text)', '4b9b6b7f33e2f6120bcc836d5e8a8e4a'),
    ('public.ai_thread_release(uuid,text)', '81db25cb0b4884d52c89327715d9506d'),
    ('public.ai_thread_assign(uuid,uuid,text)', '5c7a894b1471019286ec90ef2131f6d4'),
    ('public.ai_thread_close(uuid,text)', '88ea67478eacc7f1dddf44ed000ad91d')
  ) x(sig, want)
  join pg_proc p on p.oid = to_regprocedure(x.sig);

-- ============================================================
-- 252r — التراجع عن 252: لا موافقة ولا إرسال من مركز الذكاء
--
-- ⚠️ يحذف جدول ai_replies بما فيه من مسودّات وسجلّ من وافق. ما أُرسل فعلاً يبقى في المحادثات.
-- وكيلٌ في وضع الموافقة يعود «تلقائياً» لكنه **يتوقّف**: لا يبدأ الإرسال بلا موافقة من تلقاء نفسه.
-- الصق الملفّ كاملاً في SQL Editor؛ إعادة تطبيقه آمنة.
-- ============================================================
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';
do $$
declare r record; v_md5 text;
begin
  for r in select * from (values
    ('public.ai_apply_runtime(uuid)', 'd972748b69570e66855add3ca5a91b58', '78d417f9b4124091f7ccdbea8dae770f'),
    ('public.ai_agent_set_mode(uuid,text,text)', '6968024e256d443d2e028b7862cd2a61', '80b56692937ff89f553b203308201d82')
  ) x(sig, v237, v252) loop
    if to_regprocedure(r.sig) is null then raise exception '252r: % مفقودة — طبّق 237 أولاً', r.sig; end if;
    select md5(replace(p.prosrc, chr(13), '')) into v_md5 from pg_proc p where p.oid = to_regprocedure(r.sig);
    if v_md5 not in (r.v237, r.v252) then
      raise exception '252r: % ليست نسخة 237 ولا 252 (%) — راجعها قبل التطبيق', r.sig, v_md5;
    end if;
  end loop;
end $$;

create or replace function public.ai_apply_runtime(p_agent uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare a public.ai_agents%rowtype; v_on boolean;
begin
  select * into a from public.ai_agents where id = p_agent;
  if a.id is null then raise exception 'الوكيل غير موجود.'; end if;
  v_on := a.status = 'running' and a.mode = 'autonomous';
  if a.runtime = 'social-agent-v5' then
    if not exists (select 1 from public.social_agent_settings where key = 'enabled') then
      raise exception 'social_agent_settings.enabled مفقود — لا يمكن تطبيق الحالة على v5.';
    end if;
    -- يُكتب فقط إن تغيّر: لا صفوف تدقيق فارغة
    update public.social_agent_settings set value = to_jsonb(v_on), updated_at = now()
     where key = 'enabled' and value is distinct from to_jsonb(v_on);
  end if;
  return v_on;
end $$;

create or replace function public.ai_agent_set_mode(p_agent uuid, p_mode text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.ai_agents%rowtype; v_from text; v_on boolean; v_key boolean; v_drift boolean := false; v_status text;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not public.has_permission('ai_agents', 'manage') then
    raise exception 'لا صلاحية لتغيير وضع الوكيل.' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('autonomous', 'supervised', 'manual') then
    raise exception 'وضع غير معروف: %', p_mode;
  end if;
  select * into a from public.ai_agents where id = p_agent for update;
  if a.id is null then raise exception 'الوكيل غير موجود.'; end if;
  -- لا مفاتيح شكلية: v5 لا ينفّذ «المراقَب» (لا مسودّات ولا موافقة) — يُرفض صراحةً حتى يتوفّر تشغيلٌ يدعمه
  if a.runtime = 'social-agent-v5' and p_mode = 'supervised' then
    raise exception 'الوضع المُراقَب غير مدعوم في social-agent v5.' using errcode = '0A000';
  end if;
  v_status := a.status;
  -- كما في ai_agent_set_state: المفتاح الفعلي أولاً. من أُوقف مباشرةً يُسجَّل «stopped» هنا،
  -- فلا يعيد تغييرُ الوضع تشغيلَه. الوضع يشغّل فقط وكيلاً running كان «يدوياً».
  if a.runtime = 'social-agent-v5' then
    select s.value is distinct from 'false'::jsonb into v_key
      from public.social_agent_settings s where s.key = 'enabled' for update;
    v_key := coalesce(v_key, true);
    v_drift := v_key is distinct from (a.status = 'running' and a.mode = 'autonomous');
    v_status := case when v_drift and v_key then 'running' when v_drift then 'stopped' else a.status end;
  end if;
  if a.mode = p_mode and not v_drift then
    return to_jsonb(a) || jsonb_build_object('runtime_enabled', a.status = 'running' and a.mode = 'autonomous');
  end if;
  v_from := a.mode;
  perform set_config('tilal.ai_rpc', 'on', true);
  update public.ai_agents
     set mode = p_mode, status = v_status, state_reason = p_reason, state_changed_at = now(),
         state_changed_by = auth.uid(), updated_at = now()
   where id = p_agent
   returning * into a;
  v_on := public.ai_apply_runtime(a.id);
  perform set_config('tilal.ai_rpc', '', true);
  perform public.ai_log(case when v_from = p_mode then 'CONFIG_UPDATED' else 'MODE_CHANGED' end, a.id, null, null, 'employee', p_reason,
                        jsonb_build_object('from', v_from, 'to', p_mode, 'runtime', a.runtime, 'runtime_enabled', v_on)
                        || case when v_drift then jsonb_build_object('drift_fixed', true) else '{}'::jsonb end);
  return to_jsonb(a) || jsonb_build_object('runtime_enabled', v_on);
end $$;

comment on function public.ai_agent_set_mode(uuid, text, text)  is 'autonomous/manual (supervised مرفوض في v5) — ai_agents:manage.';
update public.ai_agents set mode = 'autonomous', status = 'stopped', state_reason = 'تراجع 252', state_changed_at = now(), updated_at = now() where mode = 'supervised';
delete from public.social_agent_settings where key = 'review';
drop trigger if exists ai_supersede_draft on public.social_agent_messages;
drop function if exists public.ai_trg_supersede_draft();
drop function if exists public.ai_draft_save(uuid, text, text, jsonb, int, int);
drop function if exists public.ai_reply_claim(uuid, text, uuid);
drop function if exists public.ai_reply_finish(uuid, text, text, text);
drop function if exists public.ai_draft_reject(uuid);
drop table if exists public.ai_replies;
commit;
select to_regclass('public.ai_replies') is null as "حُذف الجدول", not exists (select 1 from public.ai_agents where mode = 'supervised') as "لا وكيل بموافقة";

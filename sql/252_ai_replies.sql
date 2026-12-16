-- ============================================================
-- 252 — الردّ بموافقة موظف، وإرسال ردّ من مركز الذكاء (غير مطبّقة)
--
-- ١) ai_replies: كل ردٍّ مرّ بيد موظف. مسودّة كتبها الوكيل (draft) أو ردٌّ كتبه الموظف (staff).
--    الحالة: pending ← sending ← sent، أو rejected / superseded / failed.
-- ٢) وضع «بموافقة موظف» (ai_agents.mode = supervised) صار مسموحاً. مفتاحه social_agent_settings.review.
--    وenabled يبقى false فيه عمداً: نسخة وكيلٍ لا تعرف review تسكت، ولا ترسل بلا موافقة.
-- ٣) الإرسال من دالّة الحافة social-agent-reply وحدها، على ثلاث خطوات:
--      ai_reply_claim  بجلسة الموظف: الصلاحية والنطاق ونافذة ٢٤ ساعة، وتُحجز الرسالة (sending)
--      Meta
--      ai_reply_finish بمفتاح الخدمة: sent ⇒ تُحفظ في المحادثة. رفضٌ صريح ⇒ تعود المسودّة.
--                      انقطاع ⇒ failed: لا يُعرف أوصلت، فلا تُعاد تلقائياً.
--    رسالةٌ واحدة فقط قيد الإرسال لكل محادثة (فهرس فريد): نقرتان أو موظفان لا يرسلان مرّتين.
-- ٤) أي رسالة صادرة في المحادثة تُبطل مسودّتها المعلّقة.
--
-- الترتيب: انشر social-agent وsocial-agent-reply أولاً، ثم هذا الملفّ، ثم الواجهة. عكسه آمن (سكوت لا إرسال).
-- التطبيق: الصق الملفّ كاملاً في SQL Editor؛ فيه معاملته. إعادة تطبيقه آمنة.
-- ⚠️ إعادة تطبيق 237 تُلغي (٢): طبّق 249 و252 بعدها. وقبل 237r نفّذ 252r.
-- الاختبارات: npm run test:sql252   التراجع: sql/252r_ai_replies_rollback.sql   الخطة: docs/AI_250_252_CONTROLS.md
-- ============================================================
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

-- ------------------------------------------------------------ 0) فحص مسبق
do $$
declare r record; v_md5 text;
begin
  for r in select * from (values
    ('public.ai_apply_runtime(uuid)', 'd972748b69570e66855add3ca5a91b58', '78d417f9b4124091f7ccdbea8dae770f'),
    ('public.ai_agent_set_mode(uuid,text,text)', '6968024e256d443d2e028b7862cd2a61', '80b56692937ff89f553b203308201d82')
  ) x(sig, v237, v252) loop
    if to_regprocedure(r.sig) is null then raise exception '252: % مفقودة — طبّق 237 أولاً', r.sig; end if;
    select md5(replace(p.prosrc, chr(13), '')) into v_md5 from pg_proc p where p.oid = to_regprocedure(r.sig);
    if v_md5 not in (r.v237, r.v252) then
      raise exception '252: % ليست نسخة 237 ولا 252 (%) — راجعها قبل التطبيق', r.sig, v_md5;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------ 1) الجدول
create table if not exists public.ai_replies (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references public.social_agent_threads(id) on delete cascade,
  kind        text not null check (kind in ('draft', 'staff')),
  status      text not null check (status in ('pending', 'sending', 'sent', 'rejected', 'superseded', 'failed')),
  body        text not null check (btrim(body) <> ''),
  sent_body   text,
  model       text,
  tool_calls  jsonb,
  tokens_in   integer,
  tokens_out  integer,
  error       text,
  message_id  uuid references public.social_agent_messages(id) on delete set null,
  created_at  timestamptz not null default now(),
  reviewed_by uuid references public.profiles(id) on delete set null,
  reviewed_at timestamptz
);
comment on table public.ai_replies is
  'ردود مرّت بيد موظف (252): draft = كتبها الوكيل وتنتظر الموافقة، staff = كتبها الموظف. body نصّ الوكيل الأصلي وsent_body ما أُرسل فعلاً.';
create unique index if not exists ai_replies_one_pending on public.ai_replies (thread_id) where status = 'pending';
create unique index if not exists ai_replies_one_sending on public.ai_replies (thread_id) where status = 'sending';
create index if not exists ai_replies_thread_idx on public.ai_replies (thread_id, created_at desc);

alter table public.ai_replies enable row level security;
drop policy if exists "p252 ai replies read" on public.ai_replies;
create policy "p252 ai replies read" on public.ai_replies for select to authenticated
  using (thread_id in (select public.ai_visible_thread_ids()));
revoke all on public.ai_replies from anon, authenticated;
grant select on public.ai_replies to authenticated;
grant all on public.ai_replies to service_role;

-- ------------------------------------------------------------ 2) أي صادرٍ يُبطل المسودّة المعلّقة
create or replace function public.ai_trg_supersede_draft()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.ai_replies set status = 'superseded' where thread_id = new.thread_id and status = 'pending';
  return null;
exception when others then
  raise warning 'ai_trg_supersede_draft: %', sqlerrm;   -- حفظ الرسالة أهمّ
  return null;
end $$;
drop trigger if exists ai_supersede_draft on public.social_agent_messages;
create trigger ai_supersede_draft after insert on public.social_agent_messages
  for each row when (new.direction = 'out') execute function public.ai_trg_supersede_draft();

-- ------------------------------------------------------------ 3) الوكيل يحفظ مسودّة (مفتاح الخدمة)
create or replace function public.ai_draft_save(
  p_thread uuid, p_body text, p_model text, p_tools jsonb default null, p_tokens_in int default null, p_tokens_out int default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare t public.social_agent_threads%rowtype; v_id uuid; v_had boolean; v_user uuid; v_brand text;
begin
  select * into t from public.social_agent_threads where id = p_thread for update;
  -- استلمها موظف أو أُنهيت أثناء كتابة المسودّة: لا مسودّة
  if t.id is null or t.status = 'closed' or t.taken_over_by is not null then return null; end if;
  update public.ai_replies set status = 'superseded' where thread_id = p_thread and status = 'pending';
  v_had := found;
  insert into public.ai_replies (thread_id, kind, status, body, model, tool_calls, tokens_in, tokens_out)
  values (p_thread, 'draft', 'pending', btrim(p_body), p_model, p_tools, p_tokens_in, p_tokens_out)
  returning id into v_id;
  -- إشعار واحد ما دامت في المحادثة مسودّة معلّقة، لا مع كل رسالة
  if not v_had then
    select e.user_id, p.brand_name into v_user, v_brand
      from public.social_agent_pages p
      left join public.employees e on e.status = 'active' and e.id = coalesce(t.assigned_employee_id, p.assign_to,
             (select nullif(s.value #>> '{}', '')::uuid from public.social_agent_settings s where s.key = 'handoff_employee_id'))
     where p.page_id = t.page_id;
    if v_user is not null then
      insert into public.notifications (user_id, title, body, kind, priority, category, entity_type, entity_id)
      values (v_user, 'ردّ ينتظر موافقتك — ' || v_brand, coalesce(t.user_name, 'زبون') || ': كتب الوكيل مسودّة ردّ في مركز الذكاء ← المحادثات.',
              'عام', 'عالية', 'social_agent', 'social_agent_thread', t.id);
    end if;
  end if;
  return v_id;
end $$;

-- ------------------------------------------------------------ 4) الموظف يحجز الإرسال (جلسته)
-- p_reply: مسودّة بعينها. null: ردٌّ كتبه الموظف في محادثة بيده.
create or replace function public.ai_reply_claim(p_thread uuid, p_text text, p_reply uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare t public.social_agent_threads%rowtype; d public.ai_replies%rowtype; v_text text; v_id uuid;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not coalesce(public.my_account_active(), false) then
    raise exception 'لا صلاحية: الحساب غير فعّال.' using errcode = '42501';
  end if;
  if not public.ai_conv_can('update') then raise exception 'لا صلاحية لإرسال الردود.' using errcode = '42501'; end if;
  if p_thread is null or p_thread not in (select public.ai_visible_thread_ids()) then
    raise exception 'المحادثة غير موجودة أو خارج نطاقك.' using errcode = '42501';
  end if;
  v_text := btrim(replace(coalesce(p_text, ''), chr(13), ''), E' \t\n');
  if v_text = '' then raise exception 'الردّ فارغ.'; end if;

  select * into t from public.social_agent_threads where id = p_thread for update;
  if length(v_text) > (case t.platform when 'instagram' then 1000 else 2000 end) then raise exception 'الردّ أطول من حدّ القناة.'; end if;
  if t.status = 'closed' then raise exception 'المحادثة مغلقة — أعِد فتحها أولاً.'; end if;
  if t.status = 'human' and t.taken_over_by is not null and t.taken_over_by <> auth.uid() and not public.ai_conv_sees_all() then
    raise exception 'المحادثة مستلمة من موظف آخر.' using errcode = '42501';
  end if;
  -- سياسة Meta: الردّ الحرّ خلال ٢٤ ساعة من آخر رسالة للزبون
  if t.last_user_msg_at is null or t.last_user_msg_at < now() - interval '24 hours' then
    raise exception 'انتهت نافذة الردّ: مضت 24 ساعة على آخر رسالة من الزبون.';
  end if;
  if not exists (select 1 from public.social_agent_pages p join public.mkt_integration_secrets s on s.integration_id = p.integration_id
                  where p.page_id = t.page_id) then
    raise exception 'لا رمز محفوظ لهذه الصفحة.';
  end if;
  -- حجزٌ قديم لم يُختم (انقطعت الدالّة): لا يُعرف أوصل. لا يحبس المحادثة.
  update public.ai_replies set status = 'failed', error = 'انقطع الإرسال ولا يُعرف إن وصلت الرسالة.'
   where thread_id = p_thread and status = 'sending' and reviewed_at < now() - interval '2 minutes';
  if exists (select 1 from public.ai_replies where thread_id = p_thread and status = 'sending') then
    raise exception 'ردٌّ آخر قيد الإرسال في هذه المحادثة.';
  end if;

  if p_reply is not null then
    select * into d from public.ai_replies where id = p_reply and thread_id = p_thread and kind = 'draft' for update;
    if d.id is null or d.status <> 'pending' then raise exception 'المسودّة لم تعد متاحة.'; end if;
    update public.ai_replies set status = 'sending', sent_body = v_text, error = null, reviewed_by = auth.uid(), reviewed_at = now()
     where id = d.id returning id into v_id;
  else
    if t.status <> 'human' then raise exception 'استلم المحادثة قبل أن تكتب فيها.'; end if;
    insert into public.ai_replies (thread_id, kind, status, body, sent_body, reviewed_by, reviewed_at)
    values (p_thread, 'staff', 'sending', v_text, v_text, auth.uid(), now()) returning id into v_id;
  end if;
  return v_id;
end $$;

-- ------------------------------------------------------------ 5) ختم الإرسال (مفتاح الخدمة)
create or replace function public.ai_reply_finish(p_reply uuid, p_state text, p_mid text default null, p_error text default null)
returns text language plpgsql security definer set search_path = public as $$
declare r public.ai_replies%rowtype; v_msg uuid; v_status text;
begin
  if p_state is null or p_state not in ('sent', 'refused', 'unknown') then raise exception 'حالة إرسال غير معروفة: %', p_state; end if;
  select * into r from public.ai_replies where id = p_reply for update;
  if r.id is null or r.status not in ('sending', 'failed') then return r.status; end if;   -- خُتمت من قبل
  if p_state = 'sent' then
    insert into public.social_agent_messages (thread_id, direction, external_mid, body, model, tool_calls, tokens_in, tokens_out)
    values (r.thread_id, 'out', p_mid, r.sent_body, case r.kind when 'draft' then r.model else 'human' end, r.tool_calls, r.tokens_in, r.tokens_out)
    on conflict (external_mid) do nothing returning id into v_msg;
    if v_msg is null then select id into v_msg from public.social_agent_messages where external_mid = p_mid; end if;   -- سبقها صدى Meta
    if r.kind = 'draft' then update public.social_agent_threads set last_bot_msg_at = now() where id = r.thread_id; end if;
    v_status := 'sent';
  elsif p_state = 'refused' and r.kind = 'draft'
        and not exists (select 1 from public.ai_replies where thread_id = r.thread_id and status = 'pending') then
    v_status := 'pending';   -- لم تصل قطعاً: تعود للمراجعة بسببها
  else
    v_status := 'failed';
  end if;
  update public.ai_replies set status = v_status, message_id = v_msg, error = case when p_state = 'sent' then null else left(p_error, 500) end
   where id = p_reply;
  return v_status;
end $$;

-- ------------------------------------------------------------ 6) رفض مسودّة (جلسة الموظف)
create or replace function public.ai_draft_reject(p_reply uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.ai_replies%rowtype;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not coalesce(public.my_account_active(), false) then
    raise exception 'لا صلاحية: الحساب غير فعّال.' using errcode = '42501';
  end if;
  if not public.ai_conv_can('update') then raise exception 'لا صلاحية لمراجعة الردود.' using errcode = '42501'; end if;
  select * into d from public.ai_replies
   where id = p_reply and kind = 'draft' and thread_id in (select public.ai_visible_thread_ids()) for update;
  if d.id is null or d.status not in ('pending', 'rejected') then raise exception 'المسودّة لم تعد متاحة.'; end if;
  if d.status = 'pending' then
    update public.ai_replies set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now() where id = d.id;
  end if;
  return jsonb_build_object('id', d.id, 'status', 'rejected');
end $$;

-- ------------------------------------------------------------ 7) وضع الموافقة: نسختا 237 بتعديلهما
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
    -- 252: review = يعدّ مسودّات ولا يرسل. enabled يبقى false معه: نسخة وكيلٍ لا تعرف review تسكت ولا ترسل.
    insert into public.social_agent_settings (key, value) values ('review', to_jsonb(a.status = 'running' and a.mode = 'supervised'))
    on conflict (key) do update set value = excluded.value, updated_at = now()
     where social_agent_settings.value is distinct from excluded.value;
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

comment on function public.ai_agent_set_mode(uuid, text, text) is 'autonomous/supervised/manual — ai_agents:manage. supervised = مسودّات بموافقة موظف (252).';
insert into public.social_agent_settings (key, value) values ('review', 'false'::jsonb) on conflict (key) do nothing;

-- ------------------------------------------------------------ 8) الصلاحيات
revoke all on function public.ai_trg_supersede_draft()                               from public, anon, authenticated;
revoke all on function public.ai_draft_save(uuid, text, text, jsonb, int, int)       from public, anon, authenticated;
revoke all on function public.ai_reply_finish(uuid, text, text, text)                from public, anon, authenticated;
revoke all on function public.ai_reply_claim(uuid, text, uuid)                       from public, anon;
revoke all on function public.ai_draft_reject(uuid)                                  from public, anon;
grant execute on function public.ai_draft_save(uuid, text, text, jsonb, int, int)    to service_role;
grant execute on function public.ai_reply_finish(uuid, text, text, text)             to service_role;
grant execute on function public.ai_reply_claim(uuid, text, uuid)                    to authenticated;
grant execute on function public.ai_draft_reject(uuid)                               to authenticated;

commit;

-- النتيجة: صفّ واحد، وكل الأعمدة true (الأخير ما دام الوكيل موقوفاً)
select (select count(*) = 5 and bool_and(p.prosecdef and p.proconfig = array['search_path=public'] and not has_function_privilege('anon', p.oid, 'execute')) from pg_proc p
         where p.pronamespace = 'public'::regnamespace and p.proname in ('ai_trg_supersede_draft', 'ai_draft_save', 'ai_reply_claim', 'ai_reply_finish', 'ai_draft_reject')) as "الدوالّ الخمس موجودة ومحميّة",
       not has_function_privilege('authenticated', 'public.ai_reply_finish(uuid,text,text,text)', 'execute')
         and not has_function_privilege('authenticated', 'public.ai_draft_save(uuid,text,text,jsonb,int,int)', 'execute')
         and not has_table_privilege('authenticated', 'public.ai_replies', 'insert, update, delete') as "لا كتابة مباشرة لمستخدم",
       (select relrowsecurity from pg_class where oid = 'public.ai_replies'::regclass) as "RLS مفعّلة",
       (select count(*) = 2 from public.social_agent_settings where key in ('enabled', 'review') and value = 'false'::jsonb) as "الوكيل متوقّف";

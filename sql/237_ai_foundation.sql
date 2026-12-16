-- ============================================================
-- 237 — أساس «مركز إدارة الذكاء الاصطناعي» داخل تلال ERP
--
-- إضافات فقط: لا حذف ولا إعادة تسمية لأي جدول أو عمود قائم، ولا تعديل لأي دالّة قائمة.
-- لا يغيّر سلوك social-agent v5: كل ما يُركَّب على جداوله محفّزات «لا تفشل أبداً»
-- (أي خطأ فيها يصير warning ولا يُسقط كتابة الـAgent).
--
-- ما تضيفه:
--   ١) وحدات صلاحيات جديدة في النظام القائم (app_modules + role_permissions) — لا RBAC مستقل.
--   ٢) ai_agents: سجلّ الوكلاء وحالتهم ووضعهم. صفّ أوّل «social-main» من الإعدادات الحالية.
--      مفتاح التشغيل الفعلي لـv5 يبقى social_agent_settings.enabled؛ دوالّ التحكّم تكتبه — فالإيقاف حقيقي.
--   ٣) أعمدة على social_agent_threads (الإسناد، الاستلام، الإغلاق، الوكيل) و social_agent_pages (الوكيل).
--   ٤) ai_activity_log: سجلّ تشغيل للإلحاق فقط — كل رسالة واردة/صادرة، الاستلام، الإسناد، الليد،
--      حالة الوكيل، الإعدادات، المعرفة، أخطاء التشغيل. لا نصّ رسائل فيه ولا تفكير نموذج.
--   ٥) audit_row() القائم على ai_agents و social_agent_settings/pages/kb.
--   ٦) رؤية المحادثات بالنطاق: has_permission('ai_conversations', …) + my_visible_client_ids()
--      (الموظف: عملاؤه، المشرف: فريقه، النطاق all: الكل) — مجموعةً مرةً للاستعلام (نمط 211).
--   ٧) دوالّ RPC بأقلّ صلاحية: الاستلام/الإرجاع/الإسناد/الإغلاق، حالة الوكيل ووضعه.
--      EXECUTE لـauthenticated صراحةً (الافتراضي في public: postgres و service_role فقط — F1).
--   ٨) Realtime: الجداول تُضاف لمنشور supabase_realtime القائم (يحترم RLS).
--
-- ما لا تفعله: لا تمسّ الوحدات والأسعار وخطط الدفع (239)، ولا التدريب (240–242)، ولا Meta، ولا تُنشئ ليدات.
--
-- التطبيق: معاملة واحدة. إعادة التطبيق آمنة (if not exists / on conflict / create or replace).
-- الاختبارات: sql/237b_ai_foundation_tests.sql   التراجع: sql/237r_ai_foundation_rollback.sql
-- البيئة المعزولة: npm run test:sql237  (PGlite بنسخة بنية من الإنتاج — sql/isolated/)
-- ============================================================

-- ------------------------------------------------------------ 0) فحص مسبق
do $$
declare missing text[] := '{}'; r text;
begin
  foreach r in array array['social_agent_threads','social_agent_messages','social_agent_pages','social_agent_kb',
                           'social_agent_settings','app_modules','role_permissions','roles','profiles','employees',
                           'clients','audit_log','notifications','mkt_event_errors'] loop
    if to_regclass('public.' || r) is null then missing := missing || r; end if;
  end loop;
  foreach r in array array['has_permission(text,text)','can_manage_lead_intake()','my_visible_client_ids()',
                           'my_scope_employees()','my_account_active()','is_admin()','audit_row()'] loop
    if to_regprocedure('public.' || r) is null then missing := missing || r; end if;
  end loop;
  if not exists (select 1 from public.social_agent_settings where key = 'enabled') then
    missing := missing || 'social_agent_settings.enabled'::text;
  end if;
  if cardinality(missing) > 0 then
    raise exception '237: متطلّبات مفقودة: %', array_to_string(missing, ', ');
  end if;
end $$;

-- ------------------------------------------------------------ 1) وحدات الصلاحيات (النظام القائم)
insert into public.app_modules (code, name_ar, area, enforced, sort_order, note) values
  ('ai_agents',        'وكلاء الذكاء الاصطناعي', 'الذكاء الاصطناعي', true,  70, '237: قراءة الوكلاء (read)، تشغيلهم وإيقافهم (update)، أوضاعهم (manage)'),
  ('ai_conversations', 'محادثات الوكلاء',        'الذكاء الاصطناعي', true,  71, '237: قراءة (read)، استلام/إرجاع/إسناد/إغلاق (update). النطاق من my_visible_client_ids'),
  ('ai_training',      'تدريب الوكلاء',          'الذكاء الاصطناعي', false, 72, 'محجوزة — تُطبَّق في هجرات المعرفة والتعليمات'),
  ('ai_analytics',     'تحليلات الوكلاء',        'الذكاء الاصطناعي', false, 73, 'محجوزة — تُطبَّق في هجرة التحليلات')
on conflict (code) do nothing;

-- مصفوفة D4 (قرار المالك ٢٠٢٦-١٢-٠٦). on conflict do nothing: لا يطمس تعديلاً يدوياً لاحقاً.
-- admin يمرّ أصلاً من is_admin() داخل has_permission؛ صفوفه هنا لعرض المصفوفة في شاشة الأدوار.
insert into public.role_permissions (role_code, module, actions, scope) values
  ('admin',             'ai_agents',        '{read,update,manage}',                       'all'),
  ('admin',             'ai_conversations', '{read,update}',                              'all'),
  ('admin',             'ai_training',      '{create,read,update,approve,manage}',        'all'),
  ('admin',             'ai_analytics',     '{read,export}',                              'all'),
  ('general_manager',   'ai_agents',        '{read,update,manage}',                       'all'),
  ('general_manager',   'ai_conversations', '{read,update}',                              'all'),
  ('general_manager',   'ai_training',      '{create,read,update,approve,manage}',        'all'),
  ('general_manager',   'ai_analytics',     '{read,export}',                              'all'),
  ('marketing_manager', 'ai_agents',        '{read,update,manage}',                       'all'),
  ('marketing_manager', 'ai_conversations', '{read,update}',                              'all'),
  ('marketing_manager', 'ai_training',      '{create,read,update,approve,manage}',        'all'),
  ('marketing_manager', 'ai_analytics',     '{read,export}',                              'all'),
  ('sales_manager',     'ai_agents',        '{read}',                                     'all'),
  ('sales_manager',     'ai_conversations', '{read,update}',                              'all'),
  ('sales_manager',     'ai_analytics',     '{read,export}',                              'all'),
  ('supervisor',        'ai_conversations', '{read,update}',                              'team'),
  ('sales_employee',    'ai_conversations', '{read}',                                     'own'),
  ('employee',          'ai_conversations', '{read}',                                     'own'),
  ('viewer',            'ai_analytics',     '{read}',                                     'all')
on conflict (role_code, module) do nothing;

-- ------------------------------------------------------------ 2) الوكلاء
create table if not exists public.ai_agents (
  id               uuid primary key default gen_random_uuid(),
  code             text not null unique check (code ~ '^[a-z][a-z0-9-]{1,40}$'),
  name             text not null check (btrim(name) <> ''),
  description      text,
  agent_type       text not null default 'social_messaging' check (agent_type in ('social_messaging')),
  runtime          text not null check (runtime in ('social-agent-v5')),
  status           text not null default 'stopped' check (status in ('running', 'paused', 'stopped')),
  mode             text not null default 'autonomous' check (mode in ('autonomous', 'supervised', 'manual')),
  state_reason     text,
  state_changed_at timestamptz not null default now(),
  state_changed_by uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  created_by       uuid default auth.uid(),
  updated_at       timestamptz not null default now()
);
comment on table public.ai_agents is
  'وكلاء الذكاء الاصطناعي (237). runtime = الكود الذي ينفّذه. لـsocial-agent-v5 مفتاح واحد عامّ هو social_agent_settings.enabled = (status=running و mode=autonomous) — تكتبه ai_agent_set_state/ai_agent_set_mode. paused وstopped في v5 أثرهما واحد: لا ردود، والاستقبال والحفظ مستمرّان.';
-- v5 له مفتاح عامّ واحد: لا يُسمح بوكيلين على هذا التشغيل
create unique index if not exists ai_agents_one_v5 on public.ai_agents (runtime) where runtime = 'social-agent-v5';

insert into public.ai_agents (code, name, description, runtime, status, mode, state_reason)
select 'social-main', 'وكيل صفحات التواصل',
       'يردّ على ماسنجر وإنستغرام لصفحات social_agent_pages (دالّة الحافة social-agent v5).',
       'social-agent-v5',
       case when (select s.value from public.social_agent_settings s where s.key = 'enabled') = 'true'::jsonb
            then 'running' else 'stopped' end,
       'autonomous',
       'أُنشئ من social_agent_settings عند تطبيق 237'
 where not exists (select 1 from public.ai_agents where code = 'social-main');

-- ------------------------------------------------------------ 3) أعمدة على الجداول القائمة (nullable — بلا إعادة كتابة)
alter table public.social_agent_pages
  add column if not exists agent_id uuid references public.ai_agents(id);
comment on column public.social_agent_pages.agent_id is 'الوكيل الذي يخدم الصفحة (237).';

alter table public.social_agent_threads
  add column if not exists agent_id             uuid references public.ai_agents(id),
  add column if not exists assigned_employee_id uuid references public.employees(id) on delete set null,
  add column if not exists assigned_at          timestamptz,
  add column if not exists assigned_by          uuid references public.profiles(id) on delete set null,
  add column if not exists taken_over_by        uuid references public.profiles(id) on delete set null,
  add column if not exists taken_over_at        timestamptz,
  add column if not exists closed_at            timestamptz,
  add column if not exists closed_by            uuid references public.profiles(id) on delete set null;
comment on column public.social_agent_threads.agent_id             is 'الوكيل (237) — يُملأ تلقائياً من الصفحة عند الإنشاء.';
comment on column public.social_agent_threads.assigned_employee_id is 'الموظف المسؤول عن متابعة المحادثة (237، ai_thread_assign).';
comment on column public.social_agent_threads.taken_over_by        is 'الحساب (profiles) الذي استلم المحادثة يدوياً (237، ai_thread_takeover). يُفرَّغ عند الإرجاع للوكيل.';
comment on column public.social_agent_threads.closed_by            is 'من أغلق المحادثة (237). المغلقة لا يردّ عليها v5 حتى تُعاد بـai_thread_release.';

create index if not exists social_agent_threads_client_idx   on public.social_agent_threads (client_id)            where client_id is not null;
create index if not exists social_agent_threads_assigned_idx on public.social_agent_threads (assigned_employee_id) where assigned_employee_id is not null;
create index if not exists social_agent_threads_taken_idx    on public.social_agent_threads (taken_over_by)        where taken_over_by is not null;
create index if not exists social_agent_threads_agent_idx    on public.social_agent_threads (agent_id, status);

update public.social_agent_pages p
   set agent_id = a.id
  from public.ai_agents a
 where a.code = 'social-main' and p.agent_id is null;

update public.social_agent_threads t
   set agent_id = p.agent_id
  from public.social_agent_pages p
 where p.page_id = t.page_id and t.agent_id is null and p.agent_id is not null;

-- ------------------------------------------------------------ 4) سجلّ النشاط (إلحاق فقط)
-- بلا مفاتيح أجنبية عمداً: السجلّ يبقى ولو حُذفت محادثة أو رسالة، ولا يحتاج تحديثاً أبداً.
create table if not exists public.ai_activity_log (
  id            bigint generated by default as identity primary key,
  at            timestamptz not null default now(),
  agent_id      uuid,
  thread_id     uuid,
  message_id    uuid,
  event_type    text not null check (event_type in (
                  'CONVERSATION_STARTED', 'MESSAGE_RECEIVED', 'RESPONSE_SENT', 'RESPONSE_FAILED', 'HUMAN_MESSAGE_SENT',
                  'HUMAN_TAKEOVER', 'HUMAN_HANDOFF', 'RETURNED_TO_AGENT', 'CONVERSATION_ASSIGNED', 'CONVERSATION_CLOSED',
                  'LEAD_CREATED', 'LEAD_LINKED', 'LEAD_QUALIFIED', 'LEAD_ASSIGNED',
                  'AGENT_STARTED', 'AGENT_STOPPED', 'AGENT_PAUSED', 'AGENT_RESUMED', 'MODE_CHANGED',
                  'CONFIG_UPDATED', 'KNOWLEDGE_UPDATED', 'KNOWLEDGE_PUBLISHED',
                  'MESSAGE_ANALYZED', 'INTENT_CLASSIFIED', 'PROJECT_IDENTIFIED', 'KNOWLEDGE_RETRIEVED', 'RESPONSE_GENERATED',
                  'RUNTIME_ERROR')),
  actor_kind    text not null check (actor_kind in ('customer', 'agent', 'employee', 'system')),
  actor_user_id uuid,
  actor_name    text,
  status        text not null default 'ok' check (status in ('ok', 'failed', 'skipped')),
  duration_ms   integer,
  summary       text,
  metadata      jsonb not null default '{}'::jsonb,
  error         text
);
comment on table public.ai_activity_log is
  'سجلّ تشغيل الوكلاء (237) — إلحاق فقط (محفّز يمنع التعديل والحذف). لا نصّ رسائل الزبائن ولا تفكير النموذج: بيانات وصفية وقرارات مختصرة. التاريخ الكامل للإعدادات والمعرفة في audit_log.';

create index if not exists ai_activity_log_thread_idx on public.ai_activity_log (thread_id, at desc) where thread_id is not null;
create index if not exists ai_activity_log_agent_idx  on public.ai_activity_log (agent_id, at desc);
create index if not exists ai_activity_log_at_idx     on public.ai_activity_log (at desc);

create or replace function public.ai_activity_log_immutable()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'ai_activity_log للإلحاق فقط — لا تعديل ولا حذف.' using errcode = '42501';
end $$;

drop trigger if exists ai_activity_log_immutable on public.ai_activity_log;
create trigger ai_activity_log_immutable
  before update or delete on public.ai_activity_log
  for each row execute function public.ai_activity_log_immutable();

-- ------------------------------------------------------------ 5) دوالّ مساعدة (داخلية — بلا EXECUTE للمستخدمين)
create or replace function public.ai_actor_name()
returns text language sql stable security definer set search_path = public as $$
  select coalesce(e.full_name, p.email)
    from public.profiles p
    left join public.employees e on e.user_id = p.id
   where p.id = auth.uid();
$$;

create or replace function public.ai_log(
  p_event text, p_agent uuid, p_thread uuid, p_message uuid, p_actor_kind text,
  p_summary text default null, p_metadata jsonb default '{}'::jsonb, p_status text default 'ok', p_error text default null)
returns bigint language sql security definer set search_path = public as $$
  insert into public.ai_activity_log
    (event_type, agent_id, thread_id, message_id, actor_kind, actor_user_id, actor_name, summary, metadata, status, error)
  values (p_event, p_agent, p_thread, p_message, p_actor_kind,
          case when p_actor_kind = 'employee' then auth.uid() end,
          case when p_actor_kind = 'employee' then public.ai_actor_name() end,
          p_summary, coalesce(p_metadata, '{}'::jsonb), p_status, p_error)
  returning id;
$$;

-- مفتاح v5 الفعلي: مُشغَّل ⇔ running و autonomous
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

-- ------------------------------------------------------------ 6) الصلاحية والرؤية (تُنادى من السياسات ⇒ EXECUTE لـauthenticated)
create or replace function public.ai_conv_can(p_action text)
returns boolean language sql stable security definer set search_path = public as $$
  -- وحدة ai_conversations في role_permissions، أو من يدير بوّابة الليدات اليوم (لا يفقد أحدٌ وصولاً قائماً)
  select coalesce(public.has_permission('ai_conversations', p_action), false)
      or coalesce(public.can_manage_lead_intake(), false);
$$;

create or replace function public.ai_conv_sees_all()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.can_manage_lead_intake(), false)
      or (coalesce(public.my_account_active(), false)
          and exists (select 1
                        from public.profiles p
                        join public.roles r on r.code = p.role_code and r.status = 'نشط'
                        join public.role_permissions rp on rp.role_code = p.role_code
                       where p.id = auth.uid()
                         and rp.module = 'ai_conversations'
                         and 'read' = any (rp.actions)
                         and rp.scope = 'all'));
$$;

-- المحادثات المرئية لي، مجموعةً واحدة للاستعلام (لا دالّة لكل صف — درس 211/199)
create or replace function public.ai_visible_thread_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
  select t.id
    from public.social_agent_threads t
   where (select public.ai_conv_can('read'))
     and ((select public.ai_conv_sees_all())
          or t.client_id in (select public.my_visible_client_ids())
          or t.assigned_employee_id in (select s.id from public.my_scope_employees() s)
          or t.taken_over_by = (select auth.uid()));
$$;

-- ------------------------------------------------------------ 7) محفّزات على جداول v5 — لا تفشل أبداً
-- (أ) الوكيل للمحادثة الجديدة من صفحتها
create or replace function public.ai_trg_thread_defaults()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.agent_id is null then
    begin
      select p.agent_id into new.agent_id from public.social_agent_pages p where p.page_id = new.page_id;
    exception when others then
      raise warning 'ai_trg_thread_defaults: %', sqlerrm;
    end;
  end if;
  return new;
end $$;

-- (ب) أحداث المحادثة: بدء، تحويل/إرجاع/إغلاق من خارج دوالّ 237 (v5 أو يدوي)، الليد
create or replace function public.ai_trg_thread_activity()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_rpc   boolean := coalesce(current_setting('tilal.ai_rpc', true), '') = 'on';
  v_actor text    := case when auth.uid() is null then 'agent' else 'employee' end;
begin
  begin
    if tg_op = 'INSERT' then
      perform public.ai_log('CONVERSATION_STARTED', new.agent_id, new.id, null, 'customer', null,
                            jsonb_build_object('platform', new.platform, 'page_id', new.page_id));
      return null;
    end if;

    if new.status is distinct from old.status and not v_rpc then
      perform public.ai_log(
        case new.status when 'human' then 'HUMAN_HANDOFF' when 'bot' then 'RETURNED_TO_AGENT' else 'CONVERSATION_CLOSED' end,
        new.agent_id, new.id, null, v_actor, null,
        jsonb_build_object('from', old.status, 'to', new.status,
                           'via', case when auth.uid() is null then 'agent_runtime' else 'direct_update' end));
    end if;

    if new.lead_intake_id is not null and new.lead_intake_id is distinct from old.lead_intake_id then
      perform public.ai_log('LEAD_CREATED', new.agent_id, new.id, null, v_actor, null,
                            jsonb_build_object('lead_intake_id', new.lead_intake_id, 'client_id', new.client_id,
                                               'project_id', new.project_id));
    elsif new.client_id is not null and new.client_id is distinct from old.client_id then
      perform public.ai_log('LEAD_LINKED', new.agent_id, new.id, null, v_actor, null,
                            jsonb_build_object('client_id', new.client_id, 'previous_client_id', old.client_id));
    end if;
  exception when others then
    raise warning 'ai_trg_thread_activity: %', sqlerrm;
  end;
  return null;
end $$;

-- (ج) كل رسالة واردة وصادرة — وصفياً (عدد الأحرف، النموذج، الرموز، أسماء الأدوات) بلا نصّها
create or replace function public.ai_trg_message_activity()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_agent uuid; v_tools jsonb;
begin
  begin
    select t.agent_id into v_agent from public.social_agent_threads t where t.id = new.thread_id;
    if jsonb_typeof(new.tool_calls) = 'array' then
      select jsonb_agg(x ->> 'name') into v_tools from jsonb_array_elements(new.tool_calls) x;
    end if;
    perform public.ai_log(
      case when new.direction = 'in' then 'MESSAGE_RECEIVED'
           when new.model = 'human' then 'HUMAN_MESSAGE_SENT'
           else 'RESPONSE_SENT' end,
      v_agent, new.thread_id, new.id,
      case when new.direction = 'in' then 'customer' when new.model = 'human' then 'employee' else 'agent' end,
      null,
      jsonb_strip_nulls(jsonb_build_object(
        'chars', length(new.body), 'external_mid', new.external_mid, 'model', new.model,
        'tokens_in', new.tokens_in, 'tokens_out', new.tokens_out, 'tools', v_tools)));
  exception when others then
    raise warning 'ai_trg_message_activity: %', sqlerrm;
  end;
  return null;
end $$;

-- (د) أخطاء v5 (يكتبها في mkt_event_errors source='social-agent') ⇒ RESPONSE_FAILED / RUNTIME_ERROR
create or replace function public.ai_trg_runtime_error()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_thread uuid; v_agent uuid; v_message uuid;
begin
  begin
    if new.context ? 'mid' and nullif(new.context ->> 'mid', '') is not null then
      select m.id, m.thread_id into v_message, v_thread
        from public.social_agent_messages m where m.external_mid = new.context ->> 'mid';
    end if;
    if v_thread is not null then
      select t.agent_id into v_agent from public.social_agent_threads t where t.id = v_thread;
    end if;
    perform public.ai_log(
      case when new.message like 'Claude %' or new.message like 'Meta إرسال%' then 'RESPONSE_FAILED' else 'RUNTIME_ERROR' end,
      v_agent, v_thread, v_message, 'agent', null,
      jsonb_build_object('error_id', new.id, 'context', new.context), 'failed', left(new.message, 1000));
  exception when others then
    raise warning 'ai_trg_runtime_error: %', sqlerrm;
  end;
  return null;
end $$;

-- (هـ) الإعدادات والصفحات والمعرفة ⇒ CONFIG_UPDATED / KNOWLEDGE_UPDATED (التفاصيل الكاملة في audit_log)
create or replace function public.ai_trg_config_activity()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_row jsonb := to_jsonb(coalesce(new, old));
  v_agent uuid;
begin
  if coalesce(current_setting('tilal.ai_rpc', true), '') = 'on' then return null; end if;  -- حدث الدالّة يكفي
  begin
    select id into v_agent from public.ai_agents where runtime = 'social-agent-v5' limit 1;
    perform public.ai_log(
      case when tg_table_name = 'social_agent_kb' then 'KNOWLEDGE_UPDATED' else 'CONFIG_UPDATED' end,
      coalesce((v_row ->> 'agent_id')::uuid, v_agent), null, null,
      case when auth.uid() is null then 'system' else 'employee' end, null,
      jsonb_strip_nulls(jsonb_build_object(
        'table', tg_table_name, 'op', tg_op,
        'key', v_row ->> 'key', 'page_id', v_row ->> 'page_id', 'kb_id', v_row ->> 'id',
        'project_id', v_row ->> 'project_id', 'topic', v_row ->> 'topic')));
  exception when others then
    raise warning 'ai_trg_config_activity: %', sqlerrm;
  end;
  return null;
end $$;

drop trigger if exists ai_thread_defaults on public.social_agent_threads;
create trigger ai_thread_defaults before insert on public.social_agent_threads
  for each row execute function public.ai_trg_thread_defaults();

drop trigger if exists ai_thread_activity on public.social_agent_threads;
create trigger ai_thread_activity after insert or update on public.social_agent_threads
  for each row execute function public.ai_trg_thread_activity();

drop trigger if exists ai_message_activity on public.social_agent_messages;
create trigger ai_message_activity after insert on public.social_agent_messages
  for each row execute function public.ai_trg_message_activity();

drop trigger if exists ai_runtime_error on public.mkt_event_errors;
create trigger ai_runtime_error after insert on public.mkt_event_errors
  for each row when (new.source = 'social-agent') execute function public.ai_trg_runtime_error();

drop trigger if exists ai_config_activity on public.social_agent_settings;
create trigger ai_config_activity after insert or update or delete on public.social_agent_settings
  for each row execute function public.ai_trg_config_activity();
drop trigger if exists ai_config_activity on public.social_agent_pages;
create trigger ai_config_activity after insert or update or delete on public.social_agent_pages
  for each row execute function public.ai_trg_config_activity();
drop trigger if exists ai_config_activity on public.social_agent_kb;
create trigger ai_config_activity after insert or update or delete on public.social_agent_kb
  for each row execute function public.ai_trg_config_activity();

-- التدقيق الكامل بالمحفّز العامّ القائم audit_row() (اسم الاتّفاق trg_audit_<table>)
drop trigger if exists trg_audit_ai_agents on public.ai_agents;
create trigger trg_audit_ai_agents after insert or update or delete on public.ai_agents
  for each row execute function public.audit_row();
drop trigger if exists trg_audit_social_agent_settings on public.social_agent_settings;
create trigger trg_audit_social_agent_settings after insert or update or delete on public.social_agent_settings
  for each row execute function public.audit_row();
drop trigger if exists trg_audit_social_agent_pages on public.social_agent_pages;
create trigger trg_audit_social_agent_pages after insert or update or delete on public.social_agent_pages
  for each row execute function public.audit_row();
drop trigger if exists trg_audit_social_agent_kb on public.social_agent_kb;
create trigger trg_audit_social_agent_kb after insert or update or delete on public.social_agent_kb
  for each row execute function public.audit_row();

-- ------------------------------------------------------------ 8) دوالّ التحكّم (RPC)
-- كلّها: تتحقّق من الصلاحية والنطاق داخلها، تقفل الصف، تكتب حدثاً واحداً باسم المستخدم.

create or replace function public.ai_thread_takeover(p_thread uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.social_agent_threads%rowtype; v_from text;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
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

create or replace function public.ai_agent_set_state(p_agent uuid, p_status text, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.ai_agents%rowtype; v_from text; v_event text; v_on boolean; v_key boolean; v_drift boolean := false;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not public.has_permission('ai_agents', 'update') then
    raise exception 'لا صلاحية لتشغيل الوكلاء أو إيقافهم.' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('running', 'paused', 'stopped') then
    raise exception 'حالة غير معروفة: %', p_status;
  end if;
  select * into a from public.ai_agents where id = p_agent for update;
  if a.id is null then raise exception 'الوكيل غير موجود.'; end if;
  v_from := a.status;
  -- الحقيقة هي المفتاح الذي يقرؤه الوكيل، لا ai_agents: قد يُغيَّر مباشرةً (SQL Editor) فيختلفان.
  -- يُقفل ويُقرأ قبل القرار. الوكيل لا يتوقّف إلا عند false حرفياً، فكل قيمة أخرى = يعمل.
  if a.runtime = 'social-agent-v5' then
    select s.value is distinct from 'false'::jsonb into v_key
      from public.social_agent_settings s where s.key = 'enabled' for update;
    v_key := coalesce(v_key, true);
    v_drift := v_key is distinct from (a.status = 'running' and a.mode = 'autonomous');
    v_from := case when v_drift and v_key then 'running' when v_drift then 'stopped' else a.status end;
  end if;
  if a.status = p_status and not v_drift then
    return to_jsonb(a) || jsonb_build_object('runtime_enabled', a.status = 'running' and a.mode = 'autonomous');
  end if;
  v_event := case when p_status = v_from then 'CONFIG_UPDATED'   -- الفعلي كما طُلب: تصحيح السجلّ فقط
                  when p_status = 'running' and v_from = 'paused' then 'AGENT_RESUMED'
                  when p_status = 'running' then 'AGENT_STARTED'
                  when p_status = 'paused'  then 'AGENT_PAUSED'
                  else 'AGENT_STOPPED' end;
  perform set_config('tilal.ai_rpc', 'on', true);
  update public.ai_agents
     set status = p_status, state_reason = p_reason, state_changed_at = now(),
         state_changed_by = auth.uid(), updated_at = now()
   where id = p_agent
   returning * into a;
  v_on := public.ai_apply_runtime(a.id);
  perform set_config('tilal.ai_rpc', '', true);
  perform public.ai_log(v_event, a.id, null, null, 'employee', p_reason,
                        jsonb_build_object('from', v_from, 'to', p_status, 'runtime', a.runtime, 'runtime_enabled', v_on)
                        || case when v_drift then jsonb_build_object('drift_fixed', true) else '{}'::jsonb end);
  return to_jsonb(a) || jsonb_build_object('runtime_enabled', v_on);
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

comment on function public.ai_thread_takeover(uuid, text) is 'يستلم موظفٌ المحادثة فيسكت v5 فيها (status=human). ai_conversations:update + النطاق.';
comment on function public.ai_thread_release(uuid, text)  is 'يرجع المحادثة للوكيل أو يعيد فتح المغلقة (status=bot).';
comment on function public.ai_thread_assign(uuid, uuid, text) is 'يسند المحادثة لموظف فعّال ضمن النطاق، ويُشعره.';
comment on function public.ai_thread_close(uuid, text)    is 'يغلق المحادثة. ⚠️ v5 لا يردّ على المغلقة حتى تُعاد بـai_thread_release.';
comment on function public.ai_agent_set_state(uuid, text, text) is 'تشغيل/إيقاف مؤقت/إيقاف/استئناف — ai_agents:update. يكتب مفتاح v5 الفعلي.';
comment on function public.ai_agent_set_mode(uuid, text, text)  is 'autonomous/manual (supervised مرفوض في v5) — ai_agents:manage.';

-- ------------------------------------------------------------ 9) RLS والصلاحيات (أقلّ ما يلزم)
alter table public.ai_agents       enable row level security;
alter table public.ai_activity_log enable row level security;

drop policy if exists "p237 ai agents read" on public.ai_agents;
create policy "p237 ai agents read" on public.ai_agents for select to authenticated
  using ((select public.has_permission('ai_agents', 'read'))
         or (select public.ai_conv_can('read'))
         or (select public.has_permission('ai_analytics', 'read')));

drop policy if exists "p237 ai activity read" on public.ai_activity_log;
create policy "p237 ai activity read" on public.ai_activity_log for select to authenticated
  using ((thread_id is not null and thread_id in (select public.ai_visible_thread_ids()))
         or (thread_id is null and ((select public.has_permission('ai_agents', 'read'))
                                    or (select public.can_manage_lead_intake()))));

-- قراءة بالنطاق تُضاف بجانب سياسات 235 (لا تُحذف): الأذونات تجتمع بـOR
drop policy if exists "p237 ai threads read" on public.social_agent_threads;
create policy "p237 ai threads read" on public.social_agent_threads for select to authenticated
  using (id in (select public.ai_visible_thread_ids()));

drop policy if exists "p237 ai messages read" on public.social_agent_messages;
create policy "p237 ai messages read" on public.social_agent_messages for select to authenticated
  using (thread_id in (select public.ai_visible_thread_ids()));

-- الجداول الجديدة: قراءة فقط للمستخدمين؛ الكتابة بالدوالّ وحدها (الافتراضي في public يمنح authenticated كتابة)
revoke all on public.ai_agents       from anon, authenticated;
revoke all on public.ai_activity_log from anon, authenticated;
grant select on public.ai_agents       to authenticated;
grant select on public.ai_activity_log to authenticated;
grant all on public.ai_agents, public.ai_activity_log to service_role;

-- الدوالّ: لا شيء لـpublic/anon. authenticated: ما تناديه الواجهة أو السياسات فقط.
revoke all on function public.ai_actor_name()                                              from public, anon, authenticated;
revoke all on function public.ai_log(text, uuid, uuid, uuid, text, text, jsonb, text, text) from public, anon, authenticated;
revoke all on function public.ai_apply_runtime(uuid)                                       from public, anon, authenticated;
revoke all on function public.ai_activity_log_immutable()                                  from public, anon, authenticated;
revoke all on function public.ai_trg_thread_defaults()                                     from public, anon, authenticated;
revoke all on function public.ai_trg_thread_activity()                                     from public, anon, authenticated;
revoke all on function public.ai_trg_message_activity()                                    from public, anon, authenticated;
revoke all on function public.ai_trg_runtime_error()                                       from public, anon, authenticated;
revoke all on function public.ai_trg_config_activity()                                     from public, anon, authenticated;

revoke all on function public.ai_conv_can(text)                     from public, anon;
revoke all on function public.ai_conv_sees_all()                    from public, anon;
revoke all on function public.ai_visible_thread_ids()               from public, anon;
revoke all on function public.ai_thread_takeover(uuid, text)        from public, anon;
revoke all on function public.ai_thread_release(uuid, text)         from public, anon;
revoke all on function public.ai_thread_assign(uuid, uuid, text)    from public, anon;
revoke all on function public.ai_thread_close(uuid, text)           from public, anon;
revoke all on function public.ai_agent_set_state(uuid, text, text)  from public, anon;
revoke all on function public.ai_agent_set_mode(uuid, text, text)   from public, anon;

grant execute on function public.ai_conv_can(text)                    to authenticated, service_role;
grant execute on function public.ai_conv_sees_all()                   to authenticated, service_role;
grant execute on function public.ai_visible_thread_ids()              to authenticated, service_role;
grant execute on function public.ai_thread_takeover(uuid, text)       to authenticated;
grant execute on function public.ai_thread_release(uuid, text)        to authenticated;
grant execute on function public.ai_thread_assign(uuid, uuid, text)   to authenticated;
grant execute on function public.ai_thread_close(uuid, text)          to authenticated;
grant execute on function public.ai_agent_set_state(uuid, text, text) to authenticated;
grant execute on function public.ai_agent_set_mode(uuid, text, text)  to authenticated;

-- ------------------------------------------------------------ 10) Realtime (المنشور القائم — يحترم RLS)
do $$
declare r text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise warning '237: منشور supabase_realtime غير موجود — تخطّي Realtime';
    return;
  end if;
  foreach r in array array['social_agent_threads', 'social_agent_messages', 'ai_activity_log', 'ai_agents'] loop
    if not exists (select 1 from pg_publication_tables
                    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = r) then
      execute format('alter publication supabase_realtime add table public.%I', r);
    end if;
  end loop;
end $$;

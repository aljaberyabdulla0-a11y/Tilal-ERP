-- ============================================================
-- 237r — التراجع عن 237 (أساس مركز الذكاء)
--
-- يزيل ما أضافته 237 وحدها، بالترتيب العكسي، في معاملة واحدة. لا يمسّ أي جدول أو عمود قائم قبلها.
-- بعده يجب أن يُرجع sql/235u_social_agent_snapshot_check.sql: SNAPSHOT_OK (يُتحقَّق منه في البيئة المعزولة).
--
-- ⚠️ ما يضيع بالتراجع (بيانات 237 نفسها):
--   • ai_activity_log كاملاً (سجلّ النشاط منذ التطبيق)، وai_agents.
--   • أعمدة الإسناد/الاستلام/الإغلاق على المحادثات (من استلم ومن أُسند إليه).
--   • صفوف role_permissions لوحدات ai_* ووحداتها في app_modules (وأي تعديل يدوي عليها).
-- ما لا يتغيّر بالتراجع:
--   • social_agent_settings.enabled يبقى على آخر قيمة كتبتها دوالّ 237 (هو مفتاح التشغيل الحيّ لـv5).
--   • المحادثات التي حالتها human أو closed تبقى كذلك (status عمود قائم قبل 237).
--   • صفوف audit_log التي كُتبت (سجلّ تاريخي في جدول قائم).
-- ============================================================

-- Realtime
do $$
declare r text;
begin
  foreach r in array array['social_agent_threads', 'social_agent_messages', 'ai_activity_log', 'ai_agents'] loop
    if exists (select 1 from pg_publication_tables
                where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = r) then
      execute format('alter publication supabase_realtime drop table public.%I', r);
    end if;
  end loop;
end $$;

-- سياسات 237 على جداول 235 (سياسات 235 نفسها لا تُلمس)
drop policy if exists "p237 ai threads read"  on public.social_agent_threads;
drop policy if exists "p237 ai messages read" on public.social_agent_messages;

-- المحفّزات على الجداول القائمة
drop trigger if exists ai_thread_defaults              on public.social_agent_threads;
drop trigger if exists ai_thread_activity              on public.social_agent_threads;
drop trigger if exists ai_message_activity             on public.social_agent_messages;
drop trigger if exists ai_runtime_error                on public.mkt_event_errors;
drop trigger if exists ai_config_activity              on public.social_agent_settings;
drop trigger if exists ai_config_activity              on public.social_agent_pages;
drop trigger if exists ai_config_activity              on public.social_agent_kb;
drop trigger if exists trg_audit_social_agent_settings on public.social_agent_settings;
drop trigger if exists trg_audit_social_agent_pages    on public.social_agent_pages;
drop trigger if exists trg_audit_social_agent_kb       on public.social_agent_kb;

-- الأعمدة المضافة (فهارسها ومفاتيحها تسقط معها)
alter table public.social_agent_threads
  drop column if exists closed_by,
  drop column if exists closed_at,
  drop column if exists taken_over_at,
  drop column if exists taken_over_by,
  drop column if exists assigned_by,
  drop column if exists assigned_at,
  drop column if exists assigned_employee_id,
  drop column if exists agent_id;
drop index if exists public.social_agent_threads_client_idx;   -- على عمود قائم (client_id) فلا يسقط وحده
alter table public.social_agent_pages drop column if exists agent_id;

-- الجداول الجديدة (محفّزاتها وسياساتها تسقط معها — قبل الدوالّ التي تعتمد عليها السياسات)
drop table if exists public.ai_activity_log;
drop table if exists public.ai_agents;

-- الدوالّ
drop function if exists public.ai_activity_log_immutable();
drop function if exists public.ai_agent_set_mode(uuid, text, text);
drop function if exists public.ai_agent_set_state(uuid, text, text);
drop function if exists public.ai_thread_close(uuid, text);
drop function if exists public.ai_thread_assign(uuid, uuid, text);
drop function if exists public.ai_thread_release(uuid, text);
drop function if exists public.ai_thread_takeover(uuid, text);
drop function if exists public.ai_trg_config_activity();
drop function if exists public.ai_trg_runtime_error();
drop function if exists public.ai_trg_message_activity();
drop function if exists public.ai_trg_thread_activity();
drop function if exists public.ai_trg_thread_defaults();
drop function if exists public.ai_visible_thread_ids();
drop function if exists public.ai_conv_sees_all();
drop function if exists public.ai_conv_can(text);
drop function if exists public.ai_apply_runtime(uuid);
drop function if exists public.ai_log(text, uuid, uuid, uuid, text, text, jsonb, text, text);
drop function if exists public.ai_actor_name();

-- الصلاحيات
delete from public.role_permissions where module in ('ai_agents', 'ai_conversations', 'ai_training', 'ai_analytics');
delete from public.app_modules      where code   in ('ai_agents', 'ai_conversations', 'ai_training', 'ai_analytics');

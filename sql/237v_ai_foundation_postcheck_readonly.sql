-- ============================================================
-- 237v — فحص ما بعد تطبيق 237 (قراءة فقط: select واحد، بلا بيانات زبائن)
-- المطلوب: كل الصفوف ok = true. أي false ⇒ راجع docs/AI_237_PRODUCTION_PLAN.md §٥.
-- لا تشغّل 237b على الإنتاج: ينشئ مستخدمين ومحادثات داخل معاملة ويأخذ أقفالاً.
-- ============================================================
select * from (
  select 1 n, 'الوكيل ما زال متوقّفاً (enabled = false)' as check_name,
         (select value = 'false'::jsonb from public.social_agent_settings where key = 'enabled') as ok,
         (select value::text from public.social_agent_settings where key = 'enabled') as detail
  union all select 2, 'سجلّ الوكيل social-main = stopped',
         (select count(*) = 1 from public.ai_agents where code = 'social-main' and status = 'stopped'),
         (select string_agg(code || ':' || status || ':' || mode, ', ') from public.ai_agents)
  union all select 3, 'أربع وحدات و19 صفّ صلاحيات',
         (select count(*) = 4 from public.app_modules where code in ('ai_agents', 'ai_conversations', 'ai_training', 'ai_analytics'))
         and (select count(*) = 19 from public.role_permissions where module in ('ai_agents', 'ai_conversations', 'ai_training', 'ai_analytics')),
         (select count(*)::text from public.role_permissions where module in ('ai_agents', 'ai_conversations', 'ai_training', 'ai_analytics'))
  union all select 4, 'كل المحادثات والصفحات مربوطة بالوكيل',
         not exists (select 1 from public.social_agent_threads where agent_id is null)
         and not exists (select 1 from public.social_agent_pages where agent_id is null), null
  union all select 5, 'لا محادثة تغيّرت حالتها إلى مستلمة أو مغلقة باسم أحد',
         not exists (select 1 from public.social_agent_threads where taken_over_by is not null or closed_by is not null or assigned_by is not null), null
  union all select 6, 'RLS مفعّل على الجدولين الجديدين',
         (select count(*) = 2 and bool_and(relrowsecurity) from pg_class where oid in ('public.ai_agents'::regclass, 'public.ai_activity_log'::regclass)), null
  union all select 7, 'أربع سياسات p237',
         (select count(*) = 4 from pg_policies where schemaname = 'public' and policyname like 'p237 %'), null
  union all select 8, 'لا كتابة مباشرة للمستخدمين ولا وصول لـanon',
         not has_table_privilege('authenticated', 'public.ai_agents', 'insert,update,delete')
         and not has_table_privilege('authenticated', 'public.ai_activity_log', 'insert,update,delete')
         and not has_table_privilege('anon', 'public.ai_agents', 'select')
         and not has_table_privilege('anon', 'public.ai_activity_log', 'select'), null
  union all select 9, 'دوالّ التحكّم الستّ: لـauthenticated فقط',
         (select count(*) = 6 and bool_and(has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute'))
            from pg_proc where pronamespace = 'public'::regnamespace
             and proname in ('ai_agent_set_state', 'ai_agent_set_mode', 'ai_thread_takeover', 'ai_thread_release', 'ai_thread_assign', 'ai_thread_close')), null
  union all select 10, 'الدوالّ الداخلية محجوبة عن المستخدمين',
         (select count(*) = 2 and not bool_or(has_function_privilege('authenticated', oid, 'execute'))
            from pg_proc where pronamespace = 'public'::regnamespace and proname in ('ai_log', 'ai_apply_runtime')), null
  union all select 11, 'المحفّزات الأحد عشر مفعّلة',
         (select count(*) = 11 from pg_trigger t where not t.tgisinternal and t.tgenabled = 'O'
             and (t.tgname in ('ai_thread_defaults', 'ai_thread_activity', 'ai_message_activity', 'ai_runtime_error', 'ai_config_activity',
                               'trg_audit_ai_agents', 'trg_audit_social_agent_settings', 'trg_audit_social_agent_pages', 'trg_audit_social_agent_kb'))),
         (select count(*)::text from pg_trigger t where not t.tgisinternal
             and (t.tgname like 'ai\_%' or t.tgname in ('trg_audit_ai_agents', 'trg_audit_social_agent_settings', 'trg_audit_social_agent_pages', 'trg_audit_social_agent_kb')))
  union all select 12, 'الجداول الأربعة في Realtime',
         (select count(*) = 4 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
             and tablename in ('social_agent_threads', 'social_agent_messages', 'ai_activity_log', 'ai_agents')), null
  union all select 13, 'لا أحد ينتظر قفلاً الآن',
         not exists (select 1 from pg_locks where not granted), null
) s order by n;

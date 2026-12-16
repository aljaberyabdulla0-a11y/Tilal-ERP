-- ============================================================
-- 237p — فحص ما قبل تطبيق 237 (قراءة فقط: select واحد، بلا بيانات زبائن)
-- المطلوب: كل الصفوف ok = true. أي false ⇒ لا تطبّق.
-- يصلح أيضاً بعد 237r: نفس النتيجة تعني أن التراجع اكتمل.
-- ============================================================
with t as (
  select c.oid, c.relname from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'social\_agent\_%'
)
select * from (
  select 1 n, '237 غير مطبّقة: لا جداول ai_' as check_name,
         to_regclass('public.ai_agents') is null and to_regclass('public.ai_activity_log') is null as ok, null::text as detail
  union all select 2, '237 غير مطبّقة: لا دوالّ ولا سياسات',
         not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace
                      and proname in ('ai_agent_set_state', 'ai_agent_set_mode', 'ai_thread_takeover', 'ai_thread_release',
                                      'ai_thread_assign', 'ai_thread_close', 'ai_visible_thread_ids'))
         and not exists (select 1 from pg_policies where schemaname = 'public' and policyname like 'p237 %'), null
  union all select 3, '237 غير مطبّقة: لا وحدات ولا صلاحيات ai_',
         not exists (select 1 from public.app_modules where code in ('ai_agents', 'ai_conversations', 'ai_training', 'ai_analytics'))
         and not exists (select 1 from public.role_permissions where module in ('ai_agents', 'ai_conversations', 'ai_training', 'ai_analytics')), null
  union all select 4, 'الدوالّ المطلوبة موجودة',
         to_regprocedure('public.has_permission(text,text)') is not null
         and to_regprocedure('public.can_manage_lead_intake()') is not null
         and to_regprocedure('public.my_visible_client_ids()') is not null
         and to_regprocedure('public.my_scope_employees()') is not null
         and to_regprocedure('public.audit_row()') is not null, null
  union all select 5, 'أعمدة جداول الوكيل كما بُنيت عليها 237',
         (select md5(string_agg(t.relname || '.' || a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull || ':' ||
                                coalesce(pg_get_expr(d.adbin, d.adrelid), ''), '|' order by t.relname, a.attnum))
            from t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
            left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum) = 'c6f34091527052d087564fc05bd82373', null
  union all select 6, 'سياسات جداول الوكيل كما بُنيت عليها 237',
         (select md5(string_agg(tablename || '.' || policyname || ':' || cmd || ':' || array_to_string(roles, ',') || ':' ||
                                coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by tablename, policyname))
            from pg_policies where schemaname = 'public' and tablename like 'social\_agent\_%') = '26903f80faa55925e14ad2566753a90d', null
  union all select 7, 'RLS مفعّل على كل جداول الوكيل',
         (select count(*) = 5 and bool_and(c.relrowsecurity) from pg_class c join t on t.oid = c.oid), null
  union all select 8, 'الوكيل متوقّف (enabled = false)',
         (select value = 'false'::jsonb from public.social_agent_settings where key = 'enabled'),
         (select value::text from public.social_agent_settings where key = 'enabled')
  union all select 9, 'منشور supabase_realtime موجود',
         exists (select 1 from pg_publication where pubname = 'supabase_realtime'), null
  union all select 10, 'لا معاملة مفتوحة أطول من 10 ثوانٍ',
         not exists (select 1 from pg_stat_activity
                      where datname = current_database() and pid <> pg_backend_pid() and xact_start < now() - interval '10 seconds'), null
  union all select 11, 'لا أحد ينتظر قفلاً الآن',
         not exists (select 1 from pg_locks where not granted), null
) s order by n;

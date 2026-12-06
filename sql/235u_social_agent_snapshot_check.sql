-- ============================================================
-- 235u — فحص مطابقة (قراءة فقط) لبنية الـAgent الاجتماعي مع لقطة ٢٠٢٦-١٢-٠٦
--
-- لا يكتب شيئاً: ينتهي دائماً باستثناء، فيتراجع كل ما قبله.
--   SNAPSHOT_OK | …   ⇒ الإنتاج مطابق للّقطة (235s + 235t + بيانات الإعدادات)
--   SNAPSHOT_DRIFT | … ⇒ يذكر ما تغيّر
--
-- البصمات = md5 لتمثيل نصّي مرتّب من فهرس Postgres (الأعمدة، القيود، الفهارس، السياسات، دالّة الاستلام).
-- التمثيل المقروء لكل بصمة محفوظ في docs/SOCIAL_AGENT_V5_BASELINE.md §٣.
-- يُشغَّل قبل أي هجرة تمسّ social_agent_* وبعدها (الإضافات المقصودة تغيّر البصمة — تُحدَّث هنا معها).
-- ============================================================
do $$
declare
  v_cols text; v_cons text; v_idx text; v_pol text; v_fn text; v_acl text;
  v_n int; v_rls boolean; v_keys text; v_model text; v_hist text; v_enabled text;
  drift text[] := '{}';
begin
  with t as (select c.oid, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'social_agent_%')
  select
    (select md5(string_agg(t.relname||'.'||a.attname||':'||format_type(a.atttypid,a.atttypmod)||':'||a.attnotnull||':'||coalesce(pg_get_expr(d.adbin,d.adrelid),''), '|' order by t.relname, a.attnum))
       from t join pg_attribute a on a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
              left join pg_attrdef d on d.adrelid = t.oid and d.adnum = a.attnum),
    (select md5(string_agg(t.relname||'.'||conname||':'||pg_get_constraintdef(co.oid), '|' order by t.relname, conname))
       from t join pg_constraint co on co.conrelid = t.oid),
    (select md5(string_agg(indexdef, '|' order by indexname)) from pg_indexes
      where schemaname = 'public' and tablename like 'social_agent_%'),
    (select md5(string_agg(tablename||'.'||policyname||':'||cmd||':'||array_to_string(roles, ',')||':'||coalesce(qual,'')||':'||coalesce(with_check,''), '|' order by tablename, policyname))
       from pg_policies where schemaname = 'public' and tablename like 'social_agent_%'),
    (select count(*) from t),
    (select bool_and(c.relrowsecurity) from pg_class c join t on t.oid = c.oid)
  into v_cols, v_cons, v_idx, v_pol, v_n, v_rls;

  select md5(regexp_replace(pg_get_functiondef(p.oid), E'\r', '', 'g')), p.proacl::text
    into v_fn, v_acl from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'social_agent_takeover';

  select string_agg(key, ',' order by key) into v_keys from public.social_agent_settings;
  select value::text into v_model   from public.social_agent_settings where key = 'model';
  select value::text into v_hist    from public.social_agent_settings where key = 'max_history';
  select value::text into v_enabled from public.social_agent_settings where key = 'enabled';

  if v_n is distinct from 5 then drift := drift || format('tables=%s (expected 5)', v_n); end if;
  if v_rls is distinct from true then drift := drift || 'RLS off on a social_agent_* table'::text; end if;
  if v_cols is distinct from 'c6f34091527052d087564fc05bd82373' then drift := drift || format('columns %s', v_cols); end if;
  if v_cons is distinct from '816628061cb5f9074f02baf0a3257a30' then drift := drift || format('constraints %s', v_cons); end if;
  if v_idx  is distinct from '71fab202bd33dfafcb01544179bf1961' then drift := drift || format('indexes %s', v_idx); end if;
  if v_pol  is distinct from '26903f80faa55925e14ad2566753a90d' then drift := drift || format('policies %s', v_pol); end if;
  if v_fn   is distinct from 'df2d295dfe8da15f34b21a5b079f1835' then drift := drift || format('social_agent_takeover %s', v_fn); end if;
  if v_acl  is distinct from '{postgres=X/postgres,service_role=X/postgres}' then drift := drift || format('takeover acl %s', v_acl); end if;
  if v_keys is distinct from 'enabled,handoff_employee_id,handoff_reply,max_history,model' then drift := drift || format('setting keys %s', v_keys); end if;
  if v_model is distinct from '"claude-sonnet-5-5"' then drift := drift || format('model %s', v_model); end if;
  if v_hist is distinct from '20' then drift := drift || format('max_history %s', v_hist); end if;
  if v_enabled is distinct from 'true' then drift := drift || format('enabled %s', v_enabled); end if;

  if cardinality(drift) = 0 then
    raise exception 'SNAPSHOT_OK | 5 tables, RLS on, columns/constraints/indexes/policies/takeover fn match 2026-12-06; model=%, max_history=%, enabled=%',
      v_model, v_hist, v_enabled;
  else
    raise exception 'SNAPSHOT_DRIFT | %', array_to_string(drift, ' ; ');
  end if;
end $$;

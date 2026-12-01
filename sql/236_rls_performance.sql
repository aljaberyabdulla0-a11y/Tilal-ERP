-- =====================================================================
-- 236: أداء RLS — من تقرير Supabase Performance Lints (2026-12-01)
--
-- 1) auth_rls_initplan: أيّ دالة بلا وسائط داخل سياسة (is_admin()، my_employee_id()،
--    auth.uid()، now() ...) غير ملفوفة بـ (select ...) كانت تُنفَّذ لكل صف.
--    نلفّها كلها فتُنفَّذ مرة واحدة لكل استعلام (initPlan). المعنى لا يتغيّر.
-- 2) multiple_permissive_policies: الجداول التي فيها أكثر من سياسة permissive لنفس
--    الفعل تُدمج سياساتها في سياسة واحدة لكل فعل (select/insert/update/delete):
--      SELECT/DELETE using  = OR لكل using (السياسات من نفس الفعل + ALL)
--      INSERT check         = OR لكل coalesce(with_check, using)
--      UPDATE using / check = OR للـ using / OR لكل coalesce(with_check, using)
--    وهذا بالضبط ما يفعله Postgres بالسياسات المتعددة — الصلاحيات لا تتغيّر.
--    الدمج فقط للجداول التي كل سياساتها permissive و TO authenticated.
--    الأسماء الجديدة: "p236 read" / "p236 insert" / "p236 update" / "p236 delete".
--    ⚠️ أيّ هجرة لاحقة تُعدّل سياسة على هذه الجداول تُعدّل "p236 <فعل>" لا الاسم القديم.
-- 3) duplicate_index: حذف الفهرس المكرَّر على notifications و reservations.
--
-- نسخة السياسات القديمة كاملةً في tests.policy_backup_236 (للرجوع).
-- =====================================================================

-- 0) نسخة احتياطية (مرة واحدة)
create table if not exists tests.policy_backup_236 (
  taken_at   timestamptz not null default now(),
  tablename  name,
  policyname name,
  permissive text,
  roles      name[],
  cmd        text,
  qual       text,
  with_check text
);
insert into tests.policy_backup_236 (tablename, policyname, permissive, roles, cmd, qual, with_check)
select tablename, policyname, permissive, roles, cmd, qual, with_check
  from pg_policies
 where schemaname = 'public'
   and not exists (select 1 from tests.policy_backup_236);

-- 1) لفّ الدوال عديمة الوسائط (غير المُرجِعة لمجموعة) بـ ( SELECT f() )
create or replace function tests.rls_wrap_236(e text) returns text
language plpgsql stable as $$
declare
  v_names text;
begin
  if e is null then return null; end if;
  select string_agg(q, '|' order by length(q) desc) into v_names
    from (
      select distinct case when n.nspname = 'auth' then 'auth\.' || p.proname else p.proname end as q
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'auth') and p.pronargs = 0 and not p.proretset and p.prokind = 'f'
      union select 'now'
    ) s;
  -- لا نلمس ما سبقه "SELECT " (ملفوف أصلاً) أو "FROM " (في موضع جدول) أو حرف/نقطة (جزء من اسم)
  return regexp_replace(e, '(?<![A-Za-z0-9_.])(?<!SELECT )(?<!FROM )(' || v_names || ')\(\)', '( SELECT \1() )', 'g');
end $$;

do $$
declare
  t name;
  r record;
  v_using text; v_check text;
  v_sel text; v_ins text; v_upd_u text; v_upd_c text; v_del text;
  n_wrapped int := 0; n_merged int := 0;
begin
  for t in select distinct tablename from pg_policies where schemaname = 'public' order by 1 loop
    if exists (select 1 from pg_policies
                where schemaname = 'public' and tablename = t
                  and (permissive <> 'PERMISSIVE' or roles <> '{authenticated}'::name[]))
       or not exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE']) c
                       where (select count(*) from pg_policies
                               where schemaname = 'public' and tablename = t and cmd in (c, 'ALL')) > 1)
    then
      -- لا دمج: لفّ فقط
      for r in select * from pg_policies where schemaname = 'public' and tablename = t loop
        v_using := tests.rls_wrap_236(r.qual);
        v_check := tests.rls_wrap_236(r.with_check);
        if v_using is distinct from r.qual or v_check is distinct from r.with_check then
          execute format('alter policy %I on public.%I', r.policyname, t)
               || case when v_using is not null then format(' using (%s)', v_using) else '' end
               || case when v_check is not null then format(' with check (%s)', v_check) else '' end;
          n_wrapped := n_wrapped + 1;
        end if;
      end loop;
    else
      -- دمج: الأقصر أولاً (فحوص initPlan الرخيصة مثل is_admin تقصر الـ OR مبكراً)
      select string_agg('(' || tests.rls_wrap_236(qual) || ')', ' OR ' order by length(qual), policyname)
        into v_sel from pg_policies where schemaname = 'public' and tablename = t and cmd in ('SELECT', 'ALL');
      select string_agg('(' || tests.rls_wrap_236(coalesce(with_check, qual)) || ')', ' OR ' order by length(coalesce(with_check, qual)), policyname)
        into v_ins from pg_policies where schemaname = 'public' and tablename = t and cmd in ('INSERT', 'ALL');
      select string_agg('(' || tests.rls_wrap_236(qual) || ')', ' OR ' order by length(qual), policyname),
             string_agg('(' || tests.rls_wrap_236(coalesce(with_check, qual)) || ')', ' OR ' order by length(coalesce(with_check, qual)), policyname)
        into v_upd_u, v_upd_c from pg_policies where schemaname = 'public' and tablename = t and cmd in ('UPDATE', 'ALL');
      select string_agg('(' || tests.rls_wrap_236(qual) || ')', ' OR ' order by length(qual), policyname)
        into v_del from pg_policies where schemaname = 'public' and tablename = t and cmd in ('DELETE', 'ALL');

      for r in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
        execute format('drop policy %I on public.%I', r.policyname, t);
      end loop;

      if v_sel is not null then
        execute format('create policy "p236 read" on public.%I for select to authenticated using (%s)', t, v_sel);
      end if;
      if v_ins is not null then
        execute format('create policy "p236 insert" on public.%I for insert to authenticated with check (%s)', t, v_ins);
      end if;
      if v_upd_u is not null then
        execute format('create policy "p236 update" on public.%I for update to authenticated using (%s) with check (%s)', t, v_upd_u, v_upd_c);
      end if;
      if v_del is not null then
        execute format('create policy "p236 delete" on public.%I for delete to authenticated using (%s)', t, v_del);
      end if;
      n_merged := n_merged + 1;
    end if;
  end loop;
  raise notice '236: wrapped % policies, merged % tables', n_wrapped, n_merged;
end $$;

drop function tests.rls_wrap_236(text);

-- 3) الفهارس المكرّرة (المتبقّي مطابق تماماً)
drop index if exists public.notifications_user_unread_idx;  -- = notifications_user_idx
drop index if exists public.idx_reservations_unit;          -- = reservations_unit_idx

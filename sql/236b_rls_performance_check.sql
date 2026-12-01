-- =====================================================================
-- 236b: فحص 236 — لقطة "كم صفاً يرى كل مستخدم في كل جدول" قبل وبعد.
-- شغّل:  select tests.rls_snapshot_236('before');   -- قبل 236
--        (طبّق 236)
--        select tests.rls_snapshot_236('after');
--        select * from tests.rls_diff_236();          -- يجب أن يكون فارغاً
-- =====================================================================

create table if not exists tests.rls_snap_236 (
  label   text,
  user_id uuid,
  tbl     name,
  n       bigint,
  err     text,
  primary key (label, user_id, tbl)
);

create or replace function tests.rls_snapshot_236(p_label text) returns int
language plpgsql as $$
declare
  u uuid; t name; v bigint; e text; k int := 0;
begin
  delete from tests.rls_snap_236 where label = p_label;
  for u in select id from public.profiles order by id loop
    for t in select c.relname from pg_class c join pg_namespace s on s.oid = c.relnamespace
              where s.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity order by 1 loop
      v := null; e := null;
      begin
        perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
        execute 'set local role authenticated';
        execute format('select count(*) from public.%I', t) into v;
        execute 'reset role';
      exception when others then
        e := sqlstate;   -- يُلغى set local role مع إلغاء الكتلة الفرعية
      end;
      insert into tests.rls_snap_236 values (p_label, u, t, v, e);
      k := k + 1;
    end loop;
  end loop;
  perform set_config('request.jwt.claims', '', true);
  return k;
end $$;

create or replace function tests.rls_diff_236()
returns table (user_id uuid, tbl name, n_before bigint, n_after bigint, err_before text, err_after text)
language sql stable as $$
  select coalesce(b.user_id, a.user_id), coalesce(b.tbl, a.tbl), b.n, a.n, b.err, a.err
    from (select * from tests.rls_snap_236 where label = 'before') b
    full join (select * from tests.rls_snap_236 where label = 'after') a
      on a.user_id = b.user_id and a.tbl = b.tbl
   where b.n is distinct from a.n or b.err is distinct from a.err;
$$;

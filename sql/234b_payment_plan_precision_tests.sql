-- ============================================================
-- تلال ERP — 234b: اختبارات دقّة النسب (24 منزلة بلا قطع صامت)
-- انسخ هذا الملف كاملاً والصقه في: Supabase ← SQL Editor ← New query ← Run
-- ثم شغّل:  select * from tests.run_payment_plan_precision();
--
-- تجربة القبول (طلب المالك 2026-11-29): 0.452380952380952381 (18 منزلة)
--   تُحفظ وتُقرأ وتُحسب كاملة، بلا تقريب إلى 12.
-- العزل كما في 232b: كل شيء يُلغى. يتطلب: 232، 232b (tests.pp_*)، 233، 234.
-- ============================================================

create or replace function tests.run_payment_plan_precision()
returns table (nr int, result text, test_name text)
language plpgsql set search_path = public as $$
declare
  log     text[] := '{}';
  admin_u uuid; proj uuid;
  p uuid; q jsonb; v numeric; txt text; cid uuid; ok_ boolean;
  acc constant text := '0.452380952380952381';
  i int := 0;
begin
  select id into admin_u from public.profiles where role = 'admin' order by created_at limit 1;
  select id into proj from public.projects order by created_at limit 1;
  if admin_u is null or proj is null then
    return query select 0, 'not ok', 'بيئة ناقصة: يلزم مدير ومشروع'::text;
    return;
  end if;

  begin
    perform set_config('request.jwt.claims', json_build_object('sub', admin_u, 'role', 'authenticated')::text, true);

    -- ================= العمود =================
    log := log || tests.pp_check(
      (select numeric_scale is null from information_schema.columns
        where table_schema = 'public' and table_name = 'payment_plan_components' and column_name = 'percentage')
      and exists (select 1 from pg_constraint where conname = 'ppc_percentage_scale'),
      'العمود numeric بلا حدّ منازل + قيد صريح scale ≤ 24');

    -- ================= القبول: الحفظ والقراءة كما أُدخلت =================
    p := tests.pp_plan(proj, 'T-دقّة', '[
      {"type":"signing","pct":13},{"type":"structure","pct":18},{"type":"handover","pct":20},
      {"type":"monthly_pre","pct":1,"count":30},{"type":"monthly_post","pct":1,"count":42}]');
    -- كما ترسلها الواجهة: نصّاً، فتصبّه القاعدة numeric بلا وسيط عشري
    update public.payment_plan_components set percentage = acc::numeric
     where plan_id = p and type_code = 'monthly_post'
    returning id into cid;
    select percentage::text into txt from public.payment_plan_components where id = cid;
    log := log || tests.pp_check(txt = acc, 'تُحفظ 0.452380952380952381 كاملة (18 منزلة، لا 12)');
    log := log || tests.pp_check(
      (select scale(percentage) from public.payment_plan_components where id = cid) = 18,
      'منازلها المحفوظة 18 بالضبط — بلا أصفار مضافة ولا قطع');

    -- محرّك الحساب يستعمل القيمة الكاملة
    select s.contribution into v from public.payment_plan_shares(p) s where s.component_id = cid;
    log := log || tests.pp_check(v = 19.000000000000000002,
      'الحصص: 0.452380952380952381 × 42 = 19.000000000000000002 بالضبط');
    -- منذ 235: انحراف 2×10⁻¹⁸ ضمن السماحية فيُقبل، ويبقى الدقيق ظاهراً للتدقيق
    log := log || tests.pp_check(tests.pp_issues(p) = ''
      and public.payment_plan_quote(p, 400000000, 0, '2027-03-15')->>'total_percentage_exact' = '100.000000000000000002',
      'التحقق يحسب بالقيمة الكاملة (100.000000000000000002) ويقبلها ضمن السماحية');

    -- خطة مجموعها 100 بالضبط بنسبة 18 منزلة: 80.999999999999999998 + 19.000000000000000002
    delete from public.payment_plan_components where plan_id = p and type_code in ('structure', 'handover', 'monthly_pre');
    update public.payment_plan_components set percentage = 80.999999999999999998
     where plan_id = p and type_code = 'signing';
    log := log || tests.pp_check(tests.pp_issues(p) = '', 'نسب بـ 18 منزلة مجموعها 100 بالضبط ⇒ خطة سليمة');

    q := public.payment_plan_quote(p, 400000000, 0, '2027-03-15');
    log := log || tests.pp_check(
      (select bool_and(r->>'percentage' = acc and jsonb_typeof(r->'percentage') = 'string')
         from jsonb_array_elements(q->'rows') r where r->>'type_code' = 'monthly_post'),
      'الحاسبة تعيد 0.452380952380952381 نصّاً كاملاً (لا رقم JSON يقطعه المتصفّح)');
    log := log || tests.pp_check(
      q->>'total_percentage' = '100' and jsonb_typeof(q->'total_percentage') = 'string',
      'مجموع الخطة «100» نصّاً');
    log := log || tests.pp_check(
      (select (r->>'exact_amount')::numeric from jsonb_array_elements(q->'rows') r
        where r->>'type_code' = 'monthly_post' and (r->>'index')::int = 1) = 1809523.809524,
      'المبلغ الدقيق من النسبة الكاملة: 400,000,000 × 0.452380952380952381٪ = 1,809,523.809524');
    log := log || tests.pp_check(
      (q->>'total_amount')::numeric = 400000000 and (q->>'remaining')::numeric = 0,
      'مجموع المبالغ = السعر والمتبقّي صفر');

    -- ================= الحدّ: يُرفض لا يُقرَّب =================
    begin
      update public.payment_plan_components set percentage = '0.4523809523809523809523809'::numeric where id = cid;
      log := log || tests.pp_check(false, '25 منزلة تُرفض صراحة (لا تُقرَّب بصمت)');
    exception when check_violation then log := log || tests.pp_check(true, '25 منزلة تُرفض صراحة (لا تُقرَّب بصمت)'); end;
    update public.payment_plan_components set percentage = '0.452380952380952380952381'::numeric where id = cid;
    log := log || tests.pp_check(
      (select percentage::text from public.payment_plan_components where id = cid) = '0.452380952380952380952381',
      '24 منزلة (الحدّ) تُحفظ كاملة');

    -- ================= الباقي تلقائياً بدقّة 30 =================
    update public.payment_plan_components set fills_remainder = true, percentage = 1 where id = cid;
    update public.payment_plan_components set percentage = 81 where plan_id = p and type_code = 'signing';
    q := public.payment_plan_quote(p, 400000000, 0, '2027-03-15');
    select r->>'percentage', r->>'percentage_exact' into txt, v
      from jsonb_array_elements(q->'rows') r where r->>'type_code' = 'monthly_post' limit 1;
    log := log || tests.pp_check(txt = acc, 'الباقي 19 ÷ 42 يُعرض بـ 18 منزلة: 0.452380952380952381');
    log := log || tests.pp_check(
      (select r->>'percentage_exact' from jsonb_array_elements(q->'rows') r
        where r->>'type_code' = 'monthly_post' limit 1) = '0.452380952380952380952381',
      'والدقيقة بـ 24 منزلة في percentage_exact');
    log := log || tests.pp_check(q->>'total_percentage' = '100'
      and (select t->>'percentage' from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'monthly_post') = '19',
      'المجموع 100 والشهري 19 بالضبط');

    -- لا أصفار زائدة في التمثيل
    log := log || tests.pp_check(
      (select percentage::text from public.payment_plan_components where plan_id = p and type_code = 'signing') = '81',
      'لا أصفار زائدة: 81 تُحفظ «81»');

    raise exception using errcode = 'RLBCK', message = 'تم';
  exception
    when sqlstate 'RLBCK' then null;
    when others then
      get stacked diagnostics txt = pg_exception_context;
      log := log || ('not ok - تعذّر إكمال اختبارات الدقّة: ' || sqlerrm || ' @ ' || left(txt, 300));
  end;

  perform set_config('request.jwt.claims', '', true);

  foreach txt in array log loop
    i := i + 1;
    return query select i, case when txt like 'ok - %' then 'ok' else 'not ok' end,
                        regexp_replace(txt, '^(not )?ok - ', '');
  end loop;
end $$;

comment on function tests.run_payment_plan_precision() is
  'اختبارات دقّة النسب (234b): 0.452380952380952381 تُحفظ وتُقرأ وتُحسب كاملة، 25 منزلة تُرفض، الحاسبة تعيد النسب نصوصاً. يُلغي أثره.';

revoke all on function tests.run_payment_plan_precision() from public;
grant execute on function tests.run_payment_plan_precision() to service_role;

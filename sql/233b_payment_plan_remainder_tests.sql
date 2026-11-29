-- ============================================================
-- تلال ERP — 233b: اختبارات «الباقي تلقائياً» ودقّة النسب
-- انسخ هذا الملف كاملاً والصقه في: Supabase ← SQL Editor ← New query ← Run
-- ثم شغّل:  select * from tests.run_payment_plan_remainder();
--
-- تجربة القبول (طلب المالك 2026-11-29):
--   بقية الدفعات 13 + 18 + 20 + 1×30 = 81٪، والشهري بعد الاستلام 42 قسطاً
--   ⇒ نسبة القسط 0.45238095238٪، ومجموعه 19٪، والخطة 100٪ بالضبط.
--
-- العزل كما في 232b: كل شيء يُلغى في النهاية. يتطلب: 232، 232b (tests.pp_*)، 233.
-- ============================================================

create or replace function tests.run_payment_plan_remainder()
returns table (nr int, result text, test_name text)
language plpgsql set search_path = public as $$
declare
  log     text[] := '{}';
  admin_u uuid; proj uuid;
  p uuid; q jsonb; v numeric; v2 numeric; n int; txt text; ok_ boolean; cid uuid;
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

    -- ================= المصدر: الطريقة القديمة ما زالت تُرفض =================
    p := tests.pp_plan(proj, 'T-قديمة 0.4524', '[
      {"type":"signing","pct":13},{"type":"structure","pct":18},{"type":"handover","pct":20},
      {"type":"monthly_pre","pct":1,"count":30},{"type":"monthly_post","pct":0.4524,"count":42}]');
    log := log || tests.pp_check(tests.pp_issues(p) like '%100.0008٪%',
      'نسبة مقرّبة يدوياً (0.4524 × 42) تُرفض: المجموع 100.0008٪ — لا تُخفى');

    -- الدقّة: 12 منزلة تُحفظ كما أُدخلت (كانت تُقطع إلى 4)
    update public.payment_plan_components set percentage = 0.452380952381
     where plan_id = p and type_code = 'monthly_post';
    select percentage into v from public.payment_plan_components where plan_id = p and type_code = 'monthly_post';
    log := log || tests.pp_check(v = 0.452380952381, 'الدقّة: 0.452380952381 تُحفظ بـ 12 منزلة بلا قطع');
    -- منذ 235: انحراف 2×10⁻¹² ضمن السماحية (10⁻⁹) فتُقبل، والدقيق محفوظ للتدقيق
    log := log || tests.pp_check(tests.pp_issues(p) = ''
      and public.payment_plan_quote(p, 400000000, 0, '2027-03-15')->>'total_percentage_exact' = '100.000000000002',
      'بـ 12 منزلة: × 42 = 19.000000000002 — مقبولة ضمن السماحية والدقيق محفوظ');

    -- ================= القبول: الباقي تلقائياً =================
    update public.payment_plan_components set fills_remainder = true, percentage = 1
     where plan_id = p and type_code = 'monthly_post'
    returning id into cid;
    log := log || tests.pp_check(tests.pp_issues(p) = '', 'الباقي تلقائياً: الخطة بلا أخطاء');

    select s.contribution, s.unit_pct into v, v2 from public.payment_plan_shares(p) s where s.component_id = cid;
    log := log || tests.pp_check(v = 19, 'حصّة الشهري بعد الاستلام = 100 − 81 = 19٪ بالضبط');
    log := log || tests.pp_check(round(v2, 11) = 0.45238095238 and v2 > 0.452380952380952 and v2 < 0.452380952380953,
      'نسبة القسط = 19 ÷ 42 = 0.45238095238… بالدقّة الكاملة');
    log := log || tests.pp_check((select sum(contribution) from public.payment_plan_shares(p)) = 100,
      'مجموع الحصص = 100 بالضبط (لا 99.99999999996 ولا 100.0008)');
    log := log || tests.pp_check(
      (select percentage from public.payment_plan_components where id = cid) = 1,
      'percentage المخزَّن لدفعة الباقي لا يدخل الحساب');

    q := public.payment_plan_quote(p, 400000000, 0, '2027-03-15');
    log := log || tests.pp_check((q->>'total_percentage')::numeric = 100 and q->>'total_percentage' = '100',
      'الحاسبة: مجموع الخطة «100» بلا كسور');
    select (t->>'percentage')::numeric, (t->>'count')::int, (t->>'amount')::numeric into v, n, v2
      from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'monthly_post';
    log := log || tests.pp_check(v = 19 and n = 42, 'الملخّص: الشهري بعد الاستلام 42 قسطاً = 19٪');
    log := log || tests.pp_check(
      (select bool_and(round((r->>'percentage')::numeric, 11) = 0.45238095238) from jsonb_array_elements(q->'rows') r
        where r->>'type_code' = 'monthly_post'),
      'كل قسط يعرض 0.45238095238…٪ (11 منزلة في 233، 18 بعد 234)');
    log := log || tests.pp_check(
      (q->>'total_amount')::numeric = 400000000 and (q->>'remaining')::numeric = 0,
      'مجموع المبالغ = السعر (400,000,000) والمتبقّي صفر');
    -- 400,000,000 × 19٪ = 76,000,000 ÷ 42 = 1,809,523.809… ⇒ 1,810,000 مقرّباً،
    -- وآخر قسط في الخطة (هو آخر الشهري) يحمل الفرق: 76,000,000 − 41 × 1,810,000 = 1,790,000
    log := log || tests.pp_check(
      (select count(*) from jsonb_array_elements(q->'rows') r
        where r->>'type_code' = 'monthly_post' and (r->>'amount')::numeric = 1810000) = 41
      and (select (r->>'amount')::numeric from jsonb_array_elements(q->'rows') r
            where r->>'type_code' = 'monthly_post' and (r->>'index')::int = 42) = 1790000
      and v2 = 76000000,
      'التقريب بالدينار: 41 × 1,810,000 + آخر قسط 1,790,000 = 76,000,000');
    log := log || tests.pp_check(
      (select (r->>'exact_amount')::numeric from jsonb_array_elements(q->'rows') r
        where r->>'type_code' = 'monthly_post' and (r->>'index')::int = 1) = 1809523.809524,
      'المبلغ الدقيق قبل التقريب من الحصّة: 1,809,523.809524');
    log := log || tests.pp_check(
      (select (r->>'rounding_diff')::numeric from jsonb_array_elements(q->'rows') r
        where r->>'type_code' = 'monthly_post' and (r->>'index')::int = 42) = round(1790000 - 76000000.0 / 42, 6)
      and (q->>'rounding_adjustment')::numeric = 0,
      'فرق التقريب موثّق على آخر قسط (rounding_diff)، والفرق الكلي صفر');

    -- بقية الدفعات لم تتغيّر
    log := log || tests.pp_check(
      (select string_agg(type_code || '=' || trim_scale(percentage) || 'x' || installment_count, ',' order by sequence)
         from public.payment_plan_components where plan_id = p and not fills_remainder)
      = 'signing=13x1,structure=18x1,handover=20x1,monthly_pre=1x30',
      'نِسب بقية الدفعات وأعدادها لم تُمسّ');

    -- يتبع تغيّر بقية الدفعات
    update public.payment_plan_components set percentage = 15 where plan_id = p and type_code = 'signing';
    select s.contribution into v from public.payment_plan_shares(p) s where s.component_id = cid;
    log := log || tests.pp_check(v = 17 and tests.pp_issues(p) = '', 'توقيع 15٪ ⇒ الباقي 17٪ تلقائياً والخطة سليمة');

    -- ================= الحدود =================
    update public.payment_plan_components set percentage = 51 where plan_id = p and type_code = 'handover';
    log := log || tests.pp_check(tests.pp_issues(p) like '%لا يبقى لهذه الدفعة شيء%',
      'بقية الدفعات ≥ 100٪ ⇒ الباقي صفر أو سالب مرفوض');
    begin
      update public.payment_plan_components set fills_remainder = true where plan_id = p and type_code = 'monthly_pre';
      log := log || tests.pp_check(false, 'دفعة «باقي» واحدة لكل خطة');
    exception when others then log := log || tests.pp_check(true, 'دفعة «باقي» واحدة لكل خطة'); end;

    update public.payment_plan_components set percentage = 20 where plan_id = p and type_code = 'handover';
    update public.payment_plan_components set enabled = false where id = cid;
    log := log || tests.pp_check(tests.pp_issues(p) like '%83٪%',
      'دفعة الباقي المعطّلة لا تُحسب: المجموع 83٪ مرفوض');
    update public.payment_plan_components set enabled = true where id = cid;

    -- ================= الدورة: تُعتمد وتُقفل =================
    perform public.payment_plan_transition(p, 'بانتظار الاعتماد');
    perform public.payment_plan_transition(p, 'معتمدة');
    log := log || tests.pp_check((select status from public.payment_plans where id = p) = 'معتمدة',
      'خطة فيها «الباقي تلقائياً» تُعتمد');
    begin
      update public.payment_plan_components set fills_remainder = false where id = cid;
      log := log || tests.pp_check(false, 'علَم الباقي في خطة معتمدة لا يُعدَّل');
    exception when others then log := log || tests.pp_check(true, 'علَم الباقي في خطة معتمدة لا يُعدَّل'); end;

    raise exception using errcode = 'RLBCK', message = 'تم';
  exception
    when sqlstate 'RLBCK' then null;
    when others then
      get stacked diagnostics txt = pg_exception_context;
      log := log || ('not ok - تعذّر إكمال اختبارات الباقي: ' || sqlerrm || ' @ ' || left(txt, 300));
  end;

  perform set_config('request.jwt.claims', '', true);

  foreach txt in array log loop
    i := i + 1;
    return query select i, case when txt like 'ok - %' then 'ok' else 'not ok' end,
                        regexp_replace(txt, '^(not )?ok - ', '');
  end loop;
end $$;

comment on function tests.run_payment_plan_remainder() is
  'اختبارات «الباقي تلقائياً» ودقّة النسب (233b): تجربة القبول 81٪ + 19٪ ÷ 42، التقريب بالدينار، الحدود، الدورة. يُلغي أثره.';

revoke all on function tests.run_payment_plan_remainder() from public;
grant execute on function tests.run_payment_plan_remainder() to service_role;

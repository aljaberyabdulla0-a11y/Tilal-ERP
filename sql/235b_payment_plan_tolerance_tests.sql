-- ============================================================
-- تلال ERP — 235b: اختبارات السماحية الموحّدة وتوزيع المبالغ لكل مجموعة
-- انسخ هذا الملف كاملاً والصقه في: Supabase ← SQL Editor ← New query ← Run
-- ثم شغّل:  select * from tests.run_payment_plan_tolerance();
--
-- الاختبارات الإلزامية (طلب المالك 2026-11-29):
--   13 + 18 + 20 + 1×30 + 0.4523809523809524×42 ⇒ 100٪
--   19٪/42، 7٪/36، 11٪/24، نسب بـ 18 منزلة، أسعار بمئات الملايين، فرق آخر قسط.
--   والبرهان: مجموع المبالغ = السعر التعاقدي تماماً لكل سعر مختبَر.
-- العزل كما في 232b: كل شيء يُلغى. يتطلب: 232–235، 232b (tests.pp_*).
-- ============================================================

-- لكل خطة وسعر: مجموع المبالغ = السعر، ولكل مجموعة مجموع أقساطها = المخصَّص لها
-- (من الملخّص)، وكل مبلغ − دقيقه = فرقه المسجَّل، ولا قسط صفر أو سالب
create or replace function tests.pp_amounts_ok(q jsonb)
returns boolean language sql immutable as $$
  select (q->>'total_amount')::numeric = (q->>'contract_price')::numeric
     and (q->>'remaining')::numeric = 0
     and not exists (select 1 from jsonb_array_elements(q->'rows') r where (r->>'amount')::numeric <= 0)
     and not exists (select 1 from jsonb_array_elements(q->'rows') r
                      where round((r->>'amount')::numeric - (r->>'exact_amount')::numeric, 6)
                            <> (r->>'rounding_diff')::numeric)
     and not exists (
       select 1 from jsonb_array_elements(q->'totals') t
        where (t->>'amount')::numeric <>
              (select sum((r->>'amount')::numeric) from jsonb_array_elements(q->'rows') r
                where r->>'type_code' = t->>'type_code'))
     and (select sum((t->>'amount')::numeric) from jsonb_array_elements(q->'totals') t)
         = (q->>'contract_price')::numeric;
$$;

create or replace function tests.run_payment_plan_tolerance()
returns table (nr int, result text, test_name text)
language plpgsql set search_path = public as $$
declare
  log     text[] := '{}';
  admin_u uuid; proj uuid;
  p uuid; q jsonb; v numeric; txt text; ok_ boolean; price numeric;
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

    log := log || tests.pp_check(public.payment_plan_pct_tolerance() = 0.000000001,
      'السماحية الموحّدة 10⁻⁹ نقطة مئوية (مصدر واحد)');

    -- ================= الاختبار الإلزامي =================
    p := tests.pp_plan(proj, 'T-إلزامي', '[
      {"type":"signing","pct":13},{"type":"structure","pct":18},{"type":"handover","pct":20},
      {"type":"monthly_pre","pct":1,"count":30},{"type":"monthly_post","pct":"0.4523809523809524","count":42}]');
    log := log || tests.pp_check(tests.pp_issues(p) = '',
      '13 + 18 + 20 + 1×30 + 0.4523809523809524×42 ⇒ مقبولة (انحراف 8×10⁻¹⁶ ضمن السماحية)');
    log := log || tests.pp_check(
      (select percentage::text from public.payment_plan_components where plan_id = p and type_code = 'monthly_post')
        = '0.4523809523809524',
      'المدخل الأصلي محفوظ كما هو — لا يُكتب فوقه');
    q := public.payment_plan_quote(p, 400000000, 0, '2027-03-15');
    log := log || tests.pp_check(q->>'total_percentage' = '100'
      and q->>'total_percentage_exact' = '100.0000000000000008',
      'العرض «100٪» والدقيق 100.0000000000000008 محفوظ للتدقيق');
    log := log || tests.pp_check(
      (select t->>'percentage' from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'monthly_post') = '19'
      and (select t->>'percentage_exact' from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'monthly_post')
          = '19.0000000000000008',
      'الشهري بعد الاستلام يُعرض «19٪» لا 19.0000000000000008٪');
    log := log || tests.pp_check(tests.pp_amounts_ok(q),
      'الإلزامي على 400,000,000: مجموع المبالغ = السعر، وكل مجموعة = مخصَّصها، وكل فرق مسجَّل');

    -- أسعار بمئات الملايين — البرهان على مجموعة أسعار
    ok_ := true;
    foreach price in array array[100000000, 250000000, 437654321, 650000000, 875250000, 999999999, 123456789.5]::numeric[] loop
      q := public.payment_plan_quote(p, price, 0, '2027-03-15');
      ok_ := ok_ and tests.pp_amounts_ok(q);
    end loop;
    log := log || tests.pp_check(ok_,
      'سبعة أسعار (100م … 999,999,999 و 123,456,789.5): مجموع المبالغ = السعر التعاقدي تماماً في كلّها');

    q := public.payment_plan_quote(p, 437654321, 0, '2027-03-15');
    log := log || tests.pp_check(
      abs((q->>'rounding_adjustment')::numeric) < 0.000001,
      'الفرق الكلي بين السعر ومجموع الدقيق = السعر × 8×10⁻¹⁸ (يظهر 0) — مفسَّر بالسماحية');

    -- ================= النسب الدورية =================
    -- 7٪ على 36: 0.1944444444444444 × 36 = 6.9999999999999984
    p := tests.pp_plan(proj, 'T-7/36', '[{"type":"signing","pct":93},{"type":"monthly_pre","pct":"0.1944444444444444","count":36}]');
    log := log || tests.pp_check(tests.pp_issues(p) = '', '7٪ على 36 قسطاً (16 منزلة) مقبولة');
    q := public.payment_plan_quote(p, 650000000, 0, '2027-01-10');
    -- توقيع: 604,500,000. الشهري (آخر مجموعة) = 650,000,000 − 604,500,000 = 45,500,000
    -- قسطه الدقيق 1,263,888.888… ⇒ 1,264,000 × 35 = 44,240,000، وآخره 45,500,000 − 44,240,000 = 1,260,000
    log := log || tests.pp_check(
      (select t->>'amount' from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'monthly_pre') = '45500000'
      and (select count(*) from jsonb_array_elements(q->'rows') r
            where r->>'type_code' = 'monthly_pre' and r->>'amount' = '1264000') = 35
      and (select r->>'amount' from jsonb_array_elements(q->'rows') r
            where r->>'type_code' = 'monthly_pre' and (r->>'index')::int = 36) = '1260000'
      and tests.pp_amounts_ok(q),
      '7٪/36 على 650م: 35 × 1,264,000 + آخر قسط 1,260,000 = 45,500,000');
    log := log || tests.pp_check(
      (select (r->>'rounding_diff')::numeric from jsonb_array_elements(q->'rows') r
        where r->>'type_code' = 'monthly_pre' and (r->>'index')::int = 36)
        = round(1260000 - 650000000 * 6.9999999999999984 / 100 / 36, 6),
      'فرق تقريب المجموعة مسجَّل على آخر قسط فيها (rounding_diff)');

    -- 11٪ على 24 بعد الاستلام
    p := tests.pp_plan(proj, 'T-11/24', '[{"type":"structure","pct":89},{"type":"monthly_post","pct":"0.4583333333333333","count":24}]');
    log := log || tests.pp_check(tests.pp_issues(p) = '', '11٪ على 24 قسطاً (16 منزلة) مقبولة');
    q := public.payment_plan_quote(p, 875250000, 0, '2027-01-10');
    log := log || tests.pp_check(tests.pp_amounts_ok(q)
      and (select t->>'percentage' from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'monthly_post') = '11',
      '11٪/24 على 875,250,000: الملخّص «11٪» والمبالغ = السعر');

    -- 19٪ على 42 بالباقي تلقائياً (دقيق لا يحتاج سماحية)
    p := tests.pp_plan(proj, 'T-19/42 باقي', '[
      {"type":"signing","pct":13},{"type":"structure","pct":18},{"type":"handover","pct":20},
      {"type":"monthly_pre","pct":1,"count":30},{"type":"monthly_post","pct":1,"count":42}]');
    update public.payment_plan_components set fills_remainder = true where plan_id = p and type_code = 'monthly_post';
    q := public.payment_plan_quote(p, 400000000, 0, '2027-03-15');
    log := log || tests.pp_check(tests.pp_issues(p) = '' and q->>'total_percentage_exact' = '100' and tests.pp_amounts_ok(q),
      '19٪/42 بالباقي تلقائياً: 100 بالضبط بلا سماحية، والمبالغ = السعر');

    -- 18 منزلة
    p := tests.pp_plan(proj, 'T-18 منزلة', '[{"type":"signing","pct":89},{"type":"monthly_pre","pct":"0.458333333333333333","count":24}]');
    q := public.payment_plan_quote(p, 999999999, 0, '2027-01-10');
    log := log || tests.pp_check(tests.pp_issues(p) = '' and q->>'total_percentage' = '100'
      and q->>'total_percentage_exact' = '99.999999999999999992' and tests.pp_amounts_ok(q),
      '0.458333333333333333 × 24 (18 منزلة) ⇒ «100٪»، والمبالغ = 999,999,999');

    -- ================= الأخطاء الحقيقية لا تُخفى =================
    p := tests.pp_plan(proj, 'T-خطأ 4 منازل', '[
      {"type":"signing","pct":13},{"type":"structure","pct":18},{"type":"handover","pct":20},
      {"type":"monthly_pre","pct":1,"count":30},{"type":"monthly_post","pct":0.4524,"count":42}]');
    log := log || tests.pp_check(tests.pp_issues(p) like '%100.0008٪%',
      '0.4524 × 42 ⇒ 100.0008٪ مرفوضة (خطأ حقيقي = 3,200 د.ع على 400م)');
    update public.payment_plan_components set percentage = 0.45238 where plan_id = p and type_code = 'monthly_post';
    log := log || tests.pp_check(tests.pp_issues(p) like '%99.99996٪%', '0.45238 × 42 ⇒ 99.99996٪ مرفوضة');
    begin
      perform public.payment_plan_transition(p, 'بانتظار الاعتماد');
      log := log || tests.pp_check(false, 'الخطة الخاطئة لا تُرسل للاعتماد');
    exception when others then log := log || tests.pp_check(true, 'الخطة الخاطئة لا تُرسل للاعتماد'); end;

    -- ================= حدّ السماحية =================
    p := tests.pp_plan(proj, 'T-حدّ مقبول', '[{"type":"signing","pct":"50.0000000005"},{"type":"handover","pct":"50.0000000005"}]');
    log := log || tests.pp_check(tests.pp_issues(p) = '', 'انحراف 10⁻⁹ بالضبط (الحدّ) مقبول');
    p := tests.pp_plan(proj, 'T-حدّ مرفوض', '[{"type":"signing","pct":"50.00000000051"},{"type":"handover","pct":"50.00000000051"}]');
    log := log || tests.pp_check(tests.pp_issues(p) like '%100.00000000102٪%', 'انحراف 1.02×10⁻⁹ مرفوض ويُعرض رقمه الدقيق');

    -- ================= مجموعات بتقريب: كل مجموعة تحمل فرقها =================
    p := tests.pp_plan(proj, 'T-مجموعات', '[
      {"type":"signing","pct":10},{"type":"annual","pct":"3.3333333333333333","count":3},
      {"type":"monthly_pre","pct":"0.4166666666666667","count":24},{"type":"handover","pct":70}]');
    q := public.payment_plan_quote(p, 437654321, 0, '2027-01-10');
    log := log || tests.pp_check(tests.pp_issues(p) = '' and tests.pp_amounts_ok(q),
      'أربع مجموعات بنسب دورية على 437,654,321: كل مجموعة = مخصَّصها والمجموع = السعر');
    log := log || tests.pp_check(
      (select bool_and((t->>'amount')::numeric % 1000 = 0) from jsonb_array_elements(q->'totals') t
        where t->>'type_code' <> 'handover')
      and (select (t->>'amount')::numeric from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'handover')
          = 437654321 - (select sum((t->>'amount')::numeric) from jsonb_array_elements(q->'totals') t where t->>'type_code' <> 'handover'),
      'المخصَّص لكل مجموعة مقرّب لأقرب 1,000، وآخر مجموعة تأخذ باقي السعر (بكسوره)');

    raise exception using errcode = 'RLBCK', message = 'تم';
  exception
    when sqlstate 'RLBCK' then null;
    when others then
      get stacked diagnostics txt = pg_exception_context;
      log := log || ('not ok - تعذّر إكمال اختبارات السماحية: ' || sqlerrm || ' @ ' || left(txt, 300));
  end;

  perform set_config('request.jwt.claims', '', true);

  foreach txt in array log loop
    i := i + 1;
    return query select i, case when txt like 'ok - %' then 'ok' else 'not ok' end,
                        regexp_replace(txt, '^(not )?ok - ', '');
  end loop;
end $$;

comment on function tests.run_payment_plan_tolerance() is
  'اختبارات السماحية الموحّدة وتوزيع المبالغ لكل مجموعة (235b): الإلزامي، 19/42، 7/36، 11/24، 18 منزلة، أسعار بمئات الملايين، الأخطاء الحقيقية، حدّ السماحية. يُلغي أثره.';

revoke all on function tests.run_payment_plan_tolerance() from public;
revoke all on function tests.pp_amounts_ok(jsonb) from public;
grant execute on function tests.run_payment_plan_tolerance() to service_role;

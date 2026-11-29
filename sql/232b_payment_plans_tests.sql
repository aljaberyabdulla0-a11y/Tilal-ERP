-- ============================================================
-- تلال ERP — 232b: اختبارات خطط الدفع وحاسبة الأقساط
-- انسخ هذا الملف كاملاً والصقه في: Supabase ← SQL Editor ← New query ← Run
-- ثم شغّل:  select * from tests.run_payment_plans();
--
-- ===== العزل =====
-- كل شيء داخل معاملة فرعية تُلغى في النهاية (نمط 115/226b): الخطط
-- التجريبية تُنشأ على مشروع قائم ثم تختفي. لا يترك بيانات.
--
-- ===== ما يُختبر =====
--   الحساب     دفعة 100٪، مثال الطلب (76٪ مرفوض)، الخطة المصحّحة، القسط
--              الشهري 0.5٪ × 24 = 48 مليوناً، نسب عشرية، سعر كبير، سعر بكسور،
--              الخصم، فرق التقريب على آخر قسط، المجموع = السعر دائماً
--   التواريخ   توقيع العقد، الذكرى السنوية، 29 فبراير والسنوات الكبيسة، نهاية
--              الشهر، قبل/بعد الاستلام، الاستلام غير المحدد، الهيكل
--   التحقق     عدد لدفعة مفردة، تكرار بلا فاصل، تاريخ ثابت بلا تاريخ، شرط
--              استحقاق غير مسموح، نسبة سالبة، الهيكل بعد الاستلام، أقساط قبل
--              الاستلام تتجاوزه
--   الدورة     إرسال/اعتماد/إيقاف/أرشفة، لا اعتماد لخطة خاطئة، المعتمدة مقفلة،
--              الحالة لا تتغيّر بالتحديث المباشر، افتراضية واحدة للمشروع
--   الصلاحيات  الموظف لا يكتب ولا يرى المسودّة ولا يعتمد؛ يرى المعتمدة كما
--              يرى المشروع؛ الموقوفة تختفي عنه؛ المعتمدة يوماً لا تُحذف
--   التدقيق    كل تغيير في audit_log
--
-- security invoker عمداً (set local role ممنوع داخل definer).
-- يتطلب: 232. آمن لإعادة التشغيل.
-- ============================================================

create schema if not exists tests;

create or replace function tests.pp_check(p_ok boolean, p_name text)
returns text language sql immutable as $$
  select case when coalesce(p_ok, false) then 'ok - ' else 'not ok - ' end || p_name;
$$;

-- خطة بعناصرها من jsonb: [{type, pct, count, interval, anchor, offset, start}]
create or replace function tests.pp_plan(p_project uuid, p_name text, p_components jsonb, p_extra jsonb default '{}')
returns uuid language plpgsql as $$
declare v uuid; e jsonb; s int := 0;
begin
  insert into public.payment_plans (project_id, name, rounding_unit,
                                    structure_after_months, structure_date,
                                    handover_after_months, handover_date)
  values (p_project, p_name,
          coalesce((p_extra->>'rounding_unit')::numeric, 1000),
          (p_extra->>'structure_after_months')::int, (p_extra->>'structure_date')::date,
          (p_extra->>'handover_after_months')::int,  (p_extra->>'handover_date')::date)
  returning id into v;

  for e in select * from jsonb_array_elements(p_components) loop
    s := s + 1;
    insert into public.payment_plan_components
      (plan_id, type_code, sequence, percentage, installment_count, interval_months, anchor, offset_months, start_date)
    select v, e->>'type', s, (e->>'pct')::numeric,
           coalesce((e->>'count')::int, 1),
           coalesce((e->>'interval')::int, t.default_interval_months),
           coalesce(e->>'anchor', t.default_anchor),
           coalesce((e->>'offset')::int, t.default_offset_months),
           (e->>'start')::date
      from public.payment_component_types t where t.code = e->>'type';
  end loop;
  return v;
end $$;

create or replace function tests.pp_issues(p_plan uuid)
returns text language sql stable as $$
  select coalesce(string_agg(message, ' | '), '') from public.payment_plan_issues(p_plan);
$$;

create or replace function tests.pp_dues(q jsonb)
returns text language sql immutable as $$
  select coalesce(string_agg(r->>'due_date', ',' order by (r->>'nr')::int), '')
    from jsonb_array_elements(q->'rows') r;
$$;

create or replace function tests.pp_amounts(q jsonb)
returns text language sql immutable as $$
  select coalesce(string_agg(r->>'amount', ',' order by (r->>'nr')::int), '')
    from jsonb_array_elements(q->'rows') r;
$$;

create or replace function tests.run_payment_plans()
returns table (nr int, result text, test_name text)
language plpgsql set search_path = public as $$
declare
  log     text[] := '{}';
  admin_u uuid; plain_u uuid; proj uuid;
  p uuid; p2 uuid; q jsonb; v numeric; n int; txt text; ok_ boolean; seen boolean; pvis boolean;
  i int := 0;
begin
  select id into admin_u from public.profiles where role = 'admin' order by created_at limit 1;
  select pr.id into plain_u from public.profiles pr
   where pr.role = 'employee'
   order by pr.created_at limit 1;
  select id into proj from public.projects order by created_at limit 1;

  if admin_u is null or plain_u is null or proj is null then
    return query select 0, 'not ok', 'بيئة ناقصة: يلزم مدير وموظف ومشروع'::text;
    return;
  end if;

  begin
    perform set_config('request.jwt.claims', json_build_object('sub', admin_u, 'role', 'authenticated')::text, true);

    -- ================= الحساب =================
    p := tests.pp_plan(proj, 'T-نقد', '[{"type":"signing","pct":100}]');
    q := public.payment_plan_quote(p, 400000000, 0, '2027-03-15');
    log := log || tests.pp_check(
      jsonb_array_length(q->'rows') = 1 and (q->'rows'->0->>'amount')::numeric = 400000000
      and q->'rows'->0->>'due_date' = '2027-03-15' and (q->>'remaining')::numeric = 0,
      'دفعة واحدة 100٪ = السعر كاملاً بتاريخ توقيع العقد');

    -- مثال الطلب كما كُتب: 10+10+5×2+0.5×24+10+1×24 = 76٪
    p := tests.pp_plan(proj, 'T-مثال الطلب', '[
      {"type":"signing","pct":10},{"type":"structure","pct":10},
      {"type":"annual","pct":5,"count":2},{"type":"monthly_pre","pct":0.5,"count":24},
      {"type":"handover","pct":10},{"type":"monthly_post","pct":1,"count":24}]');
    log := log || tests.pp_check(tests.pp_issues(p) like '%76٪%',
      'مثال الطلب يُرفض: مجموع النسبة × العدد 76٪ لا 100٪');
    q := public.payment_plan_quote(p, 400000000, 0, '2027-03-15');
    log := log || tests.pp_check(jsonb_array_length(q->'rows') = 0 and jsonb_array_length(q->'issues') > 0,
      'خطة لا تساوي 100٪ لا تُحتسب — أخطاء بلا جدول');
    begin
      perform public.payment_plan_transition(p, 'بانتظار الاعتماد');
      log := log || tests.pp_check(false, 'خطة 76٪ لا تُرسل للاعتماد');
    exception when others then log := log || tests.pp_check(sqlerrm like '%76٪%', 'خطة 76٪ لا تُرسل للاعتماد'); end;

    -- المصحّحة: بعد الاستلام 2٪ × 24 = 48٪ → 100٪
    p := tests.pp_plan(proj, 'T-مصحّحة', '[
      {"type":"signing","pct":10},{"type":"structure","pct":10},
      {"type":"annual","pct":5,"count":2},{"type":"monthly_pre","pct":0.5,"count":24},
      {"type":"handover","pct":10},{"type":"monthly_post","pct":2,"count":24}]',
      '{"structure_after_months":12,"handover_after_months":30}');
    log := log || tests.pp_check(tests.pp_issues(p) = '', 'الخطة المصحّحة (48٪ بعد الاستلام) بلا أخطاء');
    q := public.payment_plan_quote(p, 400000000, 0, '2027-03-15');
    log := log || tests.pp_check(
      (q->>'installments_count')::int = 53 and (q->>'total_amount')::numeric = 400000000
      and (q->>'total_percentage')::numeric = 100,
      'المصحّحة: 53 قسطاً ومجموعها = السعر و100٪');
    select (t->>'amount')::numeric, (t->>'count')::int into v, n
      from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'monthly_pre';
    log := log || tests.pp_check(v = 48000000 and n = 24,
      'الشهري 0.5٪ من 400 مليون = 2,000,000 × 24 = 48,000,000 (لا تُقسم النسبة على الأشهر)');
    log := log || tests.pp_check(
      (select bool_and((r->>'amount')::numeric = 2000000) from jsonb_array_elements(q->'rows') r
        where r->>'type_code' = 'monthly_pre'),
      'كل قسط شهري قبل الاستلام = 2,000,000');
    select (t->>'amount')::numeric into v from jsonb_array_elements(q->'totals') t where t->>'type_code' = 'annual';
    log := log || tests.pp_check(v = 40000000, 'السنوي 5٪ × 2 = 40,000,000');

    -- نسب عشرية + فرق التقريب
    p := tests.pp_plan(proj, 'T-عشرية', '[
      {"type":"signing","pct":33.3333},{"type":"monthly_pre","pct":33.3333,"count":1},
      {"type":"handover","pct":33.3334}]');
    q := public.payment_plan_quote(p, 100000000, 0, '2027-01-10');
    log := log || tests.pp_check(tests.pp_amounts(q) = '33333000,33333000,33334000'
      and (q->>'total_amount')::numeric = 100000000,
      'نسب عشرية: كل قسط مقرّب لأقرب 1,000 والمجموع = السعر');
    log := log || tests.pp_check((q->'rows'->0->>'exact_amount')::numeric = 33333300,
      'القيمة الدقيقة قبل التقريب محفوظة (33,333,300)');

    p := tests.pp_plan(proj, 'T-تقريب', '[{"type":"monthly_pre","pct":10,"count":3},{"type":"signing","pct":70}]');
    q := public.payment_plan_quote(p, 123456789, 0, '2027-01-10');
    -- منذ 235: لكل مجموعة مخصَّص مقرّب وآخر قسط فيها يحمل فرقها، وآخر مجموعة تأخذ باقي السعر.
    -- الشهري 10٪×3: دقيقه 37,037,036.7 ⇒ مخصَّصه 37,037,000 = 12,346,000 + 12,346,000 + 12,345,000
    -- التوقيع (آخر مجموعة) = 123,456,789 − 37,037,000 = 86,419,789
    log := log || tests.pp_check(
      (q->>'total_amount')::numeric = 123456789
      and (q->'rows'->2->>'amount')::numeric = 12345000
      and (q->'rows'->3->>'amount')::numeric = 86419789
      and (q->'rows'->3->>'rounding_diff')::numeric = 36.7
      and (q->>'rounding_adjustment')::numeric = 0,
      'فرق تقريب كل مجموعة على آخر قسط فيها، وآخر مجموعة تأخذ باقي السعر، والمجموع = السعر بالضبط');

    q := public.payment_plan_quote(p, 999999999999, 0, '2027-01-10');
    log := log || tests.pp_check((q->>'total_amount')::numeric = 999999999999 and (q->>'remaining')::numeric = 0,
      'سعر كبير (999,999,999,999) بلا فقد دقّة');
    q := public.payment_plan_quote(p, 400000500.75, 0, '2027-01-10');
    log := log || tests.pp_check((q->>'total_amount')::numeric = 400000500.75,
      'سعر بكسور: المجموع = السعر حتى الفلس');

    q := public.payment_plan_quote(p, 400000000, 20000000, '2027-01-10');
    log := log || tests.pp_check((q->>'contract_price')::numeric = 380000000
      and (q->>'total_amount')::numeric = 380000000
      and (q->'rows'->0->>'amount')::numeric = 38000000,
      'الخصم: السعر التعاقدي = الأساسي − الخصم، والأقساط منه');

    begin
      perform public.payment_plan_quote(p, null, 0, null);
      log := log || tests.pp_check(false, 'لا حساب بلا سعر');
    exception when others then log := log || tests.pp_check(true, 'لا حساب بلا سعر'); end;
    begin
      perform public.payment_plan_quote(p, 1000000, 1000000, null);
      log := log || tests.pp_check(false, 'خصم يساوي السعر مرفوض');
    exception when others then log := log || tests.pp_check(true, 'خصم يساوي السعر مرفوض'); end;
    begin
      perform public.payment_plan_quote(p, 1000000, -5, null);
      log := log || tests.pp_check(false, 'خصم سالب مرفوض');
    exception when others then log := log || tests.pp_check(true, 'خصم سالب مرفوض'); end;

    -- ================= التواريخ =================
    p := tests.pp_plan(proj, 'T-سنوي', '[{"type":"signing","pct":70},{"type":"annual","pct":10,"count":3}]');
    q := public.payment_plan_quote(p, 100000000, 0, '2027-03-15');
    log := log || tests.pp_check(tests.pp_dues(q) = '2027-03-15,2028-03-15,2029-03-15,2030-03-15',
      'الذكرى السنوية: 15/03/2027 ← 15/03/2028، 2029، 2030');

    p := tests.pp_plan(proj, 'T-كبيسة', '[{"type":"signing","pct":60},{"type":"annual","pct":10,"count":4}]');
    q := public.payment_plan_quote(p, 100000000, 0, '2028-02-29');
    log := log || tests.pp_check(tests.pp_dues(q) = '2028-02-29,2029-02-28,2030-02-28,2031-02-28,2032-02-29',
      '29 فبراير: 28/2 في السنوات العادية ويعود 29/2 في الكبيسة (بلا انجراف)');

    p := tests.pp_plan(proj, 'T-نهاية الشهر', '[{"type":"signing","pct":70},{"type":"monthly_pre","pct":10,"count":3}]');
    q := public.payment_plan_quote(p, 100000000, 0, '2027-01-31');
    log := log || tests.pp_check(tests.pp_dues(q) = '2027-01-31,2027-02-28,2027-03-31,2027-04-30',
      'نهاية الشهر: 31/1 ← 28/2 ← 31/3 ← 30/4');

    p := tests.pp_plan(proj, 'T-استلام', '[{"type":"signing","pct":50},{"type":"monthly_pre","pct":1,"count":24},
      {"type":"handover","pct":10},{"type":"monthly_post","pct":1,"count":16}]',
      '{"handover_after_months":24}');
    q := public.payment_plan_quote(p, 100000000, 0, '2027-01-15');
    select r->>'due_date', (r->>'estimated')::boolean into txt, ok_
      from jsonb_array_elements(q->'rows') r where r->>'type_code' = 'handover';
    log := log || tests.pp_check(txt = '2029-01-15' and ok_, 'الاستلام بعد 24 شهراً: تاريخ تقديري 15/01/2029');
    select string_agg(r->>'due_date', ',' order by (r->>'nr')::int) into txt
      from jsonb_array_elements(q->'rows') r where r->>'type_code' = 'monthly_post' and (r->>'index')::int in (1, 16);
    log := log || tests.pp_check(txt = '2029-02-15,2030-05-15', 'بعد الاستلام: أول قسط بعد شهر من الاستلام وآخرها بعد 16');
    select r->>'due_date' into txt from jsonb_array_elements(q->'rows') r
     where r->>'type_code' = 'monthly_pre' and (r->>'index')::int = 24;
    log := log || tests.pp_check(txt = '2029-01-15', 'قبل الاستلام: القسط 24 في شهر الاستلام نفسه');

    p2 := tests.pp_plan(proj, 'T-استلام مبكر', '[{"type":"signing","pct":75},{"type":"monthly_pre","pct":1,"count":25}]',
      '{"handover_after_months":24}');
    log := log || tests.pp_check(tests.pp_issues(p2) like '%الشهر 25%',
      'أقساط قبل الاستلام تتجاوز موعده مرفوضة');

    p := tests.pp_plan(proj, 'T-بلا موعد', '[{"type":"signing","pct":80},{"type":"structure","pct":10},{"type":"monthly_post","pct":5,"count":2}]');
    q := public.payment_plan_quote(p, 100000000, 0, '2027-01-15');
    log := log || tests.pp_check(
      (select bool_and(r->>'due_date' is null and r->>'status' = 'بانتظار الحدث')
         from jsonb_array_elements(q->'rows') r where r->>'type_code' <> 'signing')
      and (select r->>'due_label' from jsonb_array_elements(q->'rows') r
            where r->>'type_code' = 'monthly_post' and (r->>'index')::int = 2) = 'عند الاستلام + 2 شهر'
      and (select r->>'due_label' from jsonb_array_elements(q->'rows') r
            where r->>'type_code' = 'structure') = 'عند إنجاز الهيكل',
      'بلا موعد متوقع: «بانتظار الحدث» و«عند الاستلام + N شهر»');

    p := tests.pp_plan(proj, 'T-هيكل', '[{"type":"signing","pct":90},{"type":"structure","pct":10}]',
      '{"structure_date":"2028-06-01"}');
    q := public.payment_plan_quote(p, 100000000, 0, '2027-01-15');
    log := log || tests.pp_check(q->'rows'->1->>'due_date' = '2028-06-01', 'الهيكل بتاريخه المتوقع في الخطة');

    -- ================= التحقق =================
    p := tests.pp_plan(proj, 'T-عدد خطأ', '[{"type":"signing","pct":50,"count":2}]');
    log := log || tests.pp_check(tests.pp_issues(p) like '%مرة واحدة%', 'دفعة مفردة بعدد 2 مرفوضة');
    p := tests.pp_plan(proj, 'T-بلا تاريخ', '[{"type":"signing","pct":100,"anchor":"fixed_date"}]');
    log := log || tests.pp_check(tests.pp_issues(p) like '%تاريخ أول استحقاق%', 'تاريخ ثابت بلا تاريخ مرفوض');
    p := tests.pp_plan(proj, 'T-شرط خطأ', '[{"type":"structure","pct":100,"anchor":"contract"}]');
    log := log || tests.pp_check(tests.pp_issues(p) like '%غير مسموح%', 'شرط استحقاق غير مسموح للنوع مرفوض');
    begin
      update public.payment_plan_components set interval_months = null where plan_id = p;
      insert into public.payment_plan_components (plan_id, type_code, sequence, percentage, installment_count, anchor)
      values (p, 'annual', 2, 1, 3, 'contract');
      log := log || tests.pp_check(tests.pp_issues(p) like '%الفاصل%', 'أقساط متكرّرة بلا فاصل مرفوضة');
    end;
    begin
      insert into public.payment_plan_components (plan_id, type_code, sequence, percentage, anchor)
      values (p, 'signing', 9, -5, 'contract');
      log := log || tests.pp_check(false, 'نسبة سالبة مرفوضة');
    exception when others then log := log || tests.pp_check(true, 'نسبة سالبة مرفوضة'); end;
    begin
      insert into public.payment_plan_components (plan_id, type_code, sequence, percentage, installment_count, anchor)
      values (p, 'monthly_pre', 10, 1, 0, 'contract');
      log := log || tests.pp_check(false, 'عدد أقساط صفر مرفوض');
    exception when others then log := log || tests.pp_check(true, 'عدد أقساط صفر مرفوض'); end;
    p := tests.pp_plan(proj, 'T-هيكل بعد استلام', '[{"type":"signing","pct":100}]',
      '{"structure_after_months":30,"handover_after_months":24}');
    log := log || tests.pp_check(tests.pp_issues(p) like '%الهيكل%بعد%', 'الهيكل بعد الاستلام مرفوض');

    -- ================= الدورة =================
    p := tests.pp_plan(proj, 'T-دورة', '[{"type":"signing","pct":20},{"type":"monthly_pre","pct":2,"count":40}]');
    perform public.payment_plan_transition(p, 'بانتظار الاعتماد');
    perform public.payment_plan_transition(p, 'معتمدة');
    select status = 'معتمدة' and approved_by = admin_u and approved_at is not null and submitted_by = admin_u
      into ok_ from public.payment_plans where id = p;
    log := log || tests.pp_check(ok_, 'إرسال ثم اعتماد: الحالة والمعتمِد والوقت');

    begin
      insert into public.payment_plan_components (plan_id, type_code, sequence, percentage, anchor)
      values (p, 'handover', 50, 1, 'handover');
      log := log || tests.pp_check(false, 'عناصر الخطة المعتمدة مقفلة');
    exception when others then log := log || tests.pp_check(true, 'عناصر الخطة المعتمدة مقفلة'); end;
    begin
      update public.payment_plan_components set percentage = 3 where plan_id = p;
      log := log || tests.pp_check(false, 'نسب الخطة المعتمدة لا تُعدَّل');
    exception when others then log := log || tests.pp_check(true, 'نسب الخطة المعتمدة لا تُعدَّل'); end;
    begin
      update public.payment_plans set name = 'تغيير' where id = p;
      log := log || tests.pp_check(false, 'اسم الخطة المعتمدة لا يُعدَّل');
    exception when others then log := log || tests.pp_check(true, 'اسم الخطة المعتمدة لا يُعدَّل'); end;
    begin
      update public.payment_plans set status = 'مسودة' where id = p;
      log := log || tests.pp_check(false, 'الحالة لا تتغيّر بالتحديث المباشر');
    exception when others then log := log || tests.pp_check(true, 'الحالة لا تتغيّر بالتحديث المباشر'); end;
    begin
      perform public.payment_plan_transition(p, 'موقوفة');
      log := log || tests.pp_check(false, 'الإيقاف بلا سبب مرفوض');
    exception when others then log := log || tests.pp_check(true, 'الإيقاف بلا سبب مرفوض'); end;
    begin
      perform public.payment_plan_transition(p, 'بانتظار الاعتماد');
      log := log || tests.pp_check(false, 'انتقال غير مسموح (معتمدة ← بانتظار) مرفوض');
    exception when others then log := log || tests.pp_check(true, 'انتقال غير مسموح (معتمدة ← بانتظار) مرفوض'); end;

    update public.payment_plans set is_default = true where id = p;
    p2 := tests.pp_plan(proj, 'T-افتراضية ثانية', '[{"type":"signing","pct":100}]');
    begin
      update public.payment_plans set is_default = true where id = p2;
      log := log || tests.pp_check(false, 'خطة افتراضية واحدة لكل مشروع');
    exception when others then log := log || tests.pp_check(true, 'خطة افتراضية واحدة لكل مشروع'); end;
    begin
      perform tests.pp_plan(proj, 'T-دورة', '[]');
      log := log || tests.pp_check(false, 'اسم خطة مكرّر في المشروع مرفوض');
    exception when others then log := log || tests.pp_check(true, 'اسم خطة مكرّر في المشروع مرفوض'); end;

    log := log || tests.pp_check(
      (select count(*) from public.audit_log where table_name = 'payment_plans' and record_id = p) >= 3
      and exists (select 1 from public.audit_log where table_name = 'payment_plan_components'
                   and (new_data->>'plan_id')::uuid = p),
      'سجل التدقيق: إنشاء الخطة وعناصرها وتغيير حالتها');

    -- ================= الصلاحيات (كموظف عادي، تحت RLS) =================
    -- تحت دور authenticated لا يُستدعى شيء من مخطّط tests (لا صلاحية عليه):
    -- النتائج تُجمع في متغيّرات وتُسجَّل بعد reset role.
    perform set_config('request.jwt.claims', json_build_object('sub', plain_u, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select exists (select 1 from public.payment_plans where id = p),
           exists (select 1 from public.projects where id = proj),
           not exists (select 1 from public.payment_plans where id = p2)
      into seen, pvis, ok_;
    v := null;
    if pvis then
      v := (public.payment_plan_quote(p, 400000000, 0, '2027-01-01')->>'total_amount')::numeric;
    end if;
    begin
      insert into public.payment_plans (project_id, name) values (proj, 'T-موظف');
      txt := 'inserted';
    exception when others then txt := 'denied'; end;
    begin
      perform public.payment_plan_transition(p, 'موقوفة', 'محاولة');
      txt := txt || ',transitioned';
    exception when others then txt := txt || ',denied'; end;
    update public.payment_plans set is_default = false where id = p;
    get diagnostics n = row_count;
    reset role;

    log := log || tests.pp_check(seen = pvis, 'الموظف يرى الخطة المعتمدة بقدر ما يرى مشروعها');
    log := log || tests.pp_check(ok_, 'الموظف لا يرى المسودّة');
    log := log || tests.pp_check(not pvis or v = 400000000,
      'الموظف يحسب بالخطة المعتمدة' || case when pvis then '' else ' (المشروع خارج نطاقه — تخطٍّ)' end);
    log := log || tests.pp_check(txt like 'denied,%', 'الموظف لا ينشئ خطة');
    log := log || tests.pp_check(txt like '%,denied', 'الموظف لا يوقف ولا يعتمد');
    log := log || tests.pp_check(n = 0, 'الموظف لا يعدّل الخطة (صفر صفوف)');

    perform set_config('request.jwt.claims', json_build_object('sub', admin_u, 'role', 'authenticated')::text, true);
    perform public.payment_plan_transition(p, 'موقوفة', 'تغيّرت شروط المطوّر');

    perform set_config('request.jwt.claims', json_build_object('sub', plain_u, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select not exists (select 1 from public.payment_plans where id = p) into ok_;
    reset role;
    log := log || tests.pp_check(ok_, 'الخطة الموقوفة تختفي عن المبيعات');

    perform set_config('request.jwt.claims', json_build_object('sub', admin_u, 'role', 'authenticated')::text, true);
    perform public.payment_plan_transition(p, 'مؤرشفة', 'انتهى العرض');
    select status = 'مؤرشفة' and not is_default into ok_ from public.payment_plans where id = p;
    log := log || tests.pp_check(ok_, 'الأرشفة تُسقط «الافتراضية»');

    set local role authenticated;
    delete from public.payment_plans where id = p;
    get diagnostics n = row_count;
    delete from public.payment_plans where id = p2;
    get diagnostics i = row_count;
    reset role;
    log := log || tests.pp_check(n = 0, 'ما اعتُمد يوماً لا يُحذف (يُؤرشف)');
    log := log || tests.pp_check(i = 1, 'المسودّة التي لم تُعتمد تُحذف');
    i := 0;

    raise exception using errcode = 'RLBCK', message = 'تم';
  exception
    when sqlstate 'RLBCK' then null;
    when others then
      get stacked diagnostics txt = pg_exception_context;
      log := log || ('not ok - تعذّر إكمال اختبارات خطط الدفع: ' || sqlerrm || ' @ ' || left(txt, 300));
  end;

  begin reset role; exception when others then null; end;
  perform set_config('request.jwt.claims', '', true);

  foreach txt in array log loop
    i := i + 1;
    return query select i, case when txt like 'ok - %' then 'ok' else 'not ok' end,
                        regexp_replace(txt, '^(not )?ok - ', '');
  end loop;
end $$;

comment on function tests.run_payment_plans() is
  'اختبارات خطط الدفع (232b): الحساب والتقريب والتواريخ والتحقق والدورة والصلاحيات والتدقيق. يُلغي أثره.';

revoke all on function tests.run_payment_plans() from public;
revoke all on function tests.pp_plan(uuid, text, jsonb, jsonb) from public;
grant usage on schema tests to service_role;
grant execute on function tests.run_payment_plans() to service_role;

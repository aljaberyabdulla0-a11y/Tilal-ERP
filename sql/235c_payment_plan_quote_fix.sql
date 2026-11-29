-- ============================================================
-- تلال ERP — 235c: إصلاح عاجل لـ payment_plan_quote (بعد 235)
-- انسخ هذا الملف كاملاً والصقه في: Supabase ← SQL Editor ← New query ← Run
--
-- العطل: ملخّص المجموعات في 235 استعمل استعلاماً فرعياً مترابطاً داخل
-- استعلام مجمَّع يشير إلى e->>'type_code'، فرفضه Postgres الإنتاج:
--   subquery uses ungrouped column "e.value" from outer query
-- فتعطّلت الحاسبة كلّها (صفحة الوحدة ومعاينة الخطة). نسخة الاختبار (PGlite)
-- قبلته فلم يظهر قبل التطبيق.
--
-- الإصلاح: الدقيق والحصّة لكل نوع من استعلام مجمَّع مستقل يُربط بالنوع.
-- لا تغيير في أي رقم ولا قاعدة: الدالة نفسها بعد 235 حرفاً بحرف عدا الملخّص.
-- آمن لإعادة التشغيل. يتطلب: 235.
-- ============================================================

create or replace function public.payment_plan_quote(
  p_plan          uuid,
  p_base_price    numeric,
  p_discount      numeric default 0,
  p_contract_date date    default null
) returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  pl        public.payment_plans%rowtype;
  v_project text;
  v_date    date := coalesce(p_contract_date, (now() at time zone 'Asia/Baghdad')::date);
  v_disc    numeric := coalesce(p_discount, 0);
  v_price   numeric;
  v_struct  date;
  v_hand    date;
  v_issues  jsonb;
  v_warn    jsonb := '[]'::jsonb;
  v_rows    jsonb;
  v_totals  jsonb;
  v_sum     numeric;
  v_exact   numeric;
  v_n       int;
  v_min     numeric;
  v_pct     numeric;
  v_tol     numeric := public.payment_plan_pct_tolerance();
begin
  select * into pl from public.payment_plans where id = p_plan;
  if not found then
    raise exception 'الخطة غير موجودة أو غير متاحة لك';
  end if;
  select name into v_project from public.projects where id = pl.project_id;

  if p_base_price is null or p_base_price <= 0 then
    raise exception 'أدخل سعر الوحدة — لا تُحتسب خطة بلا سعر';
  end if;
  if p_base_price >= 1e15 then
    raise exception 'السعر خارج النطاق المعقول';
  end if;
  if v_disc < 0 then
    raise exception 'الخصم لا يكون سالباً';
  end if;
  if v_disc >= p_base_price then
    raise exception 'الخصم يساوي السعر أو يتجاوزه';
  end if;
  v_price := p_base_price - v_disc;
  if v_price < pl.rounding_unit then
    raise exception 'السعر التعاقدي أقل من وحدة التقريب (%)', pl.rounding_unit;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'component_id', i.component_id, 'sequence', i.sequence,
           'type_name', i.type_name, 'message', i.message)), '[]'::jsonb)
    into v_issues
    from public.payment_plan_issues(p_plan) i;

  if pl.status <> 'معتمدة' then
    v_warn := v_warn || jsonb_build_array(format('معاينة فقط — الخطة «%s» ولا تُعرض على الزبون', pl.status));
  end if;
  if pl.effective_from is not null and v_date < pl.effective_from then
    v_warn := v_warn || jsonb_build_array(format('الخطة لا تسري قبل %s', to_char(pl.effective_from, 'DD/MM/YYYY')));
  end if;
  if pl.effective_until is not null and v_date > pl.effective_until then
    v_warn := v_warn || jsonb_build_array(format('انتهى سريان الخطة في %s', to_char(pl.effective_until, 'DD/MM/YYYY')));
  end if;

  v_struct := coalesce(pl.structure_date,
                       (v_date + make_interval(months => pl.structure_after_months))::date);
  v_hand   := coalesce(pl.handover_date,
                       (v_date + make_interval(months => pl.handover_after_months))::date);

  if jsonb_array_length(v_issues) > 0 then
    return jsonb_build_object(
      'plan', jsonb_build_object('id', pl.id, 'name', pl.name, 'status', pl.status,
                                 'currency', pl.currency, 'rounding_unit', pl.rounding_unit,
                                 'project', v_project),
      'base_price', p_base_price, 'discount', v_disc, 'contract_price', v_price,
      'contract_date', v_date, 'issues', v_issues, 'warnings', v_warn,
      'rows', '[]'::jsonb, 'totals', '[]'::jsonb,
      'total_percentage', null, 'total_percentage_exact', null, 'total_amount', null,
      'installments_count', 0, 'remaining', v_price, 'rounding_adjustment', 0);
  end if;

  with c as (
    select pc.*, t.name_ar, t.sort_order as type_sort, s.contribution, s.unit_pct,
           v_price * s.contribution / 100 as g_exact,
           row_number() over (order by pc.sequence) as gi,
           count(*)     over ()                     as gn
      from public.payment_plan_components pc
      join public.payment_component_types t on t.code = pc.type_code
      join public.payment_plan_shares(p_plan) s on s.component_id = pc.id
  ), ca as (
    -- المخصَّص لكل مجموعة: مقرّباً، وآخر مجموعة تأخذ باقي السعر فيساوي المجموع السعر بالضبط
    select c.*,
           round(c.g_exact / pl.rounding_unit) * pl.rounding_unit as g_round
      from c
  ), cb as (
    select ca.*,
           case when ca.gi = ca.gn
                then v_price - (sum(ca.g_round) over () - ca.g_round)
                else ca.g_round end as g_alloc
      from ca
  ), g as (
    select cb.*, k,
           cb.offset_months + k * coalesce(cb.interval_months, 0) as m,
           case cb.anchor
             when 'contract'  then v_date
             when 'structure' then v_struct
             when 'handover'  then v_hand
             else cb.start_date
           end as anchor_date,
           cb.g_exact / cb.installment_count as exact
      from cb cross join lateral generate_series(0, cb.installment_count - 1) k
  ), r as (
    select g.*,
           row_number() over (order by g.sequence, g.k) as nr,
           (g.anchor_date + make_interval(months => g.m))::date as due,
           round(g.exact / pl.rounding_unit) * pl.rounding_unit as amt
      from g
  ), f as (
    -- آخر قسط في المجموعة = المخصَّص لها − ما قبله
    select r.*,
           case when r.k = r.installment_count - 1
                then r.g_alloc - (sum(r.amt) over (partition by r.id) - r.amt)
                else r.amt end as amount
      from r
  )
  select
    jsonb_agg(jsonb_build_object(
      'nr', f.nr,
      'component_id', f.id,
      'type_code', f.type_code,
      'type_name', f.name_ar,
      'label', coalesce(nullif(btrim(f.label), ''), f.name_ar),
      'index', f.k + 1,
      'of', f.installment_count,
      'percentage', trim_scale(round(f.unit_pct, 18))::text,
      'percentage_exact', trim_scale(round(f.unit_pct, 24))::text,
      'fills_remainder', f.fills_remainder,
      'anchor', f.anchor,
      'due_date', f.due,
      'estimated', f.anchor in ('structure', 'handover') and f.due is not null,
      'due_label', case
         when f.due is not null then null
         when f.anchor = 'structure' then 'عند إنجاز الهيكل' || case when f.m > 0 then format(' + %s شهر', f.m) else '' end
         when f.anchor = 'handover'  then 'عند الاستلام'     || case when f.m > 0 then format(' + %s شهر', f.m) else '' end
         else 'غير محدد' end,
      'status', case when f.due is null then 'بانتظار الحدث' else 'مجدول' end,
      'exact_amount', trim_scale(round(f.exact, 6)),
      'amount', trim_scale(f.amount),
      'rounding_diff', trim_scale(round(f.amount - f.exact, 6)),
      'group_last', f.k = f.installment_count - 1,
      'is_required', f.is_required
    ) order by f.nr),
    sum(f.amount), sum(f.exact), count(*), min(f.amount)
    into v_rows, v_sum, v_exact, v_n, v_min
    from f;

  if v_min is null or v_min <= 0 then
    raise exception 'فرق التقريب أكبر من قسط في الخطة — صغّر وحدة التقريب لهذه الخطة';
  end if;

  select jsonb_agg(jsonb_build_object(
           'type_code', x.type_code, 'type_name', x.name_ar, 'count', x.cnt,
           'percentage', trim_scale(round(y.pct, 9))::text,
           'percentage_exact', trim_scale(y.pct)::text,
           'amount', trim_scale(x.amt),
           'exact_amount', trim_scale(round(y.ex, 6)),
           'rounding_diff', trim_scale(round(x.amt - y.ex, 6)))
         order by x.type_sort, x.first_seq)
    into v_totals
    from (
      -- من صفوف الجدول: المبالغ كما يراها الزبون
      select e->>'type_code' as type_code, e->>'type_name' as name_ar,
             min(t.sort_order) as type_sort, min((e->>'nr')::int) as first_seq,
             count(*) as cnt,
             sum((e->>'amount')::numeric) as amt
        from jsonb_array_elements(v_rows) e
        join public.payment_component_types t on t.code = e->>'type_code'
       group by e->>'type_code', e->>'type_name'
    ) x
    join (
      -- الدقيق والحصّة من المصدر لا من الصفوف المقرَّبة (ربطٌ مجمَّع لا استعلام مترابط)
      select pc2.type_code,
             sum(v_price * s.contribution / 100) as ex,
             sum(s.contribution) as pct
        from public.payment_plan_components pc2
        join public.payment_plan_shares(p_plan) s on s.component_id = pc2.id
       group by pc2.type_code
    ) y on y.type_code = x.type_code;

  select sum(s.contribution) into v_pct from public.payment_plan_shares(p_plan) s;

  return jsonb_build_object(
    'plan', jsonb_build_object('id', pl.id, 'name', pl.name, 'status', pl.status,
                               'currency', pl.currency, 'rounding_unit', pl.rounding_unit,
                               'project', v_project, 'description', pl.description),
    'base_price', p_base_price,
    'discount', v_disc,
    'contract_price', v_price,
    'contract_date', v_date,
    'structure_date', v_struct,
    'handover_date', v_hand,
    'issues', v_issues,
    'warnings', v_warn,
    'rows', v_rows,
    'totals', coalesce(v_totals, '[]'::jsonb),
    -- «100» متى كان ضمن السماحية؛ والدقيق كما هو للتدقيق
    'total_percentage', case when abs(v_pct - 100) <= v_tol then '100' else trim_scale(v_pct)::text end,
    'total_percentage_exact', trim_scale(v_pct)::text,
    'tolerance', trim_scale(v_tol)::text,
    'total_amount', trim_scale(v_sum),
    'installments_count', v_n,
    'remaining', trim_scale(v_price - v_sum),
    -- مجموع (المبلغ − الدقيق) لكل الأقساط = السعر − السعر × مجموع الحصص ÷ 100
    'rounding_adjustment', trim_scale(round(v_sum - v_exact, 6))
  );
end $$;


notify pgrst, 'reload schema';

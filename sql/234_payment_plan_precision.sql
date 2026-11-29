-- ============================================================
-- تلال ERP — 234: دقّة النسب في خطط الدفع — 24 منزلة بلا قطع صامت
-- انسخ هذا الملف كاملاً والصقه في: Supabase ← SQL Editor ← New query ← Run
-- ثم شغّل:  select * from tests.run_payment_plan_precision();   (234b)
--           ومعها 233b و232b للانحدار.
--
-- ===== ما وُجد (من الواجهة إلى القاعدة) =====
--   ١) العمود numeric(20,12): Postgres يقرّب بصمت ما زاد على 12 منزلة عند الحفظ.
--   ٢) القراءة: supabase-js يحوّل numeric إلى رقم JS (float64 ≈ 16 رقماً معنوياً)،
--      فـ 0.452380952380952381 تعود مقطوعة حتى لو حفظتها القاعدة كاملة.
--   ٣) الحاسبة تعيد النِّسب أرقام JSON (تُقطع في المتصفّح) ومقرّبةً لـ 11 منزلة.
--   (والواجهة: toFixed(12) وحساب float — تُصلَح في الكود نفسه.)
--
-- ===== الإصلاح =====
--   • percentage ← numeric بلا حدّ للمنازل + قيد صريح scale ≤ 24:
--     ما زاد يُرفض برسالة، لا يُقرَّب بصمت. القيم القائمة تُنقل بـ trim_scale
--     (القيمة نفسها، بلا أصفار زائدة: 13.000000000000 ← 13).
--   • payment_plan_shares: قسمة الباقي بـ 30 منزلة (كانت ~20).
--   • payment_plan_quote: كل نسبة تُعاد **نصّاً** في JSON (لا رقماً) فلا يقطعها
--     المتصفّح؛ نسبة القسط للعرض 18 منزلة، والدقيقة 24 في percentage_exact.
--     الحساب نفسه لم يتغيّر: المبالغ من الحصص بالدقّة الكاملة كما في 233.
--
-- ⚠️ لا يغيّر قيمة أي نسبة ولا عدداً ولا منطق توزيع، ولا يمسّ الخطط المعتمدة
--    (قيمها هي هي؛ تغيّر التمثيل فقط). آمن لإعادة التشغيل. يتطلب: 232، 233.
-- ============================================================


-- ------------------------------------------------------------
-- 1) العمود: بلا قطع صامت، وحدّ صريح 24 منزلة
-- ------------------------------------------------------------
do $do$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'payment_plan_components'
                and column_name = 'percentage' and numeric_scale is not null) then
    alter table public.payment_plan_components
      alter column percentage type numeric using trim_scale(percentage);
  end if;
end $do$;

alter table public.payment_plan_components drop constraint if exists ppc_percentage_scale;
alter table public.payment_plan_components
  add constraint ppc_percentage_scale check (scale(percentage) <= 24);

comment on column public.payment_plan_components.percentage is
  'نسبة القسط الواحد من السعر التعاقدي — حتى 24 منزلة، تُحفظ كما أُدخلت (ما زاد يُرفض لا يُقرَّب). لا تُقسم على العدد. تُتجاهل إن كانت fills_remainder (234).';


-- ------------------------------------------------------------
-- 2) الحصص — قسمة الباقي بـ 30 منزلة
-- ------------------------------------------------------------
create or replace function public.payment_plan_shares(p_plan uuid)
returns table (component_id uuid, contribution numeric, unit_pct numeric)
language sql stable security invoker set search_path = public as $$
  with c as (
    select pc.id, pc.percentage, pc.installment_count, pc.fills_remainder
      from public.payment_plan_components pc
     where pc.plan_id = p_plan and pc.enabled
  ), fixed as (
    select coalesce(sum(c.percentage * c.installment_count) filter (where not c.fills_remainder), 0) as s
      from c
  )
  select c.id,
         case when c.fills_remainder then 100 - fixed.s
              else c.percentage * c.installment_count end,
         case when c.fills_remainder then round((100 - fixed.s)::numeric(65,30) / c.installment_count, 30)
              else c.percentage end
    from c cross join fixed;
$$;


-- ------------------------------------------------------------
-- 3) الحاسبة — النِّسب نصوصاً في JSON
-- ------------------------------------------------------------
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
  v_n       int;
  v_last    numeric;
  v_adjust  numeric;
  v_pct     numeric;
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
      'total_percentage', null, 'total_amount', null, 'installments_count', 0,
      'remaining', v_price, 'rounding_adjustment', 0);
  end if;

  with c as (
    select pc.*, t.name_ar, t.sort_order as type_sort, s.contribution, s.unit_pct
      from public.payment_plan_components pc
      join public.payment_component_types t on t.code = pc.type_code
      join public.payment_plan_shares(p_plan) s on s.component_id = pc.id
  ), g as (
    select c.*, k,
           c.offset_months + k * coalesce(c.interval_months, 0) as m,
           case c.anchor
             when 'contract'  then v_date
             when 'structure' then v_struct
             when 'handover'  then v_hand
             else c.start_date
           end as anchor_date
      from c cross join lateral generate_series(0, c.installment_count - 1) k
  ), r as (
    select g.*,
           row_number() over (order by g.sequence, g.k) as nr,
           count(*)     over ()                         as n,
           (g.anchor_date + make_interval(months => g.m))::date as due,
           -- من الحصّة لا من نسبةٍ مقرَّبة: 400,000,000 × 19 ÷ (100 × 42)
           v_price * g.contribution / (100 * g.installment_count) as exact
      from g
  ), r2 as (
    select r.*, round(r.exact / pl.rounding_unit) * pl.rounding_unit as amt from r
  ), f as (
    select r2.*,
           case when r2.nr = r2.n then v_price - (sum(r2.amt) over () - r2.amt) else r2.amt end as amount
      from r2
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
      'is_required', f.is_required
    ) order by f.nr),
    sum(f.amount), count(*),
    max(f.amount) filter (where f.nr = f.n),
    max(f.amount - f.exact) filter (where f.nr = f.n)
    into v_rows, v_sum, v_n, v_last, v_adjust
    from f;

  if v_last is null or v_last <= 0 then
    raise exception 'فرق التقريب أكبر من آخر قسط — صغّر وحدة التقريب لهذه الخطة';
  end if;

  -- الملخّص: النسبة = مجموع الحصص (لا مجموع النِّسب المعروضة المقرَّبة)،
  -- والمبلغ = مجموع مبالغ الصفوف كما يراها الزبون
  select jsonb_agg(jsonb_build_object(
           'type_code', x.type_code, 'type_name', x.name_ar,
           'count', x.cnt, 'percentage', trim_scale(x.pct)::text,
           'amount', trim_scale((select sum((e->>'amount')::numeric)
                                   from jsonb_array_elements(v_rows) e
                                  where e->>'type_code' = x.type_code)))
         order by x.type_sort, x.first_seq)
    into v_totals
    from (
      select pc.type_code, t.name_ar, t.sort_order as type_sort, min(pc.sequence) as first_seq,
             sum(pc.installment_count) as cnt, sum(s.contribution) as pct
        from public.payment_plan_components pc
        join public.payment_component_types t on t.code = pc.type_code
        join public.payment_plan_shares(p_plan) s on s.component_id = pc.id
       group by pc.type_code, t.name_ar, t.sort_order
    ) x;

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
    'total_percentage', trim_scale(v_pct)::text,
    'total_amount', trim_scale(v_sum),
    'installments_count', v_n,
    'remaining', trim_scale(v_price - v_sum),
    'rounding_adjustment', trim_scale(round(v_adjust, 6))
  );
end $$;

comment on function public.payment_plan_quote(uuid, numeric, numeric, date) is
  'جدول أقساط للعرض (232–234): المبالغ من حصص payment_plan_shares بالدقّة الكاملة، مقرّبة لوحدة الخطة والفرق على آخر قسط. النِّسب تُعاد نصوصاً (18 منزلة للعرض، 24 في percentage_exact).';

notify pgrst, 'reload schema';

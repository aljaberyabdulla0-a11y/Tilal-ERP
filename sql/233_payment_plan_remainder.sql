-- ============================================================
-- تلال ERP — 233: دفعة «الباقي تلقائياً» ودقّة النسب في خطط الدفع
-- انسخ هذا الملف كاملاً والصقه في: Supabase ← SQL Editor ← New query ← Run
-- ثم شغّل:  select * from tests.run_payment_plan_remainder();   (233b)
--           select * from tests.run_payment_plans();           (232b — انحدار)
--
-- ===== المشكلة (فُحصت لا خُمّنت) =====
--
-- خطة: 13 + 18 + 20 + 1×30 = 81٪، والباقي 19٪ على 42 قسطاً بعد الاستلام.
--   19 ÷ 42 = 0.452380952380952380…  (كسر دوري لا ينتهي)
--
-- ١) المصدر الأول — القاعدة: percentage كان numeric(9,4)، فقُطعت
--    0.4523809 بصمت إلى 0.4524، و 0.4524 × 42 = 19.0008 ⇒ المجموع 100.0008٪.
-- ٢) والأعمق — الرياضيات: لا قيمة عشرية مخزَّنة × 42 تساوي 19 بالضبط.
--    حتى بـ 11 منزلة: 0.45238095238 × 42 = 18.99999999996.
--    فرفع الدقّة وحده لا يحلّ؛ الحلّ أن تُحسب **حصّة** الدفعة من الباقي
--    ثم يُشتقّ القسط منها، لا العكس.
-- ٣) الواجهة: ترسل النسبة رقماً عشرياً من JS وتعرض 4 منازل ولا تنبّه للقطع.
--
-- ===== الإصلاح =====
--
--   • payment_plan_components.fills_remainder — دفعة واحدة في الخطة على الأكثر
--     تأخذ «الباقي»: حصّتها = 100 − مجموع (النسبة × العدد) لبقية الدفعات المفعّلة،
--     ونسبة قسطها = الحصّة ÷ العدد بالدقّة الكاملة (NUMERIC، ≥ 20 منزلة).
--     نسبتها المخزَّنة في percentage مرجعٌ للعرض فقط ولا يدخل الحساب.
--   • payment_plan_shares(plan) — المصدر الوحيد لحصّة كل دفعة ونسبة قسطها.
--     التحقق والحساب يقرآن منها، فلا يُجمع رقمٌ مقرَّب أبداً.
--   • percentage: numeric(9,4) ← numeric(20,12) — 12 منزلة للإدخال اليدوي.
--     القيم القائمة لا تتغيّر (4 منازل تتّسع في 12).
--   • payment_plan_issues: المجموع من الحصص؛ «الباقي» صفر أو سالب خطأ.
--   • payment_plan_quote: مبلغ القسط الدقيق = السعر × الحصّة ÷ (100 × العدد)،
--     ونسبة المجموعة في الملخّص = حصّتها (19٪ لا 18.99999999996٪)،
--     والمجموع الكلي = مجموع الحصص = 100٪ بالضبط.
--     التقريب للدينار كما في 232: كل قسط لأقرب rounding_unit، والفرق كلّه
--     على آخر قسط في ترتيب الخطة ⇒ مجموع المبالغ = السعر بالضبط.
--   • نسبة القسط المعروضة مقرّبة لـ 11 منزلة (0.45238095238)، والدقيقة
--     في percentage_exact. العرض لا يدخل أي جمع.
--
-- ⚠️ لا يعدّل خطة قائمة: fills_remainder افتراضه false، فكل خطة تُحسب كما
--    كانت. (وقت الكتابة: خطة واحدة في الإنتاج، مسودة، ولا معتمدة.)
-- آمن لإعادة التشغيل. يتطلب: 232.
-- ============================================================


-- ------------------------------------------------------------
-- 1) الدقّة وعلَم «الباقي»
-- ------------------------------------------------------------
alter table public.payment_plan_components
  alter column percentage type numeric(20,12);

alter table public.payment_plan_components
  add column if not exists fills_remainder boolean not null default false;

comment on column public.payment_plan_components.fills_remainder is
  'هذه الدفعة تأخذ باقي الـ 100٪ بعد بقية الدفعات المفعّلة؛ نسبة قسطها = الباقي ÷ العدد بالدقّة الكاملة، و percentage لا يدخل الحساب (233).';
comment on column public.payment_plan_components.percentage is
  'نسبة القسط الواحد من السعر التعاقدي (12 منزلة) — لا تُقسم على العدد. تُتجاهل إن كانت fills_remainder (233).';

create unique index if not exists uq_payment_plan_components_remainder
  on public.payment_plan_components(plan_id) where fills_remainder;


-- ------------------------------------------------------------
-- 2) الحصص — مصدر الحقيقة الوحيد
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
         case when c.fills_remainder then (100 - fixed.s) / c.installment_count
              else c.percentage end
    from c cross join fixed;
$$;

comment on function public.payment_plan_shares(uuid) is
  'حصّة كل دفعة مفعّلة من الخطة (النسبة × العدد، أو الباقي) ونسبة قسطها بالدقّة الكاملة (233). التحقق والحساب يقرآن منها.';


-- ------------------------------------------------------------
-- 3) التحقق — المجموع من الحصص
-- ------------------------------------------------------------
create or replace function public.payment_plan_issues(p_plan uuid)
returns table (component_id uuid, sequence int, type_name text, message text)
language plpgsql stable security invoker set search_path = public as $$
declare
  pl      public.payment_plans%rowtype;
  c       record;
  v_total numeric := 0;
  v_n     int := 0;
  v_last  int;
begin
  select * into pl from public.payment_plans where id = p_plan;
  if not found then
    return query select null::uuid, null::int, null::text, 'الخطة غير موجودة أو غير متاحة لك'::text;
    return;
  end if;

  if pl.structure_after_months is not null and pl.handover_after_months is not null
     and pl.structure_after_months > pl.handover_after_months then
    return query select null::uuid, null::int, null::text,
      'موعد إنجاز الهيكل المتوقع يقع بعد موعد الاستلام'::text;
  end if;
  if pl.structure_date is not null and pl.handover_date is not null and pl.structure_date > pl.handover_date then
    return query select null::uuid, null::int, null::text,
      'تاريخ إنجاز الهيكل المتوقع يقع بعد تاريخ الاستلام'::text;
  end if;

  for c in
    select pc.*, t.name_ar, t.repeats, t.anchors, t.phase, t.active, s.contribution, s.unit_pct
      from public.payment_plan_components pc
      join public.payment_component_types t on t.code = pc.type_code
      join public.payment_plan_shares(p_plan) s on s.component_id = pc.id
     order by pc.sequence
  loop
    v_n := v_n + 1;
    v_total := v_total + c.contribution;
    v_last := c.offset_months + (c.installment_count - 1) * coalesce(c.interval_months, 0);

    if c.fills_remainder and c.contribution <= 0 then
      return query select c.id, c.sequence, c.name_ar,
        format('بقية الدفعات مجموعها %s٪ — لا يبقى لهذه الدفعة شيء',
               trim_scale(100 - c.contribution));
    end if;
    if c.fills_remainder and c.unit_pct > 100 then
      return query select c.id, c.sequence, c.name_ar, 'نسبة القسط المحسوبة تتجاوز 100٪'::text;
    end if;
    if not c.active then
      return query select c.id, c.sequence, c.name_ar, 'نوع الدفعة موقوف ولا يُستعمل في خطة جديدة'::text;
    end if;
    if not (c.anchor = any (c.anchors)) then
      return query select c.id, c.sequence, c.name_ar, 'شرط الاستحقاق المختار غير مسموح لهذا النوع'::text;
    end if;
    if not c.repeats and c.installment_count <> 1 then
      return query select c.id, c.sequence, c.name_ar, 'هذه الدفعة تُستحقّ مرة واحدة — عدد الأقساط يجب أن يكون 1'::text;
    end if;
    if c.repeats and c.interval_months is null then
      return query select c.id, c.sequence, c.name_ar, 'حدّد الفاصل بين الأقساط بالأشهر'::text;
    end if;
    if c.installment_count > 1 and c.interval_months is null then
      return query select c.id, c.sequence, c.name_ar, 'أقساط متكرّرة بلا فاصل بالأشهر'::text;
    end if;
    if c.anchor = 'fixed_date' and c.start_date is null then
      return query select c.id, c.sequence, c.name_ar, 'حدّد تاريخ أول استحقاق'::text;
    end if;
    if c.anchor = 'fixed_date' and c.start_date is not null
       and pl.effective_from is not null and c.start_date < pl.effective_from then
      return query select c.id, c.sequence, c.name_ar, 'تاريخ أول استحقاق يسبق بداية سريان الخطة'::text;
    end if;

    if c.phase = 'before_handover' and c.anchor = 'contract'
       and pl.handover_after_months is not null and v_last > pl.handover_after_months then
      return query select c.id, c.sequence, c.name_ar,
        format('آخر قسط يقع في الشهر %s بعد العقد، والاستلام متوقع في الشهر %s', v_last, pl.handover_after_months);
    end if;
    if c.phase = 'before_handover' and c.anchor = 'fixed_date' and c.start_date is not null
       and pl.handover_date is not null
       and (c.start_date + make_interval(months => (c.installment_count - 1) * coalesce(c.interval_months, 0)))::date > pl.handover_date then
      return query select c.id, c.sequence, c.name_ar, 'آخر قسط يقع بعد تاريخ الاستلام المتوقع'::text;
    end if;
    if c.phase = 'before_handover' and c.anchor = 'structure'
       and pl.structure_after_months is not null and pl.handover_after_months is not null
       and pl.structure_after_months + v_last > pl.handover_after_months then
      return query select c.id, c.sequence, c.name_ar, 'الدفعة تقع بعد موعد الاستلام المتوقع'::text;
    end if;
    if c.phase = 'after_handover' and c.anchor = 'fixed_date' and c.start_date is not null
       and pl.handover_date is not null and c.start_date < pl.handover_date then
      return query select c.id, c.sequence, c.name_ar, 'أقساط ما بعد الاستلام تبدأ قبل تاريخ الاستلام المتوقع'::text;
    end if;
  end loop;

  if v_n = 0 then
    return query select null::uuid, null::int, null::text, 'الخطة بلا دفعات مفعّلة'::text;
    return;
  end if;

  if v_total <> 100 then
    return query select null::uuid, null::int, null::text,
      format('مجموع الالتزامات %s٪ (النسبة × العدد لكل دفعة) — يجب أن يساوي 100٪ تماماً', trim_scale(v_total));
  end if;
end $$;


-- ------------------------------------------------------------
-- 4) الاحتساب — من الحصص، بلا جمعٍ لرقم مقرَّب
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
      'percentage', trim_scale(round(f.unit_pct, 11)),
      'percentage_exact', f.unit_pct,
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
           'count', x.cnt, 'percentage', trim_scale(x.pct),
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
    'total_percentage', trim_scale(v_pct),
    'total_amount', trim_scale(v_sum),
    'installments_count', v_n,
    'remaining', trim_scale(v_price - v_sum),
    'rounding_adjustment', trim_scale(round(v_adjust, 6))
  );
end $$;

comment on function public.payment_plan_quote(uuid, numeric, numeric, date) is
  'جدول أقساط للعرض (232، 233): مبلغ القسط الدقيق = السعر × حصّة الدفعة ÷ (100 × العدد)، مقرّباً لوحدة الخطة، والفرق على آخر قسط. النسب من payment_plan_shares. لا يُحفظ شيء.';


revoke all on function public.payment_plan_shares(uuid) from public, anon;
grant execute on function public.payment_plan_shares(uuid) to authenticated;

notify pgrst, 'reload schema';

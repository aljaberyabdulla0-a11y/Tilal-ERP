-- ════════════════════════════════════════════════════════════════════════
-- 231c_escalation_go_live — تحويل التصعيد إلى المحرّك المركزي (بعد نجاح 231b)
--
--   1) escalate_breach (075) لا يرسل شيئاً بعد اليوم: الرصد والإغلاق باقيان في scan_crm_sla،
--      والتوجيه (من يُبلَّغ ومتى) للمحرّك وحده عبر esc_sync_crm.
--   2) crm_followup_scan (027) يبقي تذكير الموظف الصباحي بمتابعاته، ويُلغى منه ملخّص
--      «كل المتابعات المتأخرة» الذي كان يذهب إلى المدير العام يومياً.
--   3) esc-tick كل 15 دقيقة.
--   4) الإرث: خروق CRM المرصودة قبل 7 أيام من التشغيل تُستورد «إرثاً» — تظهر في اللوحات
--      ولا تُصعَّد (746 خرقاً مفتوحاً، أقدمها 2026-09-22). المدير العام يغيّر legacy_cutoff_at من الإعدادات.
--
-- لا يحذف شيئاً. الرجوع: esc_admin_save('settings', '{"enabled": false}') يوقف المحرّك فوراً،
-- ثم إعادة دالتي 075/027 من ملفيهما إن لزم.
-- ════════════════════════════════════════════════════════════════════════

update public.esc_settings
   set enabled = true,
       go_live_at = coalesce(go_live_at, now()),
       legacy_cutoff_at = coalesce(legacy_cutoff_at, now() - interval '7 days'),
       updated_at = now()
 where id = 1;

create or replace function public.escalate_breach(p_breach_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
begin
  -- 231c: التوجيه انتقل إلى محرّك التصعيد (esc_sync_crm ← esc_escalate) وفق التسلسل الإداري.
  -- تبقى الدالة لأن scan_crm_sla يستدعيها؛ لا ترسل شيئاً ولا تغيّر مستوى الخرق.
  return 0;
end $$;

create or replace function public.crm_followup_scan()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  today       date := public.baghdad_today();
  due_today   int  := 0;
  overdue     int  := 0;
  stale       int  := 0;
  rec         record;
  target_user uuid;
begin
  -- تذكير الموظف صباحاً بمتابعات اليوم والمتأخرة — كما في 027
  for rec in
    select c.id, c.name, c.phone, c.stage, c.sales_employee, c.created_by, c.follow_up_date,
           (today - c.follow_up_date) as days_late, e.user_id as employee_user
      from public.clients c
      left join public.employees e on e.full_name = c.sales_employee and e.user_id is not null
     where c.follow_up_date is not null and c.follow_up_date <= today and public.is_open_stage(c.stage)
  loop
    target_user := coalesce(rec.employee_user, rec.created_by);
    if target_user is not null then
      if not exists (
        select 1 from public.notifications n
         where n.entity_id = rec.id and n.kind = 'متابعة' and n.user_id = target_user
           and (n.created_at at time zone 'Asia/Baghdad')::date = today
      ) then
        insert into public.notifications (user_id, title, body, link, kind, entity_id)
        values (target_user,
                case when rec.days_late = 0 then 'متابعة اليوم: ' || rec.name
                     else 'متابعة متأخرة ' || rec.days_late || ' يوم: ' || rec.name end,
                'المرحلة «' || coalesce(rec.stage, 'ليد') || '»'
                  || case when rec.phone is not null then ' — ' || rec.phone else '' end
                  || ' — الموعد ' || rec.follow_up_date,
                '/dashboard/clients/' || rec.id, 'متابعة', rec.id);
      end if;
    end if;
    if rec.days_late = 0 then due_today := due_today + 1; else overdue := overdue + 1; end if;
  end loop;

  -- عدد المتأخرة بلا تحديث — للعرض فقط. لا إشعار للإدارة: التصعيد للمحرّك وفق التسلسل (231).
  select count(*) into stale
    from public.clients c
   where c.follow_up_date is not null and c.follow_up_date < today and public.is_open_stage(c.stage)
     and (c.last_contact_at is null or (c.last_contact_at at time zone 'Asia/Baghdad')::date < c.follow_up_date);

  return jsonb_build_object('ran_at', now(), 'today', today, 'due_today', due_today, 'overdue', overdue,
                            'escalated', stale, 'admins_notified', 0, 'routed_by', 'esc_engine');
end $$;

select cron.schedule('esc-tick', '*/15 * * * *', $$ select public.esc_tick(); $$);

-- أول نبضة الآن: استيراد الحالات (الإرث بلا تصعيد) وبدء العدّ للحديث منها
select public.esc_tick();

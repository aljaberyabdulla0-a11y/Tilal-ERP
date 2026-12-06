-- ============================================================
-- مراقبة meta-leads بعد النشر — قراءة فقط. نجاح HTTP وحده ليس دليلاً: كل سطر هنا يقيس أثراً في القاعدة.
-- ============================================================
select json_build_object(
  -- ١) المجدول: ردود meta-leads (دقائق 07/22/37/52) — المطلوب 200 فقط، بلا 401 "invalid signature"
  'scheduler_http', (select json_agg(x) from (
      select status_code, count(*) n, max(created) last, left(max(content::text), 160) sample
        from net._http_response
       where created > now() - interval '6 hours' and to_char(created, 'MI') in ('07', '22', '37', '52')
       group by 1 order by 1) x),
  'scheduler_runs_6h', (select count(*) from cron.job_run_details d join cron.job j on j.jobid = d.jobid
                         where j.jobname = 'meta-leads-retry' and d.start_time > now() - interval '6 hours'),

  -- ٢) الكنس: lead_sweep_at يتقدّم، ولا أخطاء كنس
  'sweep', (select json_agg(json_build_object('integration', id, 'name', name, 'active', is_active, 'lead_sweep_at', lead_sweep_at))
              from public.mkt_integrations where provider = 'meta'),
  'errors_6h', (select json_agg(json_build_object('at', at, 'stage', context ->> 'stage', 'msg', left(message, 200)) order by at desc)
                  from public.mkt_event_errors where source = 'meta-leads' and at > now() - interval '6 hours'),

  -- ٣) الليدات في السجلّ وحالاتها
  'intake_by_status', (select json_object_agg(status, n) from (
      select status, count(*) n from public.crm_lead_intake where provider = 'meta' group by 1) s),
  'intake_errors', (select json_agg(json_build_object('external_id', external_id, 'attempts', attempts, 'err', left(last_error, 200), 'next', next_retry_at))
                      from public.crm_lead_intake where provider = 'meta' and status = 'خطأ'),

  -- ٤) وصولها إلى CRM: كل صفّ محوَّل له عميل موجود فعلاً وغير محذوف
  'converted_with_live_client', (select count(*) from public.crm_lead_intake i join public.clients c on c.id = i.client_id
                                  where i.provider = 'meta' and i.status = 'مُحوَّل' and c.deleted_at is null),
  'converted_without_client', (select count(*) from public.crm_lead_intake i left join public.clients c on c.id = i.client_id
                                where i.provider = 'meta' and i.status = 'مُحوَّل' and c.id is null),

  -- ٥) لا تكرار: لا ليد Meta مرتين، ولا عميلان بالهاتف نفسه أُنشئا من ليدات Meta
  'dup_external_ids', (select count(*) from (select external_id from public.crm_lead_intake where provider = 'meta'
                                               group by 1 having count(*) > 1) d),
  'dup_clients_by_phone', (select count(*) from (
      select c.phone_key from public.crm_lead_intake i join public.clients c on c.id = i.client_id
       where i.provider = 'meta' and c.deleted_at is null and c.merged_into is null and c.phone_key is not null
       group by c.phone_key having count(distinct c.id) > 1) d),
  'linked_to_existing_client', (select count(*) from public.crm_lead_intake i join public.clients c on c.id = i.client_id
                                 where i.provider = 'meta' and c.created_at < i.received_at - interval '1 minute'),

  -- ٦) ما أنشأه الاستقبال: توزيع وإشعارات
  'owners', (select json_object_agg(coalesce(e.full_name, '— بلا مالك'), n) from (
      select c.owner_id, count(*) n from public.crm_lead_intake i join public.clients c on c.id = i.client_id
       where i.provider = 'meta' group by 1) o left join public.employees e on e.id = o.owner_id),
  'notifications_6h', (select count(*) from public.notifications where created_at > now() - interval '6 hours'
                         and (entity_id in (select client_id from public.crm_lead_intake where provider = 'meta' and client_id is not null)))
);

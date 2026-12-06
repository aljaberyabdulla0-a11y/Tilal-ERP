-- ============================================================
-- بيانات تشغيل وهمية بالشكل الحاليّ للإنتاج (بعد 235s/235t) — لا بيانات حقيقية.
--   • مفتاح handoff_employee_id أُضيف على الإنتاج بياناً بعد الهجرة (F2)؛ يُضاف هنا كي يطابق 235u.
--   • صفحة وتكامل ومحادثة ورسالتان وهمية — كي تُختبر تعبئة 237 لما هو موجود (backfill).
-- ============================================================
insert into public.employees (id, full_name, employee_code, status)
values ('aaaaaaaa-0000-4000-8000-000000000001', 'موظفة متابعة (وهمية)', 'SEED-1', 'active');
insert into public.social_agent_settings (key, value) values ('handoff_employee_id', '"aaaaaaaa-0000-4000-8000-000000000001"');
insert into public.mkt_integrations (id, provider, name, page_ref)
values ('aaaaaaaa-0000-4000-8000-000000000002', 'meta', 'تكامل وهمي', '0000000000');
insert into public.social_agent_pages (page_id, ig_account_id, brand_name, integration_id, assign_to)
values ('0000000000', '1111111111', 'صفحة وهمية', 'aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-0000-4000-8000-000000000001');
insert into public.social_agent_threads (id, platform, page_id, user_ref)
values ('aaaaaaaa-0000-4000-8000-000000000003', 'messenger', '0000000000', 'seed-customer');
insert into public.social_agent_messages (thread_id, direction, external_mid, body)
values ('aaaaaaaa-0000-4000-8000-000000000003', 'in', 'seed.mid.1', 'رسالة وهمية');
insert into public.social_agent_messages (thread_id, direction, body, model)
values ('aaaaaaaa-0000-4000-8000-000000000003', 'out', 'ردّ وهمي', 'claude-sonnet-5-5');

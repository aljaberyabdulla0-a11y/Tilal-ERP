-- ============================================================
-- 251r — التراجع عن 251: حذف دوالّ إضافة صفحات الوكيل وتفعيلها
--
-- الصفحات المسجّلة تبقى كما هي، بحالتها. الصق الملفّ كاملاً في SQL Editor؛ إعادة تطبيقه آمنة.
-- ============================================================
begin;
set local lock_timeout = '3s';
drop function if exists public.ai_page_add(uuid, text, text, uuid[], uuid, uuid);
drop function if exists public.ai_page_set_active(text, boolean);
drop function if exists public.ai_pages_guard();
commit;
select count(*) = 0 as "حُذفت الدوالّ" from pg_proc where pronamespace = 'public'::regnamespace and proname in ('ai_pages_guard', 'ai_page_add', 'ai_page_set_active');

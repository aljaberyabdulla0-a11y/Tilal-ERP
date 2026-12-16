-- ============================================================
-- 250r — التراجع عن 250: حذف دالّة تعديل تعليمات الصفحة
--
-- لا يمسّ التعليمات المحفوظة: ما عُدّل يبقى كما هو. زرّ الحفظ في مركز الذكاء يقول بعدها «غير مفعّل».
-- الصق الملفّ كاملاً في SQL Editor؛ إعادة تطبيقه آمنة.
-- ============================================================
begin;
set local lock_timeout = '3s';
drop function if exists public.ai_page_set_instructions(text, text, text);
commit;
select to_regprocedure('public.ai_page_set_instructions(text,text,text)') is null as "حُذفت الدالّة";

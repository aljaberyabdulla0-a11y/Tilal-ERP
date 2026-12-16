-- ============================================================
-- 250 — تعديل «تعليمات الصفحة» من مركز الذكاء (غير مطبّقة)
--
-- التعليمات هي social_agent_pages.persona: يقرؤها الوكيل مع كل رسالة، فالتعديل يسري من الردّ التالي
-- بلا نشر. كانت تُعدَّل من SQL Editor وحده.
--
-- التغيير: دالّة واحدة جديدة، ai_page_set_instructions. لا جدول ولا عمود ولا سياسة ولا بيانات تتغيّر.
--   • من يملكها: can_manage_lead_intake() بحساب فعّال — من تسمح له سياسة الجدول بالكتابة اليوم نفسه.
--   • p_expected: النصّ الذي رآه المحرّر. إن غيّره غيره في الأثناء تُرفض الكتابة ولا يضيع تعديل أحد.
--   • النصّ الفارغ يزيل التعليمات (null)، فيبقى للوكيل أسلوبه العام وحدوده.
--   • السجلّ: حدث CONFIG_UPDATED بالأطوال فقط؛ والنصّ القديم والجديد كاملان في audit_log (للمدير).
--
-- التطبيق: الصق الملفّ كاملاً في SQL Editor؛ فيه معاملته. إعادة تطبيقه آمنة.
-- الاختبارات: npm run test:sql250   التراجع: sql/250r_ai_page_instructions_rollback.sql
-- الخطة: docs/AI_250_252_CONTROLS.md
-- ============================================================
begin;
set local lock_timeout = '3s';
set local statement_timeout = '30s';

-- ------------------------------------------------------------ 0) فحص مسبق
do $$
declare r text;
begin
  foreach r in array array['can_manage_lead_intake()', 'my_account_active()',
                           'ai_log(text,uuid,uuid,uuid,text,text,jsonb,text,text)'] loop
    if to_regprocedure('public.' || r) is null then raise exception '250: % مفقودة — طبّق 237 أولاً', r; end if;
  end loop;
  -- بلا هذا المحفّز يضيع النصّ القديم عند الحفظ
  if not exists (select 1 from pg_trigger where tgrelid = 'public.social_agent_pages'::regclass
                    and tgname = 'trg_audit_social_agent_pages' and tgenabled <> 'D') then
    raise exception '250: محفّز تدقيق social_agent_pages مفقود أو معطّل';
  end if;
end $$;

-- ------------------------------------------------------------ 1) الدالّة
create or replace function public.ai_page_set_instructions(p_page text, p_instructions text, p_expected text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_old text; v_new text; v_agent uuid;
begin
  if auth.uid() is null then raise exception 'يتطلّب تسجيل الدخول.' using errcode = '42501'; end if;
  if not coalesce(public.my_account_active(), false) then
    raise exception 'لا صلاحية: الحساب غير فعّال.' using errcode = '42501';
  end if;
  if not coalesce(public.can_manage_lead_intake(), false) then
    raise exception 'لا صلاحية لتعديل تعليمات الصفحة.' using errcode = '42501';
  end if;
  v_new := nullif(btrim(replace(coalesce(p_instructions, ''), chr(13), ''), E' \t\n'), '');
  -- الحدّ نفسه في الواجهة (MAX_INSTRUCTIONS): النصّ يُرسَل مع كل ردّ
  if length(v_new) > 6000 then raise exception 'التعليمات أطول من 6000 حرف.'; end if;

  select persona into v_old from public.social_agent_pages where page_id = p_page for update;
  if not found then raise exception 'الصفحة غير موجودة.'; end if;
  if coalesce(v_old, '') <> coalesce(p_expected, '') then
    raise exception 'تغيّرت التعليمات بعد فتحها للتعديل.';
  end if;

  if v_new is distinct from v_old then
    perform set_config('tilal.ai_rpc', 'on', true);   -- حدث الدالّة يكفي، لا حدث المحفّز معه
    update public.social_agent_pages set persona = v_new where page_id = p_page;
    perform set_config('tilal.ai_rpc', '', true);
    select id into v_agent from public.ai_agents where runtime = 'social-agent-v5' limit 1;
    perform public.ai_log('CONFIG_UPDATED', v_agent, null, null, 'employee', null,
                          jsonb_build_object('table', 'social_agent_pages', 'op', 'UPDATE', 'page_id', p_page, 'field', 'persona',
                                             'from_length', coalesce(length(v_old), 0), 'to_length', coalesce(length(v_new), 0)));
  end if;
  return jsonb_build_object('page_id', p_page, 'persona', v_new);
end $$;

comment on function public.ai_page_set_instructions(text, text, text) is
  'يعدّل تعليمات الصفحة (persona) إن لم تتغيّر منذ رآها المحرّر. can_manage_lead_intake بحساب فعّال.';

revoke all on function public.ai_page_set_instructions(text, text, text) from public, anon;
grant execute on function public.ai_page_set_instructions(text, text, text) to authenticated;

commit;

-- النتيجة: صفّ واحد. العمودان الأول والثاني true
select p.prosecdef and p.proconfig = array['search_path=public'] as "الدالّة موجودة ومحميّة",
       has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') as "للمسجَّلين وحدهم",
       (select value = 'false'::jsonb from public.social_agent_settings where key = 'enabled') as "الوكيل متوقّف"
  from pg_proc p where p.oid = to_regprocedure('public.ai_page_set_instructions(text,text,text)');

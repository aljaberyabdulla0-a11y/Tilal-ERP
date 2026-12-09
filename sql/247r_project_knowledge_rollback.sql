-- ============================================================
-- 247r: التراجع عن 247 (بنك معلومات المشاريع)
--
-- يعيد البنية إلى ما قبل 247 تماماً. social_agent_kb لم يُمسّ في 247 فلا شيء يُعاد إليه.
--
-- ⚠️ يرفض إن كُتب في البنك شيء غير المنسوخ من social_agent_kb أو عُدّل المنسوخ بعد النسخ، لأن الحذف يُضيّعه.
--    للتراجع رغم ذلك (بعد حفظ نسخة): set local tilal.rollback_247_force = 'on'; في نفس المعاملة.
-- التطبيق: معاملة واحدة. إعادة التطبيق آمنة.
-- ============================================================

do $$
declare n int;
begin
  if to_regclass('public.project_knowledge') is null then return; end if;
  if coalesce(current_setting('tilal.rollback_247_force', true), '') = 'on' then return; end if;
  select count(*) into n from public.project_knowledge
   where source_kb_id is null or updated_by is not null;
  if n > 0 then
    raise exception '247r: % مدخلاً كُتب أو عُدّل في بنك المعلومات بعد 247 — الحذف يضيّعه. احفظ نسخة ثم set local tilal.rollback_247_force = ''on''', n;
  end if;
end $$;

drop function if exists public.agent_project_knowledge(uuid[]);
drop function if exists public.project_kb_units_text(uuid, boolean);
drop function if exists public.project_kb_plan_text(uuid);
drop function if exists public.project_kb_money(numeric);
drop function if exists public.project_kb_pct(numeric);
drop table if exists public.project_knowledge;            -- ومعه سياساته ومحفّزاته وفهرسه
drop function if exists public.project_knowledge_can_edit(uuid);
drop function if exists public.project_knowledge_stamp();
alter table public.projects drop column if exists kb_agent_unit_prices;

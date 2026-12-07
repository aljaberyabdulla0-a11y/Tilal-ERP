-- ============================================================
-- 235t — نسخة أرشيفية حرفية (الخطوة صفر، ٢٠٢٦-١٢-٠٦)
--
-- طُبّقت على الإنتاج مباشرةً في ٢٠٢٦-١٢-٠٣ خارج المستودع:
--   supabase_migrations.schema_migrations  version = 20261203083314  name = social_agent_pages
-- النصّ أدناه منسوخ حرفياً من عمود statements في ذلك الصف — لا تعديل.
--
-- ⚠️ لا تُعِد تطبيقه. التحقّق: sql/235u_social_agent_snapshot_check.sql
-- ============================================================

-- More than one page (Tilal, Lamac, ...): each page has its own identity, scope, token and recipient.
create table public.social_agent_pages (
  page_id            text primary key,                  -- Facebook page id
  ig_account_id      text unique,                       -- the Instagram account linked to it (if any)
  brand_name         text not null,                     -- the name the Agent speaks with: «تلال العقارية» / «أبراج لماك»
  persona            text,                              -- additional instructions specific to this page (tone, greeting, restrictions)
  project_ids        uuid[],                            -- the projects it talks about. null = all projects with KB entries
  default_project_id uuid references public.projects(id),  -- the lead's project when the customer doesn't specify one
  integration_id     uuid references public.mkt_integrations(id),  -- the page token in Vault
  assign_to          uuid references public.employees(id),         -- null = the distribution rules (social media ← Malak)
  is_active          boolean not null default true,
  created_at         timestamptz not null default now()
);
comment on table public.social_agent_pages is
  'صفحات التواصل التي يردّ عليها الـAgent. كل صفحة بهويتها ومشاريعها ورمزها. صفحة غير مسجّلة هنا لا يُردّ عليها.';

alter table public.social_agent_threads
  add constraint social_agent_threads_page_fk foreign key (page_id) references public.social_agent_pages(page_id);

alter table public.social_agent_pages enable row level security;
create policy social_pages_read  on public.social_agent_pages for select to authenticated using (public.can_manage_lead_intake());
create policy social_pages_write on public.social_agent_pages for all to authenticated
  using (public.can_manage_lead_intake()) with check (public.can_manage_lead_intake());

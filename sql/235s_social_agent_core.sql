-- ============================================================
-- 235s — نسخة أرشيفية حرفية (الخطوة صفر، ٢٠٢٦-١٢-٠٦)
--
-- طُبّقت على الإنتاج مباشرةً في ٢٠٢٦-١٢-٠٣ خارج المستودع:
--   supabase_migrations.schema_migrations  version = 20261203082712  name = social_agent_core
-- النصّ أدناه منسوخ حرفياً من عمود statements في ذلك الصف — لا تعديل.
--
-- ⚠️ لا تُعِد تطبيقه: الجداول موجودة (create table بلا if not exists ⇒ يفشل).
-- التحقّق من مطابقة الإنتاج لهذا الملف: sql/235u_social_agent_snapshot_check.sql
-- ============================================================

-- Social media agent: replies to messages on Messenger/Instagram and hands the lead to sales via crm_lead_intake.
-- It doesn't write to clients directly: the gateway (intake_lead) handles normalisation, duplication and distribution.

create table public.social_agent_threads (
  id               uuid primary key default gen_random_uuid(),
  platform         text not null check (platform in ('messenger','instagram')),
  page_id          text not null,
  user_ref         text not null,               -- PSID / IGSID
  user_name        text,
  status           text not null default 'bot' check (status in ('bot','human','closed')),
  project_id       uuid references public.projects(id),
  lead_intake_id   uuid references public.crm_lead_intake(id),
  client_id        uuid references public.clients(id),
  last_user_msg_at timestamptz,
  last_bot_msg_at  timestamptz,
  handed_off_at    timestamptz,
  created_at       timestamptz not null default now(),
  unique (platform, page_id, user_ref)
);
comment on table public.social_agent_threads is
  'محادثة لكل شخص على كل منصة. status: bot = الـAgent يردّ، human = موظف استلم فيسكت الـAgent، closed = منتهية. الليد يُكتب في crm_lead_intake مرة واحدة (lead_intake_id).';

create table public.social_agent_messages (
  id           uuid primary key default gen_random_uuid(),
  thread_id    uuid not null references public.social_agent_threads(id) on delete cascade,
  direction    text not null check (direction in ('in','out')),
  external_mid text unique,                     -- Meta message id: Meta resends, so it is not saved twice
  body         text not null,
  tool_calls   jsonb,
  model        text,
  tokens_in    integer,
  tokens_out   integer,
  created_at   timestamptz not null default now()
);
create index social_agent_messages_thread_idx on public.social_agent_messages (thread_id, created_at);

create table public.social_agent_kb (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid references public.projects(id),  -- null = general company information
  topic       text not null,                         -- e.g. «خطة الدفع»، «المساحات»، «الموقع»
  content     text not null,
  is_active   boolean not null default true,
  updated_at  timestamptz not null default now(),
  updated_by  uuid
);
comment on table public.social_agent_kb is
  'ما يعرفه الـAgent وحده. لا يجيب عن سعر أو مساحة ليست هنا — يحوّل لموظف. يملؤها التسويق/المبيعات.';

create table public.social_agent_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.social_agent_settings (key, value) values
  ('enabled', 'true'),
  ('model', '"claude-sonnet-5-5"'),
  ('max_history', '20'),
  ('handoff_reply', '"تمام، وصلت معلوماتك لفريق المبيعات وراح يتواصلون وياك بأقرب وقت إن شاء الله 🌿"');

-- Security: the function (service_role) writes everything. Reading for whoever manages the lead gateway.
alter table public.social_agent_threads  enable row level security;
alter table public.social_agent_messages enable row level security;
alter table public.social_agent_kb       enable row level security;
alter table public.social_agent_settings enable row level security;

create policy social_threads_read  on public.social_agent_threads  for select to authenticated using (public.can_manage_lead_intake());
create policy social_msgs_read     on public.social_agent_messages for select to authenticated using (public.can_manage_lead_intake());
create policy social_settings_read on public.social_agent_settings for select to authenticated using (public.can_manage_lead_intake());
create policy social_kb_read       on public.social_agent_kb       for select to authenticated using (public.can_manage_lead_intake());
create policy social_kb_write      on public.social_agent_kb       for all    to authenticated
  using (public.can_manage_lead_intake()) with check (public.can_manage_lead_intake());

-- An employee takes over the conversation manually: the Agent goes quiet
create or replace function public.social_agent_takeover(p_thread uuid, p_back_to_bot boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_manage_lead_intake() then raise exception 'لا صلاحية.'; end if;
  update public.social_agent_threads
     set status = case when p_back_to_bot then 'bot' else 'human' end
   where id = p_thread;
end $$;

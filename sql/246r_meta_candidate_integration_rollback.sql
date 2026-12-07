-- ============================================================
-- 246r: roll back 246 (candidate integration). One transaction. Safe to run twice.
--
-- Before running: decide what happens to any candidate integration that was created.
--   • After rollback the candidate stays as an ordinary integration row that is disabled (is_active = false),
--     with its token in Vault. Nothing reads it: every reader filters by is_active = true.
--   • To delete it too, run this first (deleting the row also removes its row in mkt_integration_secrets,
--     via on delete cascade):
--       delete from public.mkt_integrations where is_candidate and not is_active;
--     The Vault secret itself (name mkt_integration_<id>) stays orphaned, exactly as when any integration is
--     deleted today. To remove it: delete from vault.secrets where name = 'mkt_integration_<id>';
--
-- The current integration (تلال ماسنجر) is not touched by 246 or by this rollback.
-- ============================================================

drop function if exists public.mkt_integration_token_status(uuid);
drop function if exists public.mkt_check_integration_token(uuid);
drop function if exists public.mkt_create_candidate_integration(text, text, text);

drop trigger if exists trg_mkt_integrations_candidate_guard on public.mkt_integrations;
drop function if exists public.mkt_integrations_candidate_guard();

drop index if exists public.mkt_integrations_one_candidate_per_page;
alter table public.mkt_integrations drop constraint if exists mkt_integrations_candidate_meta;
alter table public.mkt_integrations drop constraint if exists mkt_integrations_candidate_inactive;

alter table public.mkt_integration_secrets drop column if exists check_result;
alter table public.mkt_integration_secrets drop column if exists checked_set_at;
alter table public.mkt_integration_secrets drop column if exists checked_at;
alter table public.mkt_integration_secrets drop column if exists check_for_set_at;
alter table public.mkt_integration_secrets drop column if exists check_requested_by;
alter table public.mkt_integration_secrets drop column if exists check_requested_at;
alter table public.mkt_integration_secrets drop column if exists check_request_id;

alter table public.mkt_integrations drop column if exists ig_ref;
alter table public.mkt_integrations drop column if exists is_candidate;

-- ============================================================
-- 246: Meta candidate integration ("مرشّح"), a second Meta integration for the same page, which stays disabled
--
-- Purpose: let the marketing manager create a second Meta integration for the page that is already connected
-- (e.g. «Tilal Meta Candidate» for page 616439258208904), save a new token for it in Vault, and check the token
-- (debug_token), while the current integration (تلال ماسنجر, c4b062d0) keeps working unchanged. Switching from
-- one to the other is a separate step, with its own approval. It is NOT in this file.
--
-- Additions only. Nothing is dropped or renamed, and no existing function is changed:
--   mkt_set_integration_secret, mkt_integration_secret and mkt_has_integration_secret stay as they are.
--   ١) mkt_integrations.is_candidate (default false: every existing row is a normal integration)
--      and mkt_integrations.ig_ref (the Instagram account, for reference only; nothing reads it).
--   ٢) A guard in the database, not only in the UI:
--        • CHECK: a candidate can never be active. Every reader filters by is_active = true
--          (meta-leads pickIntegration and retry, the marketing-sync schedule, mkt_run_automation,
--          lead_hub_summary), so a candidate is never chosen.
--        • A trigger: is_candidate cannot change after insert. Promoting a candidate is a separate, later
--          migration that the owner approves, not something done from the screen or the API.
--        • A candidate is Meta only, and there is at most one per page.
--   ٣) The token-check result, in mkt_integration_secrets (RLS on, no policies). The UI cannot read it
--      or forge a «صالح». It applies to one particular token: when the token is replaced
--      (set_at changes), the state goes back to «غير مفحوص» without any trigger.
--   ٤) Functions (EXECUTE for authenticated explicitly; the public default is postgres and service_role only):
--        mkt_create_candidate_integration(name, page, ig)  ← marketing manager / admin
--        mkt_check_integration_token(integration)          ← marketing manager / admin, candidate only.
--          One GET to graph.facebook.com/debug_token through pg_net, only when the button is pressed.
--          Saving a token sends nothing.
--        mkt_integration_token_status(integration)         ← marketing team. Collects the reply when it
--          arrives, and returns the state, the permission names and the page. Never the token.
--        mkt_token_check_cleanup(request) (internal): deletes the request from net.http_request_queue and its reply
--          from net._http_response at every ending, so no token request stays after the check.
--
-- What it does not do:
--   • It does not touch the current integration's row, its secret, or social_agent_pages.integration_id.
--   • It does not change any edge function, cron, webhook or Meta setting.
--   • It does not activate or switch anything.
--
-- Applying: one transaction. Re-applying is safe (if not exists / create or replace / drop … if exists).
-- Tests: sql/246b_meta_candidate_integration_tests.sql   Rollback: sql/246r_meta_candidate_integration_rollback.sql
-- Isolated environment: npm run test:sql246  (PGlite with a structural copy of production, sql/isolated/)
-- ✅ APPLIED to production (before 2026-12-07; every object verified present on 2026-12-07) and recorded in
--    supabase_migrations.schema_migrations as version 20261207163000 '246_meta_candidate_integration'.
-- ============================================================

-- ------------------------------------------------------------ 0) Pre-check
do $$
declare missing text[] := '{}'; r text;
begin
  foreach r in array array['mkt_integrations','mkt_integration_secrets','social_agent_pages','audit_log'] loop
    if to_regclass('public.' || r) is null then missing := missing || r; end if;
  end loop;
  foreach r in array array['is_marketing_manager()','can_read_marketing()','mkt_set_integration_secret(uuid,text)'] loop
    if to_regprocedure('public.' || r) is null then missing := missing || r; end if;
  end loop;
  if to_regclass('vault.decrypted_secrets') is null then missing := missing || 'vault.decrypted_secrets'::text; end if;
  if to_regprocedure('net.http_get(text,jsonb,jsonb,integer)') is null then missing := missing || 'net.http_get'::text; end if;
  if to_regclass('net._http_response') is null then missing := missing || 'net._http_response'::text; end if;
  if cardinality(missing) > 0 then
    raise exception '246: missing dependencies: %', array_to_string(missing, ', ');
  end if;
end $$;

-- ------------------------------------------------------------ 1) Columns
alter table public.mkt_integrations add column if not exists is_candidate boolean not null default false;
alter table public.mkt_integrations add column if not exists ig_ref text;
comment on column public.mkt_integrations.is_candidate is
  'تكامل مرشّح (246): يُنشأ معطّلاً ولا يُفعَّل أبداً (قيد mkt_integrations_candidate_inactive). يُختبر رمزه دون أن يمسّ التكامل الحالي. الترقية خطوة منفصلة معتمدة.';
comment on column public.mkt_integrations.ig_ref is
  'معرّف حساب Instagram المرتبط بالصفحة — مرجع للعرض (246). لا تقرؤه دالّة حافة.';

-- ------------------------------------------------------------ 2) The guard
alter table public.mkt_integrations drop constraint if exists mkt_integrations_candidate_inactive;
alter table public.mkt_integrations add constraint mkt_integrations_candidate_inactive
  check (not (is_candidate and is_active));
alter table public.mkt_integrations drop constraint if exists mkt_integrations_candidate_meta;
alter table public.mkt_integrations add constraint mkt_integrations_candidate_meta
  check (not is_candidate or (provider = 'meta' and page_ref is not null));
create unique index if not exists mkt_integrations_one_candidate_per_page
  on public.mkt_integrations (provider, page_ref) where is_candidate;

create or replace function public.mkt_integrations_candidate_guard()
returns trigger language plpgsql set search_path = public as $fn$
begin
  if new.is_candidate is distinct from old.is_candidate then
    raise exception 'لا يُغيَّر نوع التكامل (مرشّح/عادي) بعد إنشائه — ترقية المرشّح خطوة منفصلة معتمدة'
      using errcode = '42501';
  end if;
  return new;
end $fn$;
revoke all on function public.mkt_integrations_candidate_guard() from public, anon, authenticated;

drop trigger if exists trg_mkt_integrations_candidate_guard on public.mkt_integrations;
create trigger trg_mkt_integrations_candidate_guard
  before update of is_candidate on public.mkt_integrations
  for each row execute function public.mkt_integrations_candidate_guard();

-- ------------------------------------------------------------ 3) Check result (closed table: RLS with no policies)
alter table public.mkt_integration_secrets add column if not exists check_request_id   bigint;
alter table public.mkt_integration_secrets add column if not exists check_requested_at timestamptz;
alter table public.mkt_integration_secrets add column if not exists check_requested_by uuid;
alter table public.mkt_integration_secrets add column if not exists check_for_set_at   timestamptz;
alter table public.mkt_integration_secrets add column if not exists checked_at         timestamptz;
alter table public.mkt_integration_secrets add column if not exists checked_set_at     timestamptz;
alter table public.mkt_integration_secrets add column if not exists check_result       jsonb;
comment on column public.mkt_integration_secrets.checked_set_at is
  'set_at للرمز الذي فُحص (246). إن اختلف عن set_at الحالي فالرمز بُدِّل بعد الفحص ⇒ «غير مفحوص».';
comment on column public.mkt_integration_secrets.check_result is
  'نتيجة debug_token منقّاة (246): صلاحية/نوع/تطبيق/صفحة/أسماء الصلاحيات/الانتهاء/الخطأ. لا رمز ولا user_id.';

-- ------------------------------------------------------------ 4) Create a candidate
create or replace function public.mkt_create_candidate_integration(
  p_name text, p_page_ref text, p_ig_ref text default null
) returns uuid language plpgsql security definer set search_path = public as $fn$
declare v_id uuid; v_page text := btrim(coalesce(p_page_ref, '')); v_ig text := nullif(btrim(coalesce(p_ig_ref, '')), '');
begin
  if not public.is_marketing_manager() then raise exception 'إنشاء التكامل المرشّح لمدير التسويق' using errcode = '42501'; end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'اسم التكامل مطلوب'; end if;
  if v_page !~ '^[0-9]{5,30}$' then raise exception 'معرّف صفحة فيسبوك أرقام فقط'; end if;
  if v_ig is not null and v_ig !~ '^[0-9]{5,30}$' then raise exception 'معرّف Instagram أرقام فقط'; end if;
  if exists (select 1 from public.mkt_integrations where provider = 'meta' and page_ref = v_page and is_candidate) then
    raise exception 'يوجد تكامل مرشّح لهذه الصفحة — عدّله أو أدخل له رمزاً جديداً';
  end if;

  insert into public.mkt_integrations
    (provider, name, page_ref, ig_ref, is_candidate, is_active, status, sync_frequency, auth_type, mapping)
  values ('meta', btrim(p_name), v_page, v_ig, true, false, 'غير متصل', 'يدوي', 'token', '{}'::jsonb)
  returning id into v_id;
  return v_id;
end $fn$;

-- ------------------------------------------------------------ 4b) Clean up a check request in pg_net
-- The request carries the token in its parameters (debug_token requires input_token in the URL). pg_net's worker
-- deletes the row from net.http_request_queue as soon as it sends it (seconds). The reply (net._http_response:
-- debug_token data, without the token) stays up to pg_net.ttl (6 hours on production). Cleanup on every ending
-- (result collected, no reply, token replaced, new check):
--   • net.http_request_queue: deleted. A request not yet sent never leaves, and its token does not stay in the queue.
--   • net._http_response: deleted after its cleaned result is copied into check_result.
-- Internal: no user can execute it (revoke from public/anon/authenticated).
create or replace function public.mkt_token_check_cleanup(p_req bigint)
returns void language plpgsql security definer set search_path = public as $fn$
begin
  if p_req is null then return; end if;
  delete from net.http_request_queue where id = p_req;
  delete from net._http_response where id = p_req;
end $fn$;
revoke all on function public.mkt_token_check_cleanup(bigint) from public, anon, authenticated;

-- ------------------------------------------------------------ 5) Check the token: one GET to debug_token, on request only
create or replace function public.mkt_check_integration_token(p_integration uuid)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  i public.mkt_integrations%rowtype;
  s public.mkt_integration_secrets%rowtype;
  v_req bigint;
begin
  if not public.is_marketing_manager() then raise exception 'فحص الرمز لمدير التسويق' using errcode = '42501'; end if;
  select * into i from public.mkt_integrations where id = p_integration;
  if not found then raise exception 'التكامل غير موجود'; end if;
  -- The check from here covers the candidate only: the current integration and its token are not touched in this phase
  if not i.is_candidate or i.is_active then
    raise exception 'الفحص من هنا للتكامل المرشّح المعطّل فقط' using errcode = '42501';
  end if;

  select * into s from public.mkt_integration_secrets where integration_id = p_integration for update;
  if not found then raise exception 'لا رمز محفوظ لهذا التكامل — «أدخل رمزاً جديداً» أولاً'; end if;
  if s.check_request_id is not null and s.check_requested_at > now() - interval '1 minute' then
    raise exception 'فحصٌ جارٍ — انتظر النتيجة';
  end if;
  perform public.mkt_token_check_cleanup(s.check_request_id);   -- an older request with no result: it does not stay or go out

  -- The token stays inside the database: read from Vault and passed straight to pg_net. It is never in any return value.
  select net.http_get(
           url := 'https://graph.facebook.com/v21.0/debug_token',
           params := jsonb_build_object('input_token', ds.decrypted_secret, 'access_token', ds.decrypted_secret),
           headers := '{}'::jsonb,
           timeout_milliseconds := 10000)
    into v_req
    from vault.decrypted_secrets ds
   where ds.id = s.vault_secret_id;
  if v_req is null then raise exception 'تعذّرت قراءة الرمز من Vault'; end if;

  update public.mkt_integration_secrets
     set check_request_id = v_req, check_requested_at = now(), check_requested_by = auth.uid(),
         check_for_set_at = s.set_at
   where integration_id = p_integration;
  return jsonb_build_object('state', 'قيد الفحص');
end $fn$;

-- ------------------------------------------------------------ 6) The check status (collects the reply when it arrives)
create or replace function public.mkt_integration_token_status(p_integration uuid)
returns jsonb language plpgsql security definer set search_path = public as $fn$
declare
  i public.mkt_integrations%rowtype;
  s public.mkt_integration_secrets%rowtype;
  r record;
  body jsonb; d jsonb; res jsonb;
  scopes text[]; v_missing_msg text[]; v_missing_leads text[];
  need_msg   constant text[] := array['pages_messaging','pages_manage_metadata','pages_show_list','instagram_basic','instagram_manage_messages'];
  need_leads constant text[] := array['leads_retrieval','pages_manage_ads','pages_read_engagement'];
  v_state text; v_exp bigint;
begin
  if not (public.can_read_marketing() or public.is_marketing_manager()) then
    raise exception 'لفريق التسويق' using errcode = '42501';
  end if;
  select * into i from public.mkt_integrations where id = p_integration;
  if not found then raise exception 'التكامل غير موجود'; end if;

  select * into s from public.mkt_integration_secrets where integration_id = p_integration;
  if not found then
    return jsonb_build_object('state', 'لا رمز', 'token_saved', false, 'page_ref', i.page_ref);
  end if;

  -- (a) Collect a pending request
  if s.check_request_id is not null then
    if s.check_for_set_at is distinct from s.set_at then
      -- The token was replaced after the request: its result is not for this token (and the old token's request is deleted)
      perform public.mkt_token_check_cleanup(s.check_request_id);
      update public.mkt_integration_secrets set check_request_id = null
       where integration_id = p_integration and check_request_id = s.check_request_id;
      s.check_request_id := null;
    else
      select status_code, content, timed_out, error_msg into r from net._http_response where id = s.check_request_id;
      if found then
        begin body := r.content::jsonb; exception when others then body := null; end;
        d := body -> 'data';
        res := jsonb_strip_nulls(jsonb_build_object(
          'http_status', r.status_code,
          'is_valid', (d ->> 'is_valid')::boolean,
          'type', d ->> 'type',
          'app_id', d ->> 'app_id',
          'application', d ->> 'application',
          'profile_id', d ->> 'profile_id',
          'scopes', case when jsonb_typeof(d -> 'scopes') = 'array' then d -> 'scopes' end,
          'expires_at', d ->> 'expires_at',
          'data_access_expires_at', d ->> 'data_access_expires_at',
          'error', left(coalesce(d -> 'error' ->> 'message', body -> 'error' ->> 'message', r.error_msg,
                                 case when r.timed_out then 'انتهت مهلة الاتصال بـMeta' end,
                                 case when body is null then 'ردّ غير مفهوم من Meta' end), 300),
          'error_code', coalesce(d -> 'error' ->> 'code', body -> 'error' ->> 'code')));
        update public.mkt_integration_secrets
           set check_result = res, checked_at = now(), checked_set_at = s.check_for_set_at, check_request_id = null
         where integration_id = p_integration and check_request_id = s.check_request_id;
        perform public.mkt_token_check_cleanup(s.check_request_id);   -- the raw reply does not stay in net._http_response
        s.check_result := res; s.checked_at := now(); s.checked_set_at := s.check_for_set_at; s.check_request_id := null;
      elsif s.check_requested_at < now() - interval '2 minutes' then
        res := jsonb_build_object('error', 'لا ردّ من Meta خلال دقيقتين — أعد الفحص');
        update public.mkt_integration_secrets
           set check_result = res, checked_at = now(), checked_set_at = s.check_for_set_at, check_request_id = null
         where integration_id = p_integration and check_request_id = s.check_request_id;
        perform public.mkt_token_check_cleanup(s.check_request_id);   -- not sent after two minutes ⇒ it does not go out later
        s.check_result := res; s.checked_at := now(); s.checked_set_at := s.check_for_set_at; s.check_request_id := null;
      end if;
    end if;
  end if;

  -- (b) The state
  res := s.check_result;
  if s.check_request_id is not null then
    v_state := 'قيد الفحص'; res := null;   -- an older result does not show while a new check is running
  elsif s.checked_set_at is null or s.checked_set_at is distinct from s.set_at or res is null then
    v_state := 'غير مفحوص'; res := null;
  elsif res ? 'error' and coalesce((res ->> 'is_valid')::boolean, false) = false and res ->> 'type' is null then
    v_state := 'فشل الفحص';
  else
    v_exp := nullif(res ->> 'expires_at', '')::bigint;
    scopes := array(select jsonb_array_elements_text(coalesce(res -> 'scopes', '[]'::jsonb)));
    v_missing_msg   := array(select x from unnest(need_msg) x where x <> all (scopes));
    v_missing_leads := array(select x from unnest(need_leads) x where x <> all (scopes));
    if coalesce((res ->> 'is_valid')::boolean, false) = false
       or res ->> 'type' is distinct from 'PAGE'
       or res ->> 'profile_id' is distinct from i.page_ref
       or (v_exp is not null and v_exp > 0 and to_timestamp(v_exp) < now()) then
      v_state := 'غير صالح';
    elsif cardinality(v_missing_msg) + cardinality(v_missing_leads) > 0 then
      v_state := 'صالح — صلاحيات ناقصة';
    else
      v_state := 'صالح';
    end if;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'state', v_state,
    'token_saved', true,
    'token_saved_at', s.set_at,
    'checked_at', case when res is not null then s.checked_at end,
    'page_ref', i.page_ref,
    'page_matches', case when res ? 'profile_id' then res ->> 'profile_id' = i.page_ref end,
    'type', res ->> 'type',
    'app_id', res ->> 'app_id',
    'application', res ->> 'application',
    'scopes', res -> 'scopes',
    'missing_messaging', case when res is not null and v_state not in ('فشل الفحص') then to_jsonb(v_missing_msg) end,
    'missing_leads', case when res is not null and v_state not in ('فشل الفحص') then to_jsonb(v_missing_leads) end,
    'expires_at', res ->> 'expires_at',
    'data_access_expires_at', res ->> 'data_access_expires_at',
    'error', res ->> 'error',
    'error_code', res ->> 'error_code'));
end $fn$;

-- ------------------------------------------------------------ 7) Permissions
revoke all on function public.mkt_create_candidate_integration(text, text, text) from public, anon;
revoke all on function public.mkt_check_integration_token(uuid)               from public, anon;
revoke all on function public.mkt_integration_token_status(uuid)              from public, anon;
grant execute on function public.mkt_create_candidate_integration(text, text, text) to authenticated;
grant execute on function public.mkt_check_integration_token(uuid)               to authenticated;
grant execute on function public.mkt_integration_token_status(uuid)              to authenticated;

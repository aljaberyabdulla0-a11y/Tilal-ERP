-- ============================================================
-- 246b: tests for 246 (Meta candidate integration)
--
-- One block that always ends in an exception, so everything it writes is rolled back:
--   ROLLBACK_OK | …   all cases passed
--   FAILED | …        names the failed cases
--
-- Written for the isolated environment (sql/isolated: clone_base + clone_marketing, where Vault and pg_net are
-- stubs). It creates its own fake data; no real data and no real token. net.http_get there only records the
-- request, and the test writes the reply into net._http_response itself, as pg_net would. Nothing goes out to Meta.
-- Users: authenticated + request.jwt.claims, so RLS really applies (not postgres, which bypasses it).
-- ============================================================

create or replace function pg_temp.as_user(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;

create or replace function pg_temp.as_owner() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;

grant execute on function pg_temp.as_user(uuid), pg_temp.as_owner() to public;

do $$
declare
  f text[] := '{}';
  n int; v jsonb; s text; b boolean; outs text := '';
  -- accounts: marketing manager, marketing specialist (team member), plain employee, admin
  u_mgr uuid := gen_random_uuid(); u_mkt uuid := gen_random_uuid(); u_emp uuid := gen_random_uuid(); u_admin uuid := gen_random_uuid();
  e_mgr uuid := gen_random_uuid(); e_mkt uuid := gen_random_uuid(); e_emp uuid := gen_random_uuid();
  -- the current integration (like «تلال ماسنجر») and another one (Google)
  i_cur uuid := gen_random_uuid(); i_google uuid := gen_random_uuid(); i_cand uuid; i_x uuid;
  v_page constant text := '616439258208904';
  v_ig   constant text := '17841480524546290';
  tok_cur  constant text := 'CURRENT-PAGE-TOKEN-246b-aaaaaaaaaaaa';
  tok_cand constant text := 'CANDIDATE-TOKEN-246b-bbbbbbbbbbbbbbbb';
  tok_cand2 constant text := 'CANDIDATE-TOKEN-246b-REPLACED-cccccc';
  snap_before jsonb; snap_after jsonb; q0 int; v_req bigint;
  ok_scopes constant jsonb := '["pages_messaging","pages_manage_metadata","pages_show_list","instagram_basic","instagram_manage_messages","leads_retrieval","pages_manage_ads","pages_read_engagement","public_profile"]';
begin
  -- ===================================================== Fake data (as owner)
  insert into auth.users (id) values (u_mgr), (u_mkt), (u_emp), (u_admin);
  insert into public.profiles (id, role, role_code) values
    (u_mgr, 'employee', 'marketing_manager'), (u_mkt, 'employee', 'marketing_employee'),
    (u_emp, 'employee', 'employee'), (u_admin, 'admin', 'admin');
  insert into public.employees (id, user_id, full_name, employee_code, status) values
    (e_mgr, u_mgr, 'مديرة تسويق 246b', 'T246-1', 'active'),
    (e_mkt, u_mkt, 'أخصائي تسويق 246b', 'T246-2', 'active'),
    (e_emp, u_emp, 'موظف 246b', 'T246-3', 'active');
  insert into public.mkt_team (employee_id, mkt_role) values (e_mgr, 'مدير التسويق'), (e_mkt, 'أخصائي تسويق');

  -- The seed integration in the clone takes the (meta, '') slot of the unique index: give it an account so the
  -- current integration can be like production (account_ref null).
  update public.mkt_integrations set account_ref = 'act_seed_other' where id = 'aaaaaaaa-0000-4000-8000-000000000002';
  insert into public.mkt_integrations (id, provider, name, page_ref, is_active, sync_frequency, mapping) values
    (i_cur, 'meta', 'تلال ماسنجر (246b)', v_page, true, 'يدوي', '{"usd_rate":1520}'),
    (i_google, 'google_ads', 'Google (246b)', null, true, 'يومي', '{}');
  insert into public.social_agent_pages (page_id, ig_account_id, brand_name, integration_id)
  values (v_page, v_ig, 'تلال العقارية', i_cur);
  perform pg_temp.as_user(u_mgr);
  perform public.mkt_set_integration_secret(i_cur, tok_cur);
  perform pg_temp.as_owner();

  -- A snapshot of everything outside the candidate: its later copy must match it exactly (T10)
  select jsonb_build_object(
    'integrations', (select jsonb_agg(to_jsonb(i) - 'is_candidate' - 'ig_ref' order by i.id) from public.mkt_integrations i),
    'secrets', (select jsonb_agg(jsonb_build_object('i', s.integration_id, 'v', s.vault_secret_id, 'at', s.set_at, 'by', s.set_by) order by s.integration_id)
                  from public.mkt_integration_secrets s),
    'vault', (select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'secret', md5(secret)) order by id) from vault.secrets),
    'pages', (select jsonb_agg(to_jsonb(p) order by p.page_id) from public.social_agent_pages p))
  into snap_before;
  select count(*) into q0 from net.http_request_queue;

  -- ===================================================== T1 Structure and permissions
  select count(*) into n from public.mkt_integrations where is_candidate;
  if n <> 0 then f := f || 'T1.1 an existing integration became a candidate'::text; end if;
  if not has_function_privilege('authenticated', 'public.mkt_create_candidate_integration(text,text,text)', 'execute')
     or not has_function_privilege('authenticated', 'public.mkt_check_integration_token(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.mkt_integration_token_status(uuid)', 'execute')
     or has_function_privilege('anon', 'public.mkt_create_candidate_integration(text,text,text)', 'execute')
     or has_function_privilege('anon', 'public.mkt_check_integration_token(uuid)', 'execute')
     or has_function_privilege('anon', 'public.mkt_integration_token_status(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.mkt_integration_secret(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.mkt_token_check_cleanup(bigint)', 'execute')
     or has_function_privilege('anon', 'public.mkt_token_check_cleanup(bigint)', 'execute') then
    f := f || 'T1.2 execute privileges are not the intended minimum'::text;
  end if;

  -- ===================================================== T2 A non-authorised user cannot create, enter a token or check
  perform pg_temp.as_user(u_emp);
  begin perform public.mkt_create_candidate_integration('x', v_page, null); f := f || 'T2.1 an employee created a candidate'::text; raise exception 'UNDO';
  exception when insufficient_privilege or raise_exception then null; end;
  perform pg_temp.as_user(u_mkt);
  begin perform public.mkt_create_candidate_integration('x', v_page, null); f := f || 'T2.2 a marketing specialist (not manager) created a candidate'::text; raise exception 'UNDO';
  exception when insufficient_privilege or raise_exception then null; end;
  perform pg_temp.as_owner();

  -- ===================================================== T3 Creation by the marketing manager: disabled, candidate
  perform pg_temp.as_user(u_mgr);
  i_cand := public.mkt_create_candidate_integration('Tilal Meta Candidate', v_page, v_ig);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  perform pg_temp.as_owner();
  select count(*) into n from public.mkt_integrations
   where id = i_cand and is_candidate and not is_active and provider = 'meta' and page_ref = v_page and ig_ref = v_ig
     and status = 'غير متصل' and sync_frequency = 'يدوي' and name = 'Tilal Meta Candidate' and created_by = u_mgr;
  if n <> 1 then f := f || 'T3.1 candidate row is not as intended'::text; end if;
  if v ->> 'state' <> 'لا رمز' then f := f || format('T3.2 state before a token: %s', v ->> 'state'); end if;
  select count(*) into n from public.mkt_integrations where id = i_cur and is_active and not is_candidate;
  if n <> 1 then f := f || 'T3.3 the current integration is no longer active'::text; end if;

  -- Invalid input
  perform pg_temp.as_user(u_mgr);
  begin perform public.mkt_create_candidate_integration('ثانٍ', v_page, null); f := f || 'T3.4 a second candidate for the same page'::text;
  exception when others then null; end;
  begin perform public.mkt_create_candidate_integration('x', 'abc', null); f := f || 'T3.5 a non-numeric page'::text;
  exception when others then null; end;
  begin perform public.mkt_create_candidate_integration('x', '123456789', 'ig-x'); f := f || 'T3.6 a non-numeric Instagram id'::text;
  exception when others then null; end;
  perform pg_temp.as_owner();

  -- ===================================================== T4 No activation or switching, even directly through the API
  perform pg_temp.as_user(u_mgr);
  -- Every attempt that succeeds is recorded as a failure and then undone (raise 'UNDO' rolls back the subtransaction),
  -- so the later cases run from the same state, including when a guard is removed (the mutations in run-246)
  begin update public.mkt_integrations set is_active = true where id = i_cand;
        f := f || 'T4.1 the candidate was activated'::text; raise exception 'UNDO';
  exception when check_violation or unique_violation or raise_exception then null; end;
  -- With a separate account, the old unique index does not cover it: the candidate's own constraint must stop it
  begin update public.mkt_integrations set is_active = true, account_ref = 'act_246b_unique' where id = i_cand;
        f := f || 'T4.1b activated with a separate account'::text; raise exception 'UNDO';
  exception when check_violation or raise_exception then null; end;
  begin update public.mkt_integrations set is_candidate = false where id = i_cand;
        f := f || 'T4.2 the candidate was turned into a normal integration'::text; raise exception 'UNDO';
  exception when insufficient_privilege or raise_exception then null; end;
  begin update public.mkt_integrations set is_candidate = false, is_active = true, account_ref = 'act_x' where id = i_cand;
        f := f || 'T4.3 converted and activated in one statement'::text; raise exception 'UNDO';
  exception when insufficient_privilege or check_violation or raise_exception then null; end;
  begin update public.mkt_integrations set is_candidate = true where id = i_cur;
        f := f || 'T4.4 the current integration was turned into a candidate'::text; raise exception 'UNDO';
  exception when insufficient_privilege or check_violation or raise_exception then null; end;
  begin insert into public.mkt_integrations (provider, name, page_ref, is_candidate, is_active) values ('meta', 'x', '99999999', true, true);
        f := f || 'T4.5 an active candidate was inserted'::text; raise exception 'UNDO';
  exception when check_violation or unique_violation or raise_exception then null; end;
  begin insert into public.mkt_integrations (provider, name, page_ref, is_candidate, is_active) values ('google_ads', 'x', '99999999', true, false);
        f := f || 'T4.6 a non-Meta candidate'::text; raise exception 'UNDO';
  exception when check_violation or raise_exception then null; end;
  -- Editing non-secret fields is allowed and changes nothing else
  update public.mkt_integrations set name = 'Tilal Meta Candidate', ig_ref = v_ig where id = i_cand;
  get diagnostics n = row_count;
  if n <> 1 then f := f || 'T4.7 the manager could not edit the candidate name'::text; end if;
  perform pg_temp.as_user(u_emp);
  update public.mkt_integrations set name = 'اختراق' where id = i_cand;
  get diagnostics n = row_count;
  if n <> 0 then f := f || 'T4.8 an employee edited the candidate'::text; end if;
  perform pg_temp.as_user(u_mkt);
  update public.mkt_integrations set page_ref = '1' where id = i_cand;
  get diagnostics n = row_count;
  if n <> 0 then f := f || 'T4.9 a specialist edited the candidate'::text; end if;
  perform pg_temp.as_owner();
  select count(*) into n from public.mkt_integrations where id = i_cand and is_candidate and not is_active and name = 'Tilal Meta Candidate';
  if n <> 1 then f := f || 'T4.10 the candidate changed after the attempts'::text; end if;

  -- ===================================================== T5 Saving the token: Vault only, no request to Meta
  perform pg_temp.as_user(u_emp);
  begin perform public.mkt_set_integration_secret(i_cand, tok_cand); f := f || 'T5.1 an employee entered a token'::text; raise exception 'UNDO';
  exception when others then null; end;
  perform pg_temp.as_user(u_mkt);
  begin perform public.mkt_set_integration_secret(i_cand, tok_cand); f := f || 'T5.2 a specialist entered a token'::text;
  exception when others then null; end;
  perform pg_temp.as_user(u_mgr);
  perform public.mkt_set_integration_secret(i_cand, tok_cand);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'غير مفحوص' or (v ->> 'token_saved')::boolean is not true then
    f := f || format('T5.3 state after saving: %s', v);
  end if;
  select count(*) into n from public.mkt_integration_secrets;   -- RLS: no policy ⇒ nothing for any user
  if n <> 0 then f := f || 'T5.4 an authenticated user can read mkt_integration_secrets'::text; end if;
  begin perform public.mkt_integration_secret(i_cand); f := f || 'T5.5 an authenticated user read the token'::text;
  exception when others then null; end;
  perform pg_temp.as_owner();
  select count(*) into n from net.http_request_queue;
  if n <> q0 then f := f || 'T5.6 saving the token sent a request'::text; end if;
  select count(*) into n from vault.secrets vs join public.mkt_integration_secrets s on s.vault_secret_id = vs.id
   where s.integration_id = i_cand and vs.secret = tok_cand and vs.name = 'mkt_integration_' || i_cand;
  if n <> 1 then f := f || 'T5.7 the token is not in its own Vault secret'::text; end if;

  -- ===================================================== T6 Token check: one GET, candidate only, manager only
  perform pg_temp.as_user(u_mkt);
  begin perform public.mkt_check_integration_token(i_cand); f := f || 'T6.1 a specialist ran a check'::text; raise exception 'UNDO';
  exception when insufficient_privilege or raise_exception then null; end;
  perform pg_temp.as_user(u_mgr);
  begin perform public.mkt_check_integration_token(i_cur); f := f || 'T6.2 a check ran on the current integration'::text; raise exception 'UNDO';
  exception when insufficient_privilege or raise_exception then null; end;
  v := public.mkt_check_integration_token(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'قيد الفحص' then f := f || format('T6.3 check result: %s', v); end if;
  begin perform public.mkt_check_integration_token(i_cand); f := f || 'T6.4 a second check while one is running'::text;
  exception when others then null; end;
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'قيد الفحص' then f := f || format('T6.5 state while running: %s', v ->> 'state'); end if;
  perform pg_temp.as_owner();
  select count(*) into n from net.http_request_queue;
  if n <> q0 + 1 then f := f || format('T6.6 requests: %s (expected exactly 1)', n - q0); end if;
  select id into v_req from net.http_request_queue order by id desc limit 1;
  select count(*) into n from net.http_request_queue
   where id = v_req and method = 'GET' and url = 'https://graph.facebook.com/v21.0/debug_token'
     and params ->> 'input_token' = tok_cand and params ->> 'access_token' = tok_cand;
  if n <> 1 then f := f || 'T6.7 the request is not a debug_token GET with the candidate token'::text; end if;
  select count(*) into n from net.http_request_queue where params::text like '%' || tok_cur || '%' or url like '%' || tok_cur || '%';
  if n <> 0 then f := f || 'T6.8 the current integration token was sent'::text; end if;

  -- ===================================================== T7 Reading the reply: names only, no token and no user_id
  insert into net._http_response (id, status_code, content) values (v_req, 200, jsonb_build_object('data', jsonb_build_object(
    'app_id', '2403190073841388', 'type', 'PAGE', 'application', 'Tilal Social Agent', 'is_valid', true,
    'profile_id', v_page, 'user_id', '555000111', 'expires_at', 0, 'data_access_expires_at', 1803945600,
    'scopes', '["pages_show_list","pages_messaging","instagram_basic","instagram_manage_messages","pages_manage_metadata","public_profile"]'::jsonb))::text);
  perform pg_temp.as_user(u_mkt);   -- reading the state is open to the marketing team
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  perform pg_temp.as_owner();
  if v ->> 'state' <> 'صالح — صلاحيات ناقصة'
     or v -> 'missing_leads' <> '["leads_retrieval","pages_manage_ads","pages_read_engagement"]'::jsonb
     or v -> 'missing_messaging' <> '[]'::jsonb
     or (v ->> 'page_matches')::boolean is not true or v ->> 'type' <> 'PAGE' or v ->> 'checked_at' is null then
    f := f || format('T7.1 state of a token without lead permissions: %s', v);
  end if;
  select count(*) into n from public.mkt_integration_secrets where integration_id = i_cand and check_result ? 'user_id';
  if n <> 0 then f := f || 'T7.2 user_id was stored'::text; end if;
  select count(*) into n from net.http_request_queue where id = v_req;
  if n <> 0 then f := f || 'T12.1 the request with the token stayed in the queue after the result arrived'::text; end if;
  select count(*) into n from net._http_response where id = v_req;
  if n <> 0 then f := f || 'T12.2 the raw reply stayed in net._http_response after collection'::text; end if;
  perform pg_temp.as_user(u_emp);
  begin perform public.mkt_integration_token_status(i_cand); f := f || 'T7.3 an employee read the check state'::text;
  exception when insufficient_privilege then null; end;
  perform pg_temp.as_owner();

  -- Full permissions ⇒ «صالح»
  perform pg_temp.as_user(u_mgr);
  perform public.mkt_check_integration_token(i_cand);
  perform pg_temp.as_owner();
  select id into v_req from net.http_request_queue order by id desc limit 1;
  insert into net._http_response (id, status_code, content) values (v_req, 200, jsonb_build_object('data', jsonb_build_object(
    'type', 'PAGE', 'is_valid', true, 'profile_id', v_page, 'app_id', '2403190073841388', 'expires_at', 0, 'scopes', ok_scopes))::text);
  perform pg_temp.as_user(u_mgr);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'صالح' then f := f || format('T7.4 full permissions: %s', v); end if;

  -- Another page ⇒ «غير صالح»
  perform public.mkt_check_integration_token(i_cand);
  perform pg_temp.as_owner();
  select id into v_req from net.http_request_queue order by id desc limit 1;
  insert into net._http_response (id, status_code, content) values (v_req, 200, jsonb_build_object('data', jsonb_build_object(
    'type', 'PAGE', 'is_valid', true, 'profile_id', '111', 'expires_at', 0, 'scopes', ok_scopes))::text);
  perform pg_temp.as_user(u_mgr);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'غير صالح' or (v ->> 'page_matches')::boolean is not false then f := f || format('T7.5 another page: %s', v); end if;

  -- A Graph error (invalid token) ⇒ «فشل الفحص» with the message
  perform public.mkt_check_integration_token(i_cand);
  perform pg_temp.as_owner();
  select id into v_req from net.http_request_queue order by id desc limit 1;
  insert into net._http_response (id, status_code, content) values (v_req, 400,
    '{"error":{"message":"Invalid OAuth access token - Cannot parse access token","type":"OAuthException","code":190}}');
  perform pg_temp.as_user(u_mgr);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'فشل الفحص' or v ->> 'error_code' <> '190' then f := f || format('T7.6 a Graph error: %s', v); end if;

  -- A reply that is not JSON ⇒ «فشل الفحص»
  perform public.mkt_check_integration_token(i_cand);
  perform pg_temp.as_owner();
  select id into v_req from net.http_request_queue order by id desc limit 1;
  insert into net._http_response (id, status_code, content, error_msg) values (v_req, 502, '<html>bad gateway</html>', null);
  perform pg_temp.as_user(u_mgr);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'فشل الفحص' then f := f || format('T7.7 a non-JSON reply: %s', v); end if;

  -- No reply within two minutes ⇒ «فشل الفحص»
  perform public.mkt_check_integration_token(i_cand);
  perform pg_temp.as_owner();
  update public.mkt_integration_secrets set check_requested_at = now() - interval '3 minutes' where integration_id = i_cand;
  perform pg_temp.as_user(u_mgr);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'فشل الفحص' or v ->> 'error' not like '%دقيقتين%' then f := f || format('T7.8 no reply: %s', v); end if;
  perform pg_temp.as_owner();
  select count(*) into n from net.http_request_queue where params::text like '%' || tok_cand || '%';
  if n <> 0 then f := f || 'T12.3 an unsent request (no reply) stayed in the queue with the token'::text; end if;
  perform pg_temp.as_user(u_mgr);
  perform pg_temp.as_owner();

  -- ===================================================== T8 Replacing the token ⇒ «غير مفحوص» (no old result is carried over)
  -- now() is fixed inside one transaction: shift the check an hour into the past, as if it ran earlier
  update public.mkt_integration_secrets set set_at = set_at - interval '1 hour', checked_set_at = checked_set_at - interval '1 hour',
         check_for_set_at = check_for_set_at - interval '1 hour', check_result = '{"type":"PAGE","is_valid":true,"profile_id":"616439258208904","scopes":[]}'
   where integration_id = i_cand;
  perform pg_temp.as_user(u_mgr);
  v := public.mkt_integration_token_status(i_cand);
  if v ->> 'state' = 'غير مفحوص' then f := f || 'T8.1 setup: the result did not apply before the replacement'::text; end if;
  perform public.mkt_set_integration_secret(i_cand, tok_cand2);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'غير مفحوص' or v ? 'scopes' then f := f || format('T8.2 after replacing the token: %s', v); end if;
  -- A pending request for the old token is not taken for the new one
  perform pg_temp.as_owner();
  update public.mkt_integration_secrets set set_at = set_at - interval '1 hour' where integration_id = i_cand;
  perform pg_temp.as_user(u_mgr);
  perform public.mkt_check_integration_token(i_cand);
  perform public.mkt_set_integration_secret(i_cand, tok_cand);
  perform pg_temp.as_owner();
  select id into v_req from net.http_request_queue order by id desc limit 1;
  insert into net._http_response (id, status_code, content) values (v_req, 200, jsonb_build_object('data', jsonb_build_object(
    'type', 'PAGE', 'is_valid', true, 'profile_id', v_page, 'expires_at', 0, 'scopes', ok_scopes))::text);
  perform pg_temp.as_user(u_mgr);
  v := public.mkt_integration_token_status(i_cand);
  outs := outs || v::text;
  if v ->> 'state' <> 'غير مفحوص' then f := f || format('T8.3 the old token result applied to the new token: %s', v); end if;
  perform pg_temp.as_owner();
  select count(*) into n from net.http_request_queue where id = v_req;
  select count(*) + n into n from net._http_response where id = v_req;
  if n <> 0 then f := f || 'T12.4 the old token request/reply stayed after the replacement'::text; end if;
  perform pg_temp.as_user(u_mgr);
  perform pg_temp.as_owner();

  -- ===================================================== T9 The candidate is never chosen: the selection queries as written in the code
  -- meta-leads pickIntegration / retry: provider = 'meta' and is_active = true, then by page_ref
  select count(*) into n from public.mkt_integrations where provider = 'meta' and is_active and page_ref = v_page;
  select exists (select 1 from public.mkt_integrations where provider = 'meta' and is_active and id = i_cand) into b;
  if n <> 1 or b then f := f || 'T9.1 meta-leads could choose the candidate'::text; end if;
  select id into i_x from public.mkt_integrations where provider = 'meta' and is_active and page_ref = v_page;
  if i_x <> i_cur then f := f || 'T9.2 the page integration is not the current one'::text; end if;
  -- marketing-sync (scheduled): is_active = true and sync_frequency <> 'يدوي'
  select count(*) into n from public.mkt_integrations where is_active and sync_frequency <> 'يدوي' and id = i_cand;
  if n <> 0 then f := f || 'T9.3 the scheduled sync includes the candidate'::text; end if;
  -- social-agent: social_agent_pages.integration_id only
  select integration_id into i_x from public.social_agent_pages where page_id = v_page;
  if i_x <> i_cur then f := f || 'T9.4 social_agent_pages.integration_id changed'::text; end if;

  -- ===================================================== T10 Nothing outside the candidate changed
  select jsonb_build_object(
    'integrations', (select jsonb_agg(to_jsonb(i) - 'is_candidate' - 'ig_ref' order by i.id) from public.mkt_integrations i where not i.is_candidate),
    'secrets', (select jsonb_agg(jsonb_build_object('i', s.integration_id, 'v', s.vault_secret_id, 'at', s.set_at, 'by', s.set_by) order by s.integration_id)
                  from public.mkt_integration_secrets s where s.integration_id <> i_cand),
    'vault', (select jsonb_agg(jsonb_build_object('id', vs.id, 'name', vs.name, 'secret', md5(vs.secret)) order by vs.id) from vault.secrets vs
               where vs.id not in (select vault_secret_id from public.mkt_integration_secrets where integration_id = i_cand)),
    'pages', (select jsonb_agg(to_jsonb(p) order by p.page_id) from public.social_agent_pages p))
  into snap_after;
  if snap_after is distinct from snap_before then f := f || 'T10.1 an integration, secret, Vault entry or page outside the candidate changed'::text; end if;
  select count(*) into n from public.mkt_integration_secrets
   where integration_id = i_cur and (check_request_id is not null or checked_at is not null or check_result is not null);
  if n <> 0 then f := f || 'T10.2 check data was written for the current integration'::text; end if;

  -- ===================================================== T11 The token does not appear in any reply, row or log
  if position(tok_cand in outs) > 0 or position(tok_cand2 in outs) > 0 or position(tok_cur in outs) > 0 then
    f := f || 'T11.1 a token appears in a function reply'::text;
  end if;
  select count(*) into n from public.audit_log
   where position(tok_cand in coalesce(old_data::text, '') || coalesce(new_data::text, '')) > 0
      or position(tok_cand2 in coalesce(old_data::text, '') || coalesce(new_data::text, '')) > 0
      or position(tok_cur in coalesce(old_data::text, '') || coalesce(new_data::text, '')) > 0;
  if n <> 0 then f := f || 'T11.2 a token in audit_log'::text; end if;
  select count(*) into n from public.mkt_integrations i where position(tok_cand in to_jsonb(i)::text) > 0 or position(tok_cand2 in to_jsonb(i)::text) > 0;
  if n <> 0 then f := f || 'T11.3 a token in mkt_integrations'::text; end if;
  select count(*) into n from public.mkt_integration_secrets s
   where position(tok_cand in coalesce(s.check_result::text, '')) > 0 or position(tok_cand2 in coalesce(s.check_result::text, '')) > 0;
  if n <> 0 then f := f || 'T11.4 a token in the check result'::text; end if;
  select count(*) into n from net.http_request_queue
   where position(tok_cand in params::text || url) > 0 or position(tok_cand2 in params::text || url) > 0 or position(tok_cur in params::text || url) > 0;
  if n <> 0 then f := f || 'T12.5 a token is still in net.http_request_queue after every check ended'::text; end if;
  select count(*) into n from net._http_response;
  if n <> 0 then f := f || format('T12.6 %s raw replies left in net._http_response', n); end if;
  select count(*) into n from public.audit_log where table_name = 'mkt_integrations' and record_id = i_cand and operation = 'INSERT' and actor = u_mgr;
  if n <> 1 then f := f || 'T11.5 creating the candidate is not in audit_log'::text; end if;

  -- =====================================================
  if cardinality(f) = 0 then
    raise exception 'ROLLBACK_OK | T1–T12 (pg_net cleanup on every ending, structure+grants, unauthorised create/token/check refused, candidate disabled, no activation/convert even via API, save = Vault only + no request, one debug_token GET for candidate only, reply → names only, token replace resets, selection never picks candidate, nothing else changed, no token in replies/rows/audit)';
  else
    raise exception 'FAILED | %', array_to_string(f, ' ; ');
  end if;
end $$;

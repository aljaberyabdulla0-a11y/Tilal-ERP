-- ============================================================
-- Isolated test environment for 246: the marketing-integration objects that clone_base.sql does not have,
-- copied from the live tilal-crm catalogue (read only, 2026-12-07), plus two stubs: Vault and pg_net.
--
-- Copied from production exactly as defined there (pg_get_functiondef / pg_policies / pg_indexes):
--   auth.role(), is_marketing(), is_viewer(), can_read_marketing()
--   mkt_integration_secrets (columns, keys, RLS on with no policies)
--   mkt_integrations_one_active, the RLS of mkt_integrations (p236 read/insert/update/delete), trg_audit_mkt_integrations
--   mkt_set_integration_secret, mkt_integration_secret, mkt_has_integration_secret, with their EXECUTE grants
--
-- Stubs (NOT production. PGlite has no Vault and no network):
--   vault.secrets / vault.decrypted_secrets / create_secret / update_secret: the same interface, without encryption.
--   net.http_get: only records the request in net.http_request_queue. Nothing goes out; there is no network.
--     A test writes the reply into net._http_response itself, as pg_net would.
-- ============================================================

-- ------------------------------------------------------------ auth.role (verbatim)
CREATE OR REPLACE FUNCTION auth.role()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  select
  coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$function$;

-- ------------------------------------------------------------ Marketing permissions (verbatim)
CREATE OR REPLACE FUNCTION public.is_marketing()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (select 1 from public.profiles
                  where id = auth.uid() and role = 'marketing');
$function$;
CREATE OR REPLACE FUNCTION public.is_viewer()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (select 1 from public.profiles
                  where id = auth.uid() and role = 'viewer');
$function$;
CREATE OR REPLACE FUNCTION public.can_read_marketing()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.is_admin() or public.is_marketing() or public.is_viewer()
      or public.my_mkt_role() is not null;
$function$;
grant execute on function public.can_read_marketing() to authenticated;

-- ------------------------------------------------------------ Vault (stub: same interface, no encryption)
create schema vault;
create table vault.secrets (
  id uuid primary key default gen_random_uuid(),
  name text unique,
  description text,
  secret text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create view vault.decrypted_secrets as
  select id, name, description, secret, secret as decrypted_secret, created_at, updated_at from vault.secrets;
create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null)
returns uuid language sql as $$
  insert into vault.secrets (secret, name, description) values (new_secret, new_name, new_description) returning id
$$;
create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null,
                                    new_description text default null, new_key_id uuid default null)
returns void language sql as $$
  update vault.secrets set secret = coalesce(new_secret, secret), name = coalesce(new_name, name),
         description = coalesce(new_description, description), updated_at = now()
   where id = secret_id
$$;
revoke all on schema vault from public;

-- ------------------------------------------------------------ pg_net (stub: records, sends nothing)
create schema net;
create table net.http_request_queue (
  id bigserial primary key,
  method text not null,
  url text not null,
  headers jsonb,
  params jsonb,
  timeout_milliseconds integer
);
create unlogged table net._http_response (
  id bigint,
  status_code integer,
  content_type text,
  headers jsonb,
  content text,
  timed_out boolean,
  error_msg text,
  created timestamptz not null default now()
);
create function net.http_get(url text, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb,
                             timeout_milliseconds integer default 5000)
returns bigint language sql as $$
  insert into net.http_request_queue (method, url, headers, params, timeout_milliseconds)
  values ('GET', url, headers, params, timeout_milliseconds) returning id
$$;
revoke all on schema net from public;
-- As on production (read 2026-12-07): anon and authenticated have USAGE on net and SELECT/DELETE on both tables.
-- Whether they can reach them depends on whether the net schema is exposed through PostgREST (not by default).
-- 246 therefore does not rely on these privileges. It shortens how long the request (with the token) and its
-- reply stay: mkt_token_check_cleanup at every ending (246b T12).
grant usage on schema net to anon, authenticated;
grant select, delete on net.http_request_queue, net._http_response to anon, authenticated;

-- ------------------------------------------------------------ mkt_integration_secrets (as on production)
create table public.mkt_integration_secrets (
  integration_id  uuid not null,
  vault_secret_id uuid not null,
  set_at          timestamptz not null default now(),
  set_by          uuid,
  constraint mkt_integration_secrets_pkey PRIMARY KEY (integration_id),
  constraint mkt_integration_secrets_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.mkt_integrations(id) ON DELETE CASCADE,
  constraint mkt_integration_secrets_set_by_fkey FOREIGN KEY (set_by) REFERENCES auth.users(id) ON DELETE SET NULL
);
alter table public.mkt_integration_secrets enable row level security;

-- ------------------------------------------------------------ mkt_integrations: unique index, RLS, audit (as on production)
CREATE UNIQUE INDEX mkt_integrations_one_active ON public.mkt_integrations USING btree (provider, COALESCE(account_ref, ''::text)) WHERE is_active;
alter table public.mkt_integrations enable row level security;
create policy "p236 read" on public.mkt_integrations for select to authenticated
  using (( SELECT can_read_marketing() AS can_read_marketing) OR ( SELECT is_marketing_manager() AS is_marketing_manager));
create policy "p236 insert" on public.mkt_integrations for insert to authenticated
  with check (( SELECT is_marketing_manager() AS is_marketing_manager));
create policy "p236 update" on public.mkt_integrations for update to authenticated
  using (( SELECT is_marketing_manager() AS is_marketing_manager)) with check (( SELECT is_marketing_manager() AS is_marketing_manager));
create policy "p236 delete" on public.mkt_integrations for delete to authenticated
  using (( SELECT is_marketing_manager() AS is_marketing_manager));
CREATE TRIGGER trg_audit_mkt_integrations AFTER INSERT OR DELETE OR UPDATE ON public.mkt_integrations FOR EACH ROW EXECUTE FUNCTION audit_row();

-- ------------------------------------------------------------ Secret functions (verbatim)
CREATE OR REPLACE FUNCTION public.mkt_set_integration_secret(p_integration uuid, p_secret text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault'
AS $function$
declare v_sid uuid;
begin
  if not public.is_marketing_manager() then raise exception 'مفاتيح التكامل لمدير التسويق'; end if;
  if coalesce(length(btrim(p_secret)), 0) < 8 then raise exception 'المفتاح قصير'; end if;
  if not exists (select 1 from public.mkt_integrations where id = p_integration) then
    raise exception 'التكامل غير موجود';
  end if;

  select vault_secret_id into v_sid from public.mkt_integration_secrets where integration_id = p_integration;
  if v_sid is null then
    v_sid := vault.create_secret(btrim(p_secret), 'mkt_integration_' || p_integration,
                                 'مفتاح تكامل تسويقي — لا يُقرأ إلا من دالّة الحافة');
    insert into public.mkt_integration_secrets (integration_id, vault_secret_id, set_by)
    values (p_integration, v_sid, auth.uid());
  else
    perform vault.update_secret(v_sid, btrim(p_secret));
    update public.mkt_integration_secrets set set_at = now(), set_by = auth.uid()
     where integration_id = p_integration;
  end if;

  update public.mkt_integrations
     set status = 'غير متصل', last_error = null, consecutive_failures = 0
   where id = p_integration;
end;
$function$;
CREATE OR REPLACE FUNCTION public.mkt_integration_secret(p_integration uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'vault'
AS $function$
declare v text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'غير مسموح';
  end if;
  select ds.decrypted_secret into v
    from public.mkt_integration_secrets s
    join vault.decrypted_secrets ds on ds.id = s.vault_secret_id
   where s.integration_id = p_integration;
  return v;
end;
$function$;
CREATE OR REPLACE FUNCTION public.mkt_has_integration_secret(p_integration uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.can_read_marketing()
     and exists (select 1 from public.mkt_integration_secrets where integration_id = p_integration);
$function$;
grant execute on function public.mkt_set_integration_secret(uuid, text) to authenticated;
grant execute on function public.mkt_has_integration_secret(uuid) to authenticated;
-- mkt_integration_secret: postgres and service_role only (as on production, via the default privileges)

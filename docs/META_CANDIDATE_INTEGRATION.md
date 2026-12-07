# Meta Candidate Integration (sql/246): a disabled second integration for testing a new token

> 2026-12-07 · branch `fix/meta-leadgen-routing` · **NOT applied and NOT deployed**
>
> Files:
> - Migration: `sql/246_meta_candidate_integration.sql`
> - Tests: `sql/246b_…_tests.sql`
> - Rollback: `sql/246r_…_rollback.sql`
> - Isolated environment: `npm run test:sql246`

## Purpose

The marketing manager can create, from the integrations screen, a second Meta integration named `Tilal Meta Candidate` for the same page (`616439258208904`, Instagram `17841480524546290`). They can then:

- enter a token for it through a secret field;
- save it in Vault;
- check it with `debug_token`.

All of this happens while the current integration «تلال ماسنجر» (`c4b062d0`) keeps working unchanged, and without the system using the candidate automatically. Switching is a separate step, with separate approval, and it is not in this change.

## What we found in the existing structure (summary)

| Item | Finding | What 246 does |
|---|---|---|
| Distinguishing the candidate | No such column. `is_active` defaults to `true` | `is_candidate boolean default false`. Every existing row stays normal |
| Instagram | No column in `mkt_integrations` (it lives in `social_agent_pages.ig_account_id`) | `ig_ref text`, for reference only |
| Two active integrations for one page | `mkt_integrations_one_active` on `(provider, coalesce(account_ref,''))`. It does not cover a candidate given a different `account_ref` | CHECK `not (is_candidate and is_active)`, plus a trigger that forbids changing `is_candidate` after insert |
| Secrets | `mkt_set_integration_secret` (marketing manager) → a separate Vault secret `mkt_integration_<id>`. `mkt_integration_secrets` has RLS with no policies | Reused unchanged |
| Checking the token | The UI has no `service_role`. Edge functions may not be changed | `mkt_check_integration_token`: a GET to `debug_token` from the database through `pg_net` (the same mechanism as `sql/ops/meta_token_candidate_check.sql`) |
| social-agent | Takes the token from `social_agent_pages.integration_id` only | Unchanged; tested |
| meta-leads | `provider='meta' and is_active=true`, then by `page_ref` | Unchanged; tested with the candidate first in the table |
| marketing-sync (scheduled) | `is_active=true` | Unchanged |
| marketing-sync manual / subscribe | **Accept any `integration_id` without checking `is_active`** | The buttons are not shown for the candidate (residual risk below) |

## Saving the token in Vault (path)

1. Click «إدخال رمز» in the candidate card. This opens a `type="password"` field (no autofill, no spell-check) that is emptied after sending, or after a refusal.
2. The field value goes from the browser **directly** to PostgREST → `mkt_set_integration_secret(p_integration, p_secret)`. This function is unchanged and is reserved for the marketing manager. The Next.js server is not involved.
3. The function behaves as follows:
   - **First token:** `vault.create_secret(...)` → a new encrypted secret named `mkt_integration_<candidate id>`, separate from the current integration's secret.
   - **Replacement:** `vault.update_secret`.
   - **Stored in `mkt_integration_secrets`:** the secret id plus `set_at` / `set_by`. No text of the token is stored.
4. Nothing is sent to Meta on save (T5.6). The check state goes back to «غير مفحوص» because `set_at` changed.
5. The screen shows only «محفوظ في Vault» and the save date. The token is never shown again, and no function returns it: `mkt_integration_secret` remains `service_role` only.

## The check (on button press only)

`mkt_check_integration_token` runs only for the marketing manager, only for a **candidate** (disabled), and only when a token is saved. It does the following:

- reads the token from `vault.decrypted_secrets` inside the database;
- passes it directly to `net.http_get('https://graph.facebook.com/v21.0/debug_token', …)`;
- records the request number.

`mkt_integration_token_status` (marketing team):

- collects the reply when it arrives (or «فشل الفحص» after two minutes with no reply);
- stores a cleaned result in `mkt_integration_secrets.check_result`, which the UI cannot read or forge. It keeps only: valid, type, app, page, permission names, expiry, error. It never stores the token or `user_id`;
- returns a state:
  - لا رمز
  - غير مفحوص
  - قيد الفحص
  - صالح
  - صالح — صلاحيات ناقصة
  - غير صالح
  - فشل الفحص
- also returns what is missing for messaging, separately from what is missing for leads.

A result applies to one particular token: if the token is replaced (`set_at` changes), the result is dropped automatically (T8).

## How the current integration stays active

- 246 does not touch the current row, its secret, or `social_agent_pages`.
  - Its defaults (`is_candidate=false`) leave every existing row as it is.
  - The run-246 harness proves this is **additive only**: 0 of 792 pre-existing schema items changed.
- The candidate cannot become active. This is enforced in the database (CHECK), not only by hiding a button. It is also impossible to change its type, even through the API (trigger).
- Every reader filters by `is_active = true`. The tests run meta-leads itself with the candidate first in the table, and run social-agent with the candidate present.

## Results

| Suite | Result |
|---|---|
| `npm run test:sql246` (PGlite / PG 17.5) | Apply ⇒ additive only (17 additions). 246b ROLLBACK_OK (T1–T11). Re-apply. 5 mutations, each caught (FAILED). Rollback ⇒ fingerprint equals pre-246 (×2). Apply after rollback ✓ |
| `npm run test:edge` | 105/105 (7 new: `meta-leads.candidate` 4 + `social-agent.v5` 3) |
| `npm test` | 319/319 (10 new: `src/lib/meta-candidate.test.ts`) |
| `npm run test:sql237` | All steps passed (unaffected) |
| `tsc --noEmit` (app) + `tsc -p tsconfig.edge.json` | Clean |
| Lint | ESLint is not configured in the repo (`next lint` prompts interactively). Not run |

Mutations caught:

- removing the CHECK (T4.1b);
- removing the trigger (T4.2, T4.3);
- allowing a check on the current integration (T6.2);
- creating without the manager check (T2.1, T2.2);
- a result that ignores a token replacement (T8.2);
- meta-leads without `is_active` (all 4 tests in `meta-leads.candidate` fail).

## Security hardening (second commit)

### marketing-sync: the guard is inside the edge function

`refusal(it)` refuses an integration when `is_candidate = true` or `is_active <> true`, in every mode:

- **manual:** 403 before `mkt_sync_begin`, before Vault and before any request to Meta.
- **subscribe_page:** 403 before Vault and before any GET or POST to Meta.
- **scheduled:** such integrations are left out of the targets.

How it is enforced:

- **The row comes from the database, not the request.** The integration is read with service_role, so anything sent in the request body is ignored.
- **A second guard inside `syncOne` and `subscribePage`** (defence in depth).
- **An unknown `mode` gets 400** instead of falling through to manual sync. A missing `mode` still means manual, as before.
- **Before 246 is applied** the `is_candidate` field is `undefined`, so only `is_active` applies and the current integration works as before.

Tests: `_tests/marketing-sync.guard.test.ts`, 11 tests. Five mutations were each caught:

1. removing the outer guard;
2. removing both the outer and the inner guard;
3. removing the guard from the scheduled filter;
4. removing the candidate condition;
5. letting an unknown mode through.

### marketing-sync: reading subscriptions across all pages (third commit)

`GET /{page}/subscribed_apps` is paginated. Before this fix, `appFields` read the first page only. If our app was not on that page, it was treated as unsubscribed, so a POST of `leadgen` alone would drop `messages`. Now:

- **The project's paging mechanism** (the same one as in `syncOne`): follow `paging.next` until there is no next page. All pages are read **before** the POST, and again for the verification read after it.
- **Matching is by app id:** `GET /app` with the same token identifies the token's app, which is the only app the POST changes. The name is not used.
- **All or nothing.** Any of the following throws, so there is no POST:
  - a page that fails to load (first or later);
  - `data` that is not an array;
  - our app without `subscribed_fields`. No default list is assumed;
  - a next link that is not `https://graph.facebook.com/…/{page}/subscribed_apps`;
  - a repeated link (a loop);
  - more than 50 pages.
- `access_token` is removed from Meta's `paging.next`, so the token stays in the `Authorization` header only.
- **No duplicates:** fields are merged without repeats, even if our app appears twice. The final list is deduplicated again.

Tests: `_tests/marketing-sync.subscribe.test.ts`, 20 new tests (32 in the file). Mutations caught:

- reading the first page only (19 tests fail);
- keeping `access_token` in the next link;
- swallowing a later-page failure;
- a default `[]` when fields are missing;
- no host check;
- no loop check;
- treating missing `data` as empty;
- removing both dedup layers.

### pg_net: what remains after a check

**Production facts (read 2026-12-07):**

- pg_net 0.20.4, `pg_net.ttl = 6 hours`.
- **anon and authenticated have USAGE on `net` and SELECT/DELETE on `net.http_request_queue` and `net._http_response`.** Whether they can actually reach them depends on whether `net` is an exposed schema in PostgREST (Dashboard → API → Exposed schemas; not exposed by default). **This could not be verified from inside the database.**
- Logging: `log_statement = ddl`, `log_min_duration_statement = -1`, `pg_stat_statements.track = top`, `pgaudit.log = none`.
- The text of the top-level statement (`select mkt_check_integration_token($1)`) does not contain the token.

**What 246 adds:** an internal function, `mkt_token_check_cleanup`, that users cannot execute. At every ending of a check (reply arrived, no reply, token replaced, new check) it deletes the request from the queue and the raw reply. This is covered by 246b T12, and a mutation removing it is caught.

**What remains:**

- The token sits in `net.http_request_queue.url` (as `input_token`) from the moment of the check until the pg_net worker sends it, usually less than a second. With `debug_token` this cannot be avoided, because `input_token` must be in the URL.
- Outside the database, the request goes over HTTPS straight to graph.facebook.com, with no proxy in between. Meta is the issuer of the token.
- Whether the pg_net worker writes the URL to the PostgreSQL log on a network error is **not verified** (`log_min_messages = warning`).

### The rollback

- 246r **refuses to run while a candidate exists.** Without the constraint, the candidate would become an ordinary disabled row that could be activated with a different account_ref.
- The check uses dynamic SQL, so running the rollback a second time is safe.

## Residual risks

1. **marketing-sync: the fix is not deployed.** The guard described above is in this branch's code only (tests: 11 + 5 mutations).
   - The version live on production (v7) still does not check `is_active`. It is also the unsafe subscribe version, which drops `messages`.
   - **Condition:** deploy marketing-sync from this branch **before a candidate is created** on production.
   - The subscription pagination bug (first page only) is fixed in the branch code (see above).
2. **The token passes once through `net.http_request_queue`**, as the URL parameter `input_token`, until the pg_net worker sends it (seconds). It is then deleted.
   - This is the same mechanism the approved check script uses.
   - The table is not readable by `authenticated`.
3. **The token goes from the browser to PostgREST in the RPC body.** This is the same path as «اضبط المفتاح» today. Supabase API logs record the path, not the body.
4. **Deleting the candidate later leaves its Vault secret orphaned.** This is existing behaviour for any integration. The removal SQL is in 246r.
5. **PGlite is not production.** Vault and pg_net are stubs in the tests. Before applying, a production dry-run inside a transaction that is rolled back is recommended (with approval).
6. **Applying 246 to production is required** before the card appears. The UI checks for the column: before the migration the card does not appear and nothing breaks.

## Applying (each step with explicit approval)

1. Apply `sql/246_meta_candidate_integration.sql` to production in one transaction (SQL Editor, or apply_migration). Optional beforehand: a production dry-run in a transaction that is rolled back.
2. Check:
   ```sql
   select column_name from information_schema.columns
    where table_name = 'mkt_integrations' and column_name in ('is_candidate', 'ig_ref');
   select id, name, is_active, is_candidate from mkt_integrations;   -- the current one: is_active = true, is_candidate = false
   ```
3. Publish the UI (this branch, or just these files) to Vercel.
4. Using the system (steps 6–7 below):
   - Create the candidate.
   - Enter the token.
   - «فحص الرمز». This is the first and only request to Meta: a GET to debug_token.

## Rollback

`sql/246r_meta_candidate_integration_rollback.sql`: one transaction, safe to repeat.

- If a candidate was created, decide first whether to delete it (the commands are at the top of the file).
- If it is kept, it remains a disabled ordinary row that nothing reads.
- Revert the UI files, or leave them: without the column the card does not appear.

## Steps to enter the token from within ERP

1. Sign in as the marketing manager or admin → **Marketing → Integrations**.
2. The card «تكامل Meta المرشّح (Candidate)» → **تكامل مرشّح جديد**.
   - The page and Instagram are pre-filled from the current integration.
   - The name is `Tilal Meta Candidate`.
   - Click **حفظ التكامل**.
   - It is created «معطّل» with check state «لا رمز».
3. **إدخال رمز** → paste the token into the secret field → **احفظ في Vault**.
   - The state becomes «غير مفحوص».
   - Nothing is sent to Meta.
4. **فحص الرمز** sends one GET to debug_token. Within seconds the following appear: the state, the permission names, what is missing for messaging and for leads, page matching, and expiry.
5. To fix a token: **إدخال رمز جديد** (replaces it), then check again.
6. **تعديل البيانات** for the name, page or Instagram only.
7. There is no activate or switch button. Switching is a separate step, with its own approval.

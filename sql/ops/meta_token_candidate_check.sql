-- ============================================================
-- فحص رمز Meta المرشّح قبل أن يحلّ محلّ رمز الإنتاج — قراءة فقط (GET على Meta)
--
-- المرشّح: تكامل Meta ثانٍ أُنشئ من بطاقة «تكامل Meta المرشّح» (sql/246: is_candidate = true، معطَّل دائماً)،
-- ورمزه محفوظ عبر «اضبط المفتاح» في سرّ Vault مستقل. رمز الإنتاج الحالي لا يُلمس.
--
-- الرمز يُقرأ داخل الاستعلام ويُرسل من القاعدة (pg_net) — لا يظهر في أي ناتج ولا يُكتب في ملف.
-- الناتج من Meta: الصلاحيات، والنماذج، وأسماء حقول ليد واحد — لا قيم شخصية.
--
-- الخطوة ١: شغّل (أ) واحفظ أرقام الطلبات. الخطوة ٢: بعد ثوانٍ شغّل (ب) بتلك الأرقام.
-- ============================================================

-- (أ) إرسال الطلبات
with c as (
  select i.id, i.page_ref from public.mkt_integrations i
   where i.provider = 'meta' and i.is_candidate          -- 246. الاسم المقترح «Tilal Meta Candidate» لا يحوي «مرشّح»
   order by i.created_at desc limit 1
), tok as (
  select ds.decrypted_secret t
    from public.mkt_integration_secrets s
    join vault.decrypted_secrets ds on ds.id = s.vault_secret_id
   where s.integration_id = (select id from c)
), auth as (select jsonb_build_object('Authorization', 'Bearer ' || (select t from tok)) h)
select (select id from c) as candidate_integration,
       (select page_ref from c) as page,
       (select t is not null from tok) as token_present,
       net.http_get('https://graph.facebook.com/v21.0/debug_token',
                    jsonb_build_object('input_token', (select t from tok), 'access_token', (select t from tok))) as r_debug,
       net.http_get('https://graph.facebook.com/v21.0/' || (select page_ref from c) || '/leadgen_forms',
                    jsonb_build_object('fields', 'id,name,status,leads_count,created_time', 'limit', '100'),
                    (select h from auth)) as r_forms,
       net.http_get('https://graph.facebook.com/v21.0/' || (select page_ref from c) || '/subscribed_apps',
                    '{}'::jsonb, (select h from auth)) as r_subs;

-- (ب) قراءة الردود — الصلاحيات بلا الرمز، والنماذج بأعدادها
-- select id, status_code,
--        case when content::jsonb ? 'data' and jsonb_typeof(content::jsonb -> 'data') = 'object'
--             then (content::jsonb -> 'data') - 'user_id'                                   -- debug_token
--             else content::jsonb end as body
--   from net._http_response where id in (<r_debug>, <r_forms>, <r_subs>);

-- (ج) قراءة ليد واحد من أول نموذج بالحقول نفسها التي تطلبها meta-leads — يُعرض اسم الحقول وحالة الردّ فقط
-- with c as (...كما في أ...), tok as (...), auth as (...)
-- select net.http_get('https://graph.facebook.com/v21.0/<form_id>/leads',
--          jsonb_build_object('fields', 'id,created_time,field_data,ad_id,ad_name,campaign_id,campaign_name,form_id,platform,is_organic', 'limit', '1'),
--          (select h from auth));
-- ثم:
-- select status_code,
--        jsonb_array_length(content::jsonb -> 'data') as leads_returned,
--        (select jsonb_agg(k) from jsonb_object_keys((content::jsonb -> 'data') -> 0) k) as lead_keys,
--        (select jsonb_agg(f ->> 'name') from jsonb_array_elements(((content::jsonb -> 'data') -> 0) -> 'field_data') f) as form_field_names,
--        content::jsonb -> 'error' ->> 'message' as error
--   from net._http_response where id = <r_leads>;

-- (د) التنظيف بعد القراءة — إلزامي: الطلبات (أ) تحمل الرمز في معاملاتها/ترويستها حتى يرسلها عامل pg_net (ثوانٍ)،
--     والردود تبقى في net._http_response حتى pg_net.ttl (٦ ساعات). لا تتركها:
-- delete from net.http_request_queue where id in (<r_debug>, <r_forms>, <r_subs>);   -- غالباً أُرسلت وحُذفت تلقائياً
-- delete from net._http_response    where id in (<r_debug>, <r_forms>, <r_subs>);
--
-- ⚠️ بعد تطبيق 246: الأفضل زرّ «فحص الرمز» في بطاقة المرشّح (mkt_check_integration_token): طلب واحد بدل ثلاثة،
--    والتنظيف تلقائي، والنتيجة منقّاة بلا user_id. هذا السكربت للحالات التي تحتاج leadgen_forms/subscribed_apps أيضاً.

-- معايير القبول قبل الاستبدال:
--   debug_token: is_valid = true، type = PAGE، app_id = 2403190073841388، profile_id = الصفحة نفسها،
--     scopes ⊇ {pages_messaging, instagram_basic, instagram_manage_messages, pages_manage_metadata, pages_show_list}
--                ∪ {leads_retrieval, pages_manage_ads, pages_read_engagement}
--   leadgen_forms: 200
--   leads (ج): 200 (ولو بلا ليدات)، بلا خطأ صلاحية على حقول الإعلان والحملة
--   subscribed_apps: 200 وما زال messages, messaging_postbacks

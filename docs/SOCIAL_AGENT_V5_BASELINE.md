# خطّ الأساس: الـAgent الاجتماعي v5 كما هو على الإنتاج (الخطوة صفر)

> ٢٠٢٦-١٢-٠٦. الغرض: نسخة في المستودع مطابقة لما يعمل الآن، وتعريف لسلوكه، قبل أي تعديل.
> **لم يُكتب شيء في الإنتاج، ولم يُنشر شيء، ولم يُعمَل commit.** كل ما في الإنتاج قُرئ فقط.

---

## ١. ما الذي نُسخ إلى المستودع

| الملف | المصدر على الإنتاج | الحالة |
|---|---|---|
| `supabase/functions/social-agent/index.ts` | دالّة الحافة `social-agent` **v5** (`get_edge_function`) | منسوخة كما هي — ٥٣٠ سطراً، ٢٩٤٣٩ بايت، sha256 `3114257962f4165b76737530a08cf595d508791a129030d512740b7414eb9103` |
| `sql/235s_social_agent_core.sql` | `supabase_migrations.schema_migrations` v`20261203082712` `social_agent_core` | نصّ `statements` حرفياً + رأس توثيقي («لا تُعِد تطبيقه») |
| `sql/235t_social_agent_pages.sql` | v`20261203083314` `social_agent_pages` | كذلك |
| `sql/235u_social_agent_snapshot_check.sql` | — | فحص مطابقة للقراءة فقط (§٣) |
| `supabase/functions/_tests/social-agent.v5.test.ts` (+ `__snapshots__/`) | — | ٣٢ حالة تثبّت السلوك (§٥) |
| `supabase/functions/_tests/fake-supabase.ts`, `supabase-stub.ts`, `vitest.edge.config.ts` | — | أدوات تشغيل الدالّة تحت Node بلا شبكة |
| `package.json` | — | سطر واحد: `"test:edge": "vitest run --config vitest.edge.config.ts"` |

المجلّد `_tests` يبدأ بـ«_» فلا يعدّه Supabase دالّةً ولا يُنشر. `tsconfig.json` يستثني `supabase/functions` أصلاً، فلا أثر على بناء Next.

## ٢. بيانات النشر والإعدادات (بلا أسرار)

| البند | القيمة |
|---|---|
| الدالّة | `social-agent`، الإصدار **5**، `ACTIVE`، `verify_jwt = false` (التوقيع HMAC بدلاً منه)، `import_map = false` |
| بصمة الحزمة على الخادم | `ezbr_sha256 = 68289923b8bd0f9bc1cac20b826dd214eed32b5338859ad2230189d1be8ac93f` (بصمة الحزمة المجمّعة لا المصدر — للمقارنة بعد أي نشر لاحق) |
| الرابط | `https://edgblrqkushnznhmuxln.supabase.co/functions/v1/social-agent` |
| الاعتماديات الخارجية | `npm:@supabase/supabase-js@2`؛ Graph API `v21.0`؛ Anthropic Messages API بـ`fetch` و`anthropic-version: 2023-06-01` |

**مراجع الأسرار** (الأسماء فقط؛ القيم في أسرار Supabase وVault ولم تُقرأ):

| السرّ | يُقرأ من | يُستعمل في |
|---|---|---|
| `META_APP_SECRET` | أسرار الدالّة (مشترك مع `meta-leads`) | التحقّق من `X-Hub-Signature-256` |
| `META_VERIFY_TOKEN` | أسرار الدالّة (مشترك) | التحقّق من الاشتراك (GET) |
| `ANTHROPIC_API_KEY` | أسرار الدالّة | Claude |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | تلقائية | عميل الخدمة |
| رمز الصفحة | Vault، عبر `mkt_integration_secret(p_integration)` (تنفيذ `service_role` فقط) | الإرسال وجلب الاسم |

لا أداة في MCP تسرد أسماء الأسرار المضبوطة فعلاً؛ القائمة أعلاه من الكود. وجود الثلاثة الأولى مُستنتج من أن الدالّة استقبلت ١٤ رسالة وردّت عليها بلا أخطاء مسجّلة.

**إعدادات التشغيل** (`social_agent_settings`):

| المفتاح | القيمة | ملاحظة |
|---|---|---|
| `enabled` | `true` | |
| `model` | `"claude-sonnet-5-5"` | النموذج الإنتاجي — لا يُغيَّر (D1) |
| `max_history` | `20` | |
| `handoff_employee_id` | معرّف موظفة المتابعة | **غير موجود في الهجرة** — أُضيف بياناً لاحقاً |
| `handoff_reply` | نصّ ترحيب بالتحويل | **غير مستعمل في كود v5** (الدالّة لا تقرؤه) |

**الصفحات** (`social_agent_pages`): صفحة واحدة «تلال العقارية» (فيسبوك `616439258208904` + إنستغرام `17841480524546290`)، `project_ids = null` (كل المشاريع النشطة)، `persona = null`، `assign_to` = موظفة المتابعة، مربوطة بتكامل Meta في `mkt_integrations`.
**المعرفة** (`social_agent_kb`): ٢١ مدخلاً فعّالاً لـ٥ مشاريع (لاماك ٧، OCR ٥، أبراج الحياة ٥، البدور ٣، داماك ١)، لا مدخل عام.

## ٣. مقارنة الجداول: المستودع مقابل الإنتاج

قارنتُ تعريف الجداول الخمسة في فهرس Postgres الحيّ بنصّ الهجرتين: الأعمدة وأنواعها وقيمها الافتراضية، القيود (٢٠)، الفهارس (٩)، السياسات (٧)، RLS، دالّة `social_agent_takeover`. **متطابقة.**
ثم ثُبّتت اللقطة ببصمات في `235u` وشُغّل على الإنتاج (كتلة تتراجع دائماً، لا كتابة):

```
SNAPSHOT_OK | 5 tables, RLS on, columns/constraints/indexes/policies/takeover fn match 2026-12-06;
              model="claude-sonnet-5-5", max_history=20, enabled=true
```

التمثيل المقروء لما تغطّيه البصمات:
- **الأعمدة:** كما في `235s`/`235t` حرفياً (لا عمود زائد على الإنتاج).
- **القيود:** PK لكل جدول؛ `UNIQUE(external_mid)`؛ `UNIQUE(platform,page_id,user_ref)`؛ `UNIQUE(ig_account_id)`؛ فحوص `direction`, `platform`, `status`؛ FKs إلى `projects`, `crm_lead_intake`, `clients`, `employees`, `mkt_integrations`, و`social_agent_threads_page_fk`.
- **الفهارس:** المفاتيح أعلاه + `social_agent_messages_thread_idx (thread_id, created_at)`.
- **السياسات:** قراءة الخمسة بـ`can_manage_lead_intake()`؛ كتابة `kb` و`pages` بها أيضاً؛ لا سياسة كتابة على `threads/messages/settings` (الدالّة تكتب بمفتاح الخدمة).
- **دالّة الاستلام:** `social_agent_takeover` — `security definer`، تنفيذ `postgres` و`service_role` **فقط**.

## ٤. الاعتماديات التي يلمسها v5

| النوع | العنصر | قراءة/كتابة |
|---|---|---|
| جداول | `social_agent_pages`, `social_agent_settings`, `social_agent_kb`, `projects` (`status='نشط'`), `employees` | قراءة |
| جداول | `social_agent_threads`, `social_agent_messages`, `crm_lead_intake`, `notifications`, `mkt_event_errors` | كتابة |
| دوالّ | `normalize_iraqi_phone(p)`, `intake_lead(p_intake_id)`, `mkt_integration_secret(p_integration)` | نداء |
| محفّزات تنطلق من كتاباته | على `crm_lead_intake`: `trg_mkt_intake_resolve`, `trg_mkt_intake_resolve_upd`, `trg_mkt_intake_touchpoint`, `trg_z_lead_intake_stamp`؛ على `notifications`: `notifications_esc_viewed`, `notifications_read_at` | — |
| ثم عبر `intake_lead` | `clients`، التوزيع (`auto_assign_client`)، نشاط «عاد عبر…» للمكرّر، الإشعارات | — |
| Meta | `POST /{page_id}/messages` (`messaging_type: RESPONSE`)، `GET /{user}?fields=` | — |

## ٥. السلوك المثبَّت (٣٢ حالة — `npm run test:edge`)

تشغّل ملف المستودع نفسه على قاعدة وهمية بقيودها الفريدة الحقيقية، ومحاكيَي Meta وClaude:

- **البوّابة (٨):** GET بالرمز الصحيح/الخاطئ؛ 405؛ 401 بلا توقيع أو بتوقيع خاطئ دون أي كتابة؛ JSON تالف ⇒ 200؛ كائن غير page/instagram ⇒ 200 بلا عمل؛ **حدث `leadgen` يُتجاهل**؛ صفحة غير مسجّلة/غير فعّالة.
- **مسار الردّ (١١):** الوارد ← الاسم ← Claude (`claude-sonnet-5-5`، `max_tokens 800`، الأداتان) ← Graph ← الصادر بالرموز؛ **التعليمات بلقطة حرفية**؛ إنستغرام وتقسيم ١٠٠٠ حرف؛ منع التكرار بـ`external_mid`؛ `human` و`enabled=false` يحفظان ولا يردّان؛ تجميع ٤ ث؛ التحويل لـhuman أثناء الانتظار؛ دمج التاريخ و`max_history`؛ المرفقات والـpostback؛ `persona` و`project_ids`.
- **الـecho (٤):** ردّ موظف ⇒ human + حفظه `model=human`؛ بلا نصّ ⇒ «[رد موظف]»؛ صدى ردّ الـAgent نفسه يُتجاهل؛ echo بـ`app_id` يُتجاهل.
- **الأدوات (٧):** `save_lead` كاملاً (أرقام عربية، الصفّ، `intake_lead`، ربط المحادثة، `tool_result`، جمع الرموز)؛ رقم غير صالح؛ مكرّر (23505)؛ فشل `intake_lead`؛ ليد سابق يغيّر التعليمات؛ `handoff_to_human` بإشعاره؛ الرجوع إلى `handoff_employee_id`.
- **الفشل (٢) — الثغرات كما هي:** G2 خطأ Claude ⇒ خطأ مسجّل، لا ردّ، **لا إعادة محاولة**؛ G3 فشل Meta ⇒ **الردّ المولَّد يضيع**.

**فحص أن الاختبارات تكشف التغيير:** غيّرتُ مؤقتاً `max_tokens` إلى 801 ⇒ فشل اختبار؛ ثم حذفتُ كلمة «بغدادية» من التعليمات ⇒ فشلت لقطة التعليمات. أُعيد الملف بعدها وتطابقت بصمته sha256 مع الأصل.

## ٦. حدود التحقّق — بصراحة

- **المطابقة بايتاً ببايت للدالّة لم تُثبَت آلياً.** لا رمز وصول لـSupabase CLI على هذا الجهاز، وأداة MCP تعيد المصدر نصّاً فقط. نسختُ المصدر من ذلك النص وراجعته، والاختبارات تثبّت السلوك والتعليمات حرفياً. للتحقّق القاطع (دقيقة واحدة، قراءة فقط) من جهاز عليه `supabase login`:
  ```
  supabase functions download social-agent --project-ref edgblrqkushnznhmuxln --workdir %TEMP%\sa-v5
  git diff --no-index %TEMP%\sa-v5\supabase\functions\social-agent\index.ts supabase\functions\social-agent\index.ts
  ```
  المتوقَّع: لا فرق، عدا احتمال نهايات الأسطر.
- **الاختبارات تحت Node لا Deno.** ما يخصّ Deno (`Deno.serve`، `Deno.env`، `EdgeRuntime`) مُحاكى؛ و`EdgeRuntime` غائب فيُنتظَر العمل قبل الردّ (على الخادم يُردّ 200 أولاً). المنطق نفسه لا يتغيّر.
- **تكامل Meta الحقيقي لم يُختبر** (لا إرسال لأي حساب). أسرار Meta وClaude لم تُقرأ.

## ٧. اكتشافات الخطوة صفر

| # | الاكتشاف | الأثر على المرحلة التالية |
|---|---|---|
| F1 | الصلاحيات الافتراضية للدوال في `public` (من `postgres`): التنفيذ لـ`postgres` و`service_role` فقط. لذا `social_agent_takeover` **لا يستطيع أي موظف ندائها** اليوم | كل دالّة RPC في 237 تحتاج `grant execute … to authenticated` صريحاً — وإلا تفشل الواجهة بصمت |
| F2 | `handoff_employee_id` موجود بياناً لا في الهجرة؛ `handoff_reply` غير مستعمل في الكود | تُنقل الإعدادات إلى `ai_agents` بقيمها الحالية، ويُوثَّق أن `handoff_reply` غير فعّال |
| F3 | لا محفّز تدقيق (`audit_row`) على أيٍّ من الجداول الخمسة | تعديلات المعرفة والصفحات اليوم بلا أثر — يُضاف في 237 |
| F4 | الجداول ليست في منشور Realtime | يُضاف في 237 لصندوق المحادثات |
| F5 | v5 يتجاهل أحداث `leadgen` على كائن الصفحة (مثبَّت باختبار) | يؤكّد مخاطرة رابط Meta الواحد (D6) — تُفحص قبل أي تغيير |
| F6 | `authenticated` يملك امتيازات INSERT/UPDATE/DELETE على الجداول الخمسة، وRLS وحدها تمنع | سليم ما دامت RLS مفعّلة؛ الفحص `235u` يراقب ذلك |

## ٨. ما لم يُلمس

لا هجرة طُبّقت، لا دالّة نُشرت أو استُبدلت، لا جدول أو دالّة حُذفت، لا إعداد في Meta أو Claude تغيّر، لا commit ولا push.

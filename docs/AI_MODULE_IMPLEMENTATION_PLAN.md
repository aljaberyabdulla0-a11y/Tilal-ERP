# خطة تنفيذ «مركز إدارة الذكاء الاصطناعي»

> ٢٠٢٦-١٢-٠٦. ترقيم الهجرات يبدأ من **237** (آخر مطبّق 236). كل هجرة معها ملف اختبار `NNNb_*_tests.sql` بنمط `ROLLBACK_OK | T1…`،
> وتُطبَّق على الإنتاج **بموافقة صريحة فقط**، والواجهة لا تُدفع قبل هجرتها.

---

## ١. التنقّل والشاشات

عنصر واحد في القائمة الجانبية «مركز الذكاء» (`/dashboard/ai`) يظهر لمن له `ai_agents:read` أو `ai_conversations:read`، وشريط تبويب `ai-nav.tsx` على نمط `mkt-nav.tsx`:

| المجموعة | الشاشة | المسار |
|---|---|---|
| التشغيل | نظرة عامة | `/dashboard/ai` |
| | الوكلاء | `/dashboard/ai/agents` |
| | المحادثات المباشرة (ثلاثة أعمدة) | `/dashboard/ai/inbox` |
| | سجلّ النشاط | `/dashboard/ai/activity` |
| | ذكاء الليدات | `/dashboard/ai/leads` |
| التدريب | استوديو التدريب (لوحة الحالة والمسودّات) | `/dashboard/ai/training` |
| | معرفة المشاريع (حقائق ERP الحيّة + المدخلات + الوثائق) | `/dashboard/ai/knowledge` |
| | أمثلة المحادثات | `/dashboard/ai/examples` |
| | تدريب المبيعات (الاعتراضات) | `/dashboard/ai/objections` |
| | التعليمات وإصداراتها | `/dashboard/ai/prompts` |
| | ساحة التجربة | `/dashboard/ai/playground` |
| | مركز التقييم | `/dashboard/ai/evals` |
| الإدارة | قواعد الأتمتة | `/dashboard/ai/rules` |
| | التحليلات | `/dashboard/ai/analytics` |
| | التكاملات (الصفحات والحسابات) | `/dashboard/ai/integrations` |
| | الإعدادات | `/dashboard/ai/settings` |

كل شاشة: حالات تحميل/خطأ/فراغ من `components/dashboard/states`، أزرار تُخفى بلا صلاحية (والخادم يرفض أيضاً)، عربي/إنجليزي عبر `i18n`، RTL.

## ٢. الصلاحيات

وحدات جديدة في `role_permissions` (لا نظام ثانٍ)، تُفحص بـ`has_permission(module, action)`:

| صلاحية المواصفة | الوحدة : الفعل |
|---|---|
| ai.view | `ai_agents:read` |
| ai.agents.manage · ai.integrations.manage · ai.settings.manage | `ai_agents:manage` |
| ai.agents.control | `ai_agents:update` |
| ai.conversations.view | `ai_conversations:read` |
| ai.conversations.takeover | `ai_conversations:update` |
| (موافقة المسودّات في الوضع المُراقَب) | `ai_conversations:approve` |
| ai.leads.manage | صلاحيات `crm` القائمة — لا جديد |
| ai.training.manage | `ai_training:create` + `update` |
| ai.training.approve | `ai_training:approve` |
| ai.training.publish | `ai_training:manage` |
| ai.analytics.view | `ai_analytics:read` (+ `view_financial` لأرقام الإيراد) |

المقترح الافتراضي (D4 — للمالك تعديله):

| الدور القائم | الوكلاء | المحادثات | التدريب | التحليلات |
|---|---|---|---|---|
| `admin`, `general_manager` | manage | read/update/approve — all | create/approve/manage | read + financial |
| `marketing_manager` | manage | read/update/approve — all | create/approve/manage | read + financial |
| `sales_manager` | read | read/update/approve — all | create/approve (اعتراضات وأمثلة) | read + financial |
| `supervisor` (مشرف مبيعات) | read | read/update — فريقه | create | read — فريقه |
| `followup_manager` | read | read/update — all (يرى اليوم) | — | read |
| `marketing_employee` بمنصب `MKT-AI` (المشغّل) | read | read/update — all | create | read |
| `sales_employee` | — | read — محادثات عملائه فقط (`my_visible_client_ids`) | — | — |
| `viewer` | read | read | — | read |

الـRLS على `social_agent_*` و`ai_*`: `(select has_permission(...))` مرة للاستعلام، والنطاق «فريقه/عملائه» بـ`client_id in (select my_visible_client_ids())` (نمط 211). `can_manage_lead_intake()` يبقى كافياً لمن يملكه اليوم كي لا يفقد أحد وصولاً.

## ٣. الهجرات المقترحة

| # | الملف | المحتوى | يحتاج موافقة خاصة |
|---|---|---|---|
| — | `sql/235s_social_agent_core.sql`, `235t_social_agent_pages.sql` | **نسخ** الهجرتين المطبّقتين ٢٠٢٦-١٢-٠٣ كما هما (توثيق، لا تُطبَّق) | لا |
| 237 | `ai_foundation` | `ai_agents` (+صفّ من الإعدادات الحالية)، أعمدة `social_agent_pages/threads/messages/kb` الجديدة، `ai_activity_log`، صلاحيات `role_permissions`، RLS، دوال الحالة والاستلام، تدقيق، إضافة الجداول لـRealtime | — |
| 238 | `ai_pipeline` | `ai_webhook_events`، طابور `ai_agent_jobs` + DLQ، `ai_claim_thread`، مهمة `pg_cron` كل 10 ث | **`create extension pgmq`** |
| 239 | `ai_erp_facts` | `ai_project_facts`, `ai_search_units`, `ai_payment_plan` (service_role فقط) | — |
| 240 | `ai_knowledge` | دورة حالة المعرفة، `ai_knowledge_releases`، الوثائق والمقاطع (FTS + trigram)، حاوية `ai-knowledge` | (لاحقاً 240v: `create extension vector` — D2) |
| 241 | `ai_prompts_training` | `ai_prompt_versions` (+ الإصدار 1 = تعليمات v5 الحالية حرفياً)، الأمثلة، الاعتراضات، الملاحظات | — |
| 242 | `ai_eval` | الحالات والتشغيلات والنتائج + شرط النشر + حالات حرجة أولية (سعر، توفّر، سرّية، تصعيد) | — |
| 243 | `ai_crm_link` | `ai_qualify_thread`، طلب الزيارة ← مهمة، `ai_thread_create_lead`، عرض الإسناد | — |
| 244 | `ai_rules` | قواعد الأتمتة وإصداراتها + ربط SLA بمحرّك التصعيد | — |
| 245 | `ai_analytics` | `ai_overview`, `ai_analytics` + فهارس | — |

كلها إضافات (`create … if not exists`، `add column if not exists`)؛ لا `drop` ولا `rename` لشيء قائم. كل ملف يبدأ بفحص مسبق لما يعتمد عليه.

## ٤. المراحل ومعايير القبول

| المرحلة | المخرجات | معيار القبول (يُختبر لا يُفترض) |
|---|---|---|
| **0 — الإنقاذ** (قبل كل شيء) | `supabase/functions/social-agent/index.ts` = v5 حرفياً + نسخ الهجرتين | مطابقة البصمة مع المنشور؛ لا تغيير على الخادم |
| 1 — التدقيق | الوثائق الأربع | ✅ هذه الوثيقة |
| 2 — الأساس | 237 + القائمة + شاشة «الوكلاء» + دوال الحالة | T: تغيير الحالة ذرّي ومُدقَّق؛ غير المخوَّل يُرفض (تحت `set local role authenticated`)؛ v5 يعمل بلا تغيير |
| 3 — المراقبة | النظرة العامة، صندوق المحادثات (قراءة + Realtime)، سجلّ النشاط | رسالة جديدة تظهر بلا تحديث؛ موظف مبيعات يرى محادثات عملائه فقط |
| 4 — التحكّم والتشغيل الدائم | 238 + العامل + v6 الاستقبال + الاستلام/الإرجاع/الإسناد/الإغلاق + الوضع المُراقَب + إرسال الموظف | تكرار الويبهوك لا يُنتج ردّين؛ قتل العامل في المنتصف ⇒ الردّ يصل بعد المهلة؛ الإيقاف لا يوقف الحفظ؛ لا ردّ للوكيل بعد الاستلام؛ فشل Graph ⇒ `failed` ظاهر + إعادة |
| 5 — استوديو التدريب | 239–241 + شاشات المعرفة والوثائق والأمثلة والاعتراضات والتعليمات | سؤال سعر لاماك يُجاب من `units` الحيّة مع المصدر؛ مشروع بلا سعر ⇒ «يوضّحه المختص»؛ تعديل مسودّة لا يصل الإنتاج |
| 6 — التجربة والتقييم | 242 + الساحة + مركز التقييم + النشر + التراجع | المحاكاة لا ترسل ولا تكتب في CRM؛ نشر يفشل بحالة حرجة واحدة؛ التراجع يعيد الإصدار السابق فوراً |
| 7 — CRM | 243 + ذكاء الليدات + التأهيل + المهام | رقم موجود ⇒ لا عميل مكرّر؛ حقول التأهيل تُملأ دون طمس؛ مهمة متابعة للمالك الصحيح |
| 8 — المبيعات | ربط الإسناد | حجز لعميل جاء من الوكيل يظهر منسوباً إليه |
| 9 — التحليلات | 245 + الشاشة | كل رقم من استعلام على سجلات فعلية؛ الإيراد لمن يملك `view_financial` فقط |
| 10 — الجاهزية | مراجعة أمنية، `get_advisors`، اختبار حمل خفيف، دليل تشغيل | لا تحذير أمني جديد؛ لا مفتاح في حزمة المتصفّح |

بعد كل مرحلة: قائمة الملفات المُنشأة/المعدّلة، تغييرات القاعدة، نتائج `vitest` و`tsc --noEmit` و`next lint` واختبارات SQL — والفاشل يُذكر كما هو.

## ٥. الاختبار

- **SQL:** كل هجرة `NNNb` بحالات `T1…Tn` داخل `do $$ … raise exception 'ROLLBACK_OK | …' $$` — تُجرّب على الإنتاج في كتلة متراجعة قبل التطبيق (درس 235: PGlite فاته خطأ إنتاج). صلاحيات تُختبر تحت `set local role authenticated`.
- **TS:** منطق صافٍ (حارس الأسعار، تقسيم النص، تحويل التاريخ إلى رسائل، تحليل ويبهوك) باختبارات `vitest` بلا شبكة.
- **دوالّ الحافة:** أحداث Meta مسجّلة (بلا بيانات زبائن حقيقيين) تُعاد على دالّة منشورة في `test_mode` بحساب مختبِر.
- **التقييم:** حالات حرجة تُشغَّل على Claude فعلاً — **لها كلفة** تُقدَّر وتُعرض قبل كل تشغيل.
- لا تُستعمل بيانات وهمية كبيانات إنتاج؛ صفوف المحاكاة كلها `is_test=true` ومستبعدة من التحليلات.

## ٦. قرارات المالك المطلوبة

| # | القرار | التوصية |
|---|---|---|
| D1 | نموذج الردود | إبقاء `claude-sonnet-5-5` (اختيارك الحالي) قابلاً للتغيير لكل وكيل، مع `fallbacks` عند الرفض |
| D2 | البحث الدلالي (pgvector + مزوّد تضمين خارجي = مفتاح ومزوّد جديدان) | ابدأ بالبحث الهجين النصّي (FTS + trigram) — المعرفة صغيرة (٢١ مدخلاً)؛ قرّر المتّجهات حين تتجاوز الوثائق بضع مئات من المقاطع |
| D3 | أسعار المشاريع السبعة بلا وحدات في ERP | (أ) إدخال الوحدات وأسعارها في ERP — الأصحّ؛ أو (ب) مدخل «بيان سعر معتمد» بمعتمِد وتاريخ انتهاء ≤ ٣٠ يوماً يُرفض بعده آلياً. حتى القرار: الوكيل لا يذكر سعراً لهذه المشاريع |
| D4 | مصفوفة الأدوار (§٢) | كما في الجدول |
| D5 | تثبيت `pgmq` | نعم (طوابير Supabase الرسمية) |
| D6 | رابط ويبهوك Meta | تحقّق من اللوحة ثم الموجّه الواحد (`AI_AGENT_INTEGRATION_PLAN.md` §٣) |
| D7 | ردّ الموظف بعد ٢٤ ساعة | طلب وسم `HUMAN_AGENT` من Meta، أو الاكتفاء بالتنبيه في الصندوق |
| D8 | عتبة «ليد مؤهّل» | رقم صالح + مشروع + معلومة تأهيل واحدة على الأقل (§٧ من خطة الدمج) |

## ٧. ما لا يُفعل بلا إذن صريح

تطبيق أي هجرة على `tilal-crm` · نشر أي دالّة حافة (خاصةً استبدال `social-agent` v5) · تغيير رابط الويبهوك في Meta · تثبيت إضافات · الدفع إلى `main` · تشغيل تقييمات مدفوعة.

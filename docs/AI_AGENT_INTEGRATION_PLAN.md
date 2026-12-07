# خطة دمج الـAgent — من `social-agent` v5 إلى تشغيل دائم قابل للتحكّم

> ٢٠٢٦-١٢-٠٦. يُبنى على الـAgent القائم (انظر `AI_ERP_ARCHITECTURE_AUDIT.md` §٦). لا إعادة كتابة من الصفر:
> المسار نفسه (Meta ← تلال ← Claude ← Meta ← البوّابة)، مع فصل الاستقبال عن التنفيذ وإضافة الحوكمة.

---

## ١. المبادئ

1. **الاستقبال لا يتوقّف أبداً.** إيقاف الوكيل يوقف الردّ فقط؛ الويبهوك يحفظ كل حدث وكل رسالة دائماً.
2. **كل حدث يُكتب قبل أن يُعالَج** (درس 218): خام ← رسالة ← مهمة في الطابور. ما يفشل يبقى صفّاً ظاهراً يُعاد، لا سطراً في سجلّ.
3. **الحالة في القاعدة لا في الواجهة.** كل زرّ تحكّم = دالّة SQL ذرّية تتحقّق من الصلاحية وتكتب الحدث في السجلّ. العامل يقرأ الحالة قبل كل خطوة مؤثّرة.
4. **الأسرار على الخادم.** رمز الصفحة في Vault، مفتاح Claude في أسرار Supabase. المتصفّح لا يرى شيئاً منها؛ إرسال الموظف يمرّ بالخادم.
5. **الحقائق من ERP بأدوات، لا من الذاكرة.** السعر والتوفّر وخطة الدفع تُقرأ لحظة السؤال بدوال قائمة بيضاء.
6. **المنشور فقط يصل الزبون.** تعليمات ومعرفة بإصدارات؛ الوكيل الإنتاجي يقرأ الإصدار النشط فقط.

## ٢. المسار المستهدف

```
Meta ──POST──► social-agent (الاستقبال، <1 ث)
                 1. تحقّق التوقيع HMAC
                 2. ai_webhook_events  (event_key فريد ⇒ منع التكرار)
                 3. social_agent_threads upsert + social_agent_messages (status=received, external_mid فريد)
                 4. ai_activity_log  MESSAGE_RECEIVED
                 5. pgmq.send('ai_agent_jobs', {thread_id, message_id}, delay=4s)   ← تجميع الرسائل المتتالية
                 6. نقرة بلا انتظار للعامل (pg_net/fetch) ثم 200
                                    │
pg_cron كل 10 ث ──► social-agent-worker  ◄── النقرة
                 1. pgmq.read(vt=120s)  — ما لم يُحذف يعود بعد المهلة (إعادة محاولة تلقائية)
                 2. ai_claim_thread(thread)  — قفل المحادثة (FOR UPDATE SKIP LOCKED)؛ رسالة أحدث في الطريق ⇒ تُترك لها
                 3. بوّابة الحالة: agent.status=running ∧ auto_reply ∧ thread.owner_kind=agent ∧ mode≠manual
                 4. السياق: إصدار التعليمات النشط + إصدار المعرفة النشط + آخر N رسالة + حالة الليد
                 5. Claude (SDK، أدوات ERP للقراءة)  → ai_activity_log: INTENT_CLASSIFIED, PROJECT_IDENTIFIED, KNOWLEDGE_RETRIEVED, RESPONSE_GENERATED
                 6. supervised ⇒ رسالة status=draft + إشعار للمراجِع، وتنتهي المهمة
                    autonomous ⇒ رسالة status=queued (idempotency_key = job+part)
                 7. إعادة فحص الحالة (الموظف ربما استلم أثناء التوليد) ثم الإرسال إلى Graph
                 8. sent | failed (+ attempts, error) → RESPONSE_SENT | RESPONSE_FAILED
                 9. pgmq.delete ؛ بعد 5 محاولات ⇒ ai_agent_jobs_dlq + إشعار حرج
Meta ──delivery/read──► social-agent ⇒ تحديث delivered_at / read_at
```

لماذا `pgmq` + دالّة حافة وليس Vercel Queues/Workflows: كل ما يلزم موجود في Supabase (pg_cron، pg_net، Vault، الأسرار، الدوالّ القائمة)، ولا يُدخل بنية ثانية ولا ينقل رمز الصفحة إلى Vercel. `pgmq` طابور دائم داخل Postgres مع مهلة رؤية ومحاولات — يحتاج موافقة على `create extension pgmq`. البديل إن رُفض: جدول مهام بـ`FOR UPDATE SKIP LOCKED` (نفس السلوك، كود أكثر).

## ٣. موجّه ويبهوك Meta (R-META-1)

قبل أي تغيير: يتحقّق المالك في لوحة تطبيق Meta ← Webhooks ← Page/Instagram من **الرابط المسجّل** والحقول المشترك بها.
المقترح: `social-agent` يصبح نقطة الاستقبال الوحيدة لكائني Page وInstagram:
- `entry[].messaging[]` (رسائل، postbacks، delivery، read) ← مسار الـAgent أعلاه.
- `entry[].changes[field=leadgen]` ← يُكتب في `crm_lead_intake` (`بانتظار الجلب`) ويُترك لـ`meta-leads` بمهمّته المجدولة القائمة (`meta-leads-retry`) — لا نسخ لمنطق الجلب.
`meta-leads` يبقى كما هو (الكنس الساعيّ وإعادة المحاولة)، ويبقى رابطه صالحاً.

## ٤. آلة الحالات

**الوكيل (`ai_agents.status`):** `running ⇄ paused`، `running|paused → stopped`، `stopped → running` (= «تشغيل»/«إعادة تشغيل»).
`paused` = لا ردود جديدة، المهام تُؤجَّل (تعود للطابور)؛ `stopped` = لا ردود، المهام تُحذف مع حدث `skipped_agent_stopped` (الرسائل محفوظة، والمحادثة تظهر «بانتظار موظف»).
**الوضع (`mode`):** `autonomous | supervised | manual`. `test_mode` = يردّ فقط على حسابات مُدرجة كمختبِرين.

**المحادثة (`owner_kind`):** `agent → human` (استلام موظف، أو `handoff_to_human`، أو ردّ يدوي من صندوق الصفحة) · `human → agent` (إرجاع) · أيّهما `→ closed`.
**منع الردود المتنافسة:** العامل يقفل المحادثة ويعيد فحص `owner_kind` قبل الإرسال مباشرة؛ إرسال الموظف من ERP يمرّ بـ`ai_send_human_message` التي تشترط `owner_kind='human' and owner_employee_id = me` (أو صلاحية إشراف) وتقفل الصف نفسه. لا يوجد طريق يُرسل فيه الاثنان معاً.

## ٥. أدوات الوكيل (قراءة ERP + أفعال محدودة)

كلها دوال `security definer` بـ`search_path` ثابت، **قابلة للتنفيذ من `service_role` فقط**، ترجع JSON بأعمدة القائمة البيضاء (`AI_ERP_DATABASE_MAPPING.md` §٤)، وكل نداء يُسجَّل `KNOWLEDGE_RETRIEVED` بمصدره.

| الأداة | الدالّة | تُرجع |
|---|---|---|
| `get_project_facts` | `ai_project_facts(p_project)` | الاسم، الموقع، الأبراج/الطوابق، أنواع ومساحات الوحدات (من `units`)، عدد المتاح، المدى السعري للمتاح المسعّر، خطة الدفع المعتمدة السارية |
| `search_available_units` | `ai_search_units(p_project, p_min_area, p_max_area, p_type, p_rooms, p_limit)` | وحدات `متاحة` فقط: الرمز، البرج/الطابق، المساحة، الغرف، الاتجاه، السعر وسعر المتر — **وإن لا سعر: `price: null` صراحةً** |
| `get_payment_plan` | `ai_payment_plan(p_project, p_price)` | مكوّنات الخطة المعتمدة + جدول بـ`payment_plan_quote()` لسعر وحدة |
| `search_knowledge` | `ai_search_knowledge(p_agent, p_query, p_project, p_limit)` | مقاطع من **إصدار المعرفة النشط** فقط، بترتيب هجين (FTS + trigram، ثم متّجهات بعد D2) مع المصدر |
| `save_lead` | (قائم، يُوسَّع) | + حقول التأهيل المهيكلة ← `ai_qualify_thread()` |
| `request_visit` | `ai_request_visit(...)` | مهمة متابعة للموظف المسؤول (منطق المهام القائم) |
| `handoff_to_human` | (قائم) | + حدث `HUMAN_HANDOFF` + SLA عبر التصعيد 231 |

قاعدة السعر في التعليمات **وفي الكود**: ردّ يحتوي رقماً بصيغة سعر دون أن تكون أداة سعرية قد أُرجعته في الدور نفسه ⇒ لا يُرسل، يُحوَّل إلى «يوضّحه المختص» + حدث `PRICE_GUARD_BLOCKED`. هذا فحص آلي بعد التوليد، لا ثقة بالنموذج.

## ٦. Claude

- الانتقال من `fetch` الخام إلى `npm:@anthropic-ai/sdk` داخل Deno (أنواع، إعادة محاولة 429/5xx، أخطاء مُصنّفة).
- النموذج من `ai_agents.model` — اليوم `claude-sonnet-5-5` كما اختاره المالك. يُضاف `fallbacks: "default"` (beta `server-side-fallback-2026-07-01`) حتى لا يبقى زبون بلا ردّ عند رفض أمنيّ خاطئ؛ ويُعامَل `stop_reason: "refusal"` بتحويل لموظف.
- التعليمات الثابتة (إصدار التعليمات + المعرفة العامة) أولاً مع `cache_control`، والمتغيّر (اسم الزبون، حالة الليد، التاريخ) بعدها — كي يعمل التخزين المؤقت.
- يُحفظ لكل ردّ: `model`, `prompt_version_id`, `knowledge_release_id`, الأدوات ومصادرها، الرموز. **لا يُحفظ التفكير** (`thinking` يُترك مخفيّاً افتراضياً).
- الوثائق الممسوحة والجداول: Claude يقرأ PDF والصور مباشرة لاستخراج النص — لا خدمة OCR إضافية.

## ٧. الليد والـCRM

1. `save_lead` يتطلّب رقماً عراقياً صالحاً (`normalize_iraqi_phone` — قائم).
2. صفّ `crm_lead_intake` (`provider='social_agent'`, `external_id = thread:phone_key` — قائم) ثم `intake_lead()`: المطابقة بالهاتف ثم البريد، ربط المكرّر بنشاط «عاد عبر…»، الإنشاء، التوزيع، الإشعار — **كلها قائمة**.
3. جديد: `ai_qualify_thread(thread, payload)` يكتب حقول التأهيل في `clients` **فقط إن كانت فارغة** (لا يطمس ما أدخله موظف)، ويثبت فئة المحادثة: `inquiry` (بلا رقم) / `qualified` (رقم + مشروع + إحدى: ميزانية/نوع/توقيت) / `opportunity` (طلب زيارة أو نيّة صريحة).
4. معرّف المنصّة والمحادثة يبقيان في `crm_lead_intake.raw.agent` (قائم) + `social_agent_threads.client_id`.
5. لا يؤكّد الوكيل حجزاً، ولا يغيّر حالة وحدة، ولا يعطي خصماً، ولا يمسّ المال — لا أداة لذلك أصلاً.

## ٨. عقود الواجهات

### دوالّ SQL (RPC، بجلسة المستخدم، تتحقّق من الصلاحية داخلها، وتكتب `ai_activity_log`)
| الدالّة | الصلاحية | الفعل |
|---|---|---|
| `ai_agent_set_state(p_agent, p_status)` | `ai_agents:update` | تشغيل/إيقاف/إيقاف مؤقت/استئناف/إعادة تشغيل |
| `ai_agent_set_mode(p_agent, p_mode, p_auto_reply, p_test_mode)` | `ai_agents:update` | تغيير الوضع |
| `ai_thread_takeover(p_thread)` / `ai_thread_release(p_thread)` | `ai_conversations:update` | استلام / إرجاع للوكيل |
| `ai_thread_assign(p_thread, p_employee)` | `ai_conversations:update` | إسناد موظف |
| `ai_thread_close(p_thread)` | `ai_conversations:update` | إغلاق |
| `ai_send_human_message(p_thread, p_body)` | مالك المحادثة | يضيف رسالة `queued` + مهمة إرسال (الإرسال الفعلي في العامل، الرمز لا يغادر الخادم) |
| `ai_approve_draft(p_message, p_body)` / `ai_reject_draft` | `ai_conversations:approve` | الوضع المُراقَب |
| `ai_thread_create_lead(p_thread, …)` | `crm:create` | تحويل يدوي عبر البوّابة |
| `ai_prompt_*`, `ai_kb_*`, `ai_release_publish(p_release)` | `ai_training:create/approve/manage` | دورة المسودّة ← المراجعة ← الاعتماد ← النشر؛ النشر يشترط تشغيل تقييم ناجحاً بكل الحرجة |
| `ai_inbox(p_filters)`, `ai_thread_detail(p_thread)`, `ai_overview(p_from, p_to)`, `ai_analytics(p_from, p_to, p_group)` | `ai_*:read` | قراءات مجمّعة بنداء واحد (لا N+1 — درس 2026-10-14) |

### دوالّ الحافة
| النقطة | المصادقة | الغرض |
|---|---|---|
| `GET/POST /functions/v1/social-agent` | توقيع Meta | الاستقبال فقط (§٢) |
| `POST /functions/v1/social-agent-worker` | `x-cron-secret` (Vault، نمط 200) | تفريغ الطابور |
| `POST /functions/v1/social-agent-worker` `{mode:"playground"}` | JWT مستخدم + `ai_training:create` | محاكاة: نفس العقل، `is_test`، **بلا إرسال ولا CRM** (الأدوات الكاتبة تُستبدل بمحاكيات تُرجع «لم يُحفظ — محاكاة») |
| `{mode:"eval", run_id}` | JWT + `ai_training:approve` | تشغيل حالات التقييم |

### Next.js
صفحات `/dashboard/ai/*` تقرأ عبر RPC بجلسة المستخدم وتشترك في Realtime (`social_agent_threads`, `social_agent_messages`) تحت RLS. لا مسار API يحمل سرّاً؛ رفع الوثائق مباشرة إلى حاوية `ai-knowledge` الخاصة بسياسة تخزين.

## ٩. ترتيب الانتقال دون انقطاع

1. سحب v5 والهجرتين إلى المستودع كما هي (لا تغيير سلوك).
2. هجرة الأساس (إضافات فقط) — v5 يستمر بالعمل لأن الأعمدة الجديدة اختيارية.
3. نشر العامل أولاً (خامل)، ثم v6 للاستقبال يكتب في الطابور. الرجوع = إعادة نشر v5 المحفوظ في git.
4. تجربة على `test_mode` بحساب مختبِر قبل فتحه للجميع.

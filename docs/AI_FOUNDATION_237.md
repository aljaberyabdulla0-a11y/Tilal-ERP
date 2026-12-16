# الهجرة 237 — أساس «مركز إدارة الذكاء الاصطناعي»

> ٢٠٢٦-١٢-٠٧. الملفات: `sql/237_ai_foundation.sql` · الاختبارات `sql/237b_ai_foundation_tests.sql` · التراجع `sql/237r_ai_foundation_rollback.sql` · البيئة المعزولة `sql/isolated/` (`npm run test:sql237`).
> **الحالة: مكتوبة ومختبرة في بيئة معزولة فقط. لم تُطبَّق على الإنتاج. لم تُختبر في Staging كامل.**

---

## ١. ما تفعله ولماذا

| الطلب | ما في 237 |
|---|---|
| إعادة استعمال CRM والموظفين والصلاحيات | لا جدول عملاء أو ليدات أو موظفين أو أدوار جديد. الرؤية من `my_visible_client_ids()` و`my_scope_employees()` القائمتين، والصلاحيات وحدات جديدة في `role_permissions` القائم (تظهر في شاشة الأدوار ويعدّلها المدير من ERP) |
| عدم تغيير سلوك v5 | لا تغيير على كود الدالّة. المحفّزات على جداوله تلتقط الأحداث ولا تفشل أبداً (اختبار T3 يكسر السجلّ عمداً فتبقى كتابات v5 ناجحة) |
| صلاحية الاستلام للموظفين (F1) | دوالّ جديدة بصلاحية `EXECUTE` صريحة لـ`authenticated`، وفحص الدور والنطاق داخلها. `social_agent_takeover` القديمة تبقى كما هي دون منح (لا توسيع لما لا يُستعمل) |
| التدقيق | `ai_activity_log` (إلحاق فقط) لكل حدث تشغيلي + `audit_row()` القائم للتاريخ الكامل للإعدادات والمعرفة والوكلاء |
| الوقت الحقيقي | الجداول تُضاف لمنشور `supabase_realtime` القائم؛ Supabase Realtime يطبّق RLS على كل مشترك |
| تحكّم حقيقي لا شكلي | `ai_agent_set_state`/`ai_agent_set_mode` تكتب مفتاح v5 الفعلي `social_agent_settings.enabled` الذي يقرؤه v5 مع كل رسالة. «المراقَب» مرفوض صراحةً على v5 لأنه لا ينفّذه. القرار يُبنى على المفتاح الفعلي (مقفولاً) لا على `ai_agents.status`: إن غُيّر المفتاح مباشرةً فاختلفا، يصحّحهما أول نداء ويُسجَّل `drift_fixed` |

ما لا تفعله: لا تمسّ الوحدات والأسعار وخطط الدفع (هجرة لاحقة)، ولا Meta، ولا تُنشئ ليدات، ولا تحذف أو تعيد تسمية شيئاً قائماً.

## ٢. الجداول والأعمدة الجديدة

### `ai_agents` (جديد)
| العمود | النوع | ملاحظة |
|---|---|---|
| `id` | uuid PK | `gen_random_uuid()` |
| `code` | text unique | `^[a-z][a-z0-9-]{1,40}$` — البذرة `social-main` |
| `name`, `description` | text | |
| `agent_type` | text | `social_messaging` فقط الآن |
| `runtime` | text | `social-agent-v5` فقط الآن؛ فهرس فريد جزئي يمنع وكيلين على v5 (مفتاحه عامّ) |
| `status` | text | `running / paused / stopped` — البذرة من `social_agent_settings.enabled` |
| `mode` | text | `autonomous / supervised / manual` |
| `state_reason`, `state_changed_at`, `state_changed_by` → `profiles(id)` on delete set null | | |
| `created_at`, `created_by`, `updated_at` | | |

### `ai_activity_log` (جديد — إلحاق فقط)
`id` bigint identity · `at` · `agent_id` · `thread_id` · `message_id` · `event_type` (٢٨ نوعاً بقيد CHECK) · `actor_kind` (`customer/agent/employee/system`) · `actor_user_id` · `actor_name` · `status` (`ok/failed/skipped`) · `duration_ms` · `summary` · `metadata` jsonb · `error`.
**بلا مفاتيح أجنبية عمداً**: السجلّ يبقى بعد حذف محادثة أو رسالة ولا يُعدَّل أبداً. محفّز `ai_activity_log_immutable` يرفض UPDATE/DELETE لأي دور. **لا يُخزَّن نصّ رسالة** — عدد الأحرف والنموذج والرموز وأسماء الأدوات فقط.

### أعمدة على جداول قائمة (كلها nullable بلا قيمة افتراضية ⇒ لا إعادة كتابة للجدول)
| الجدول | العمود | المرجع |
|---|---|---|
| `social_agent_pages` | `agent_id` | → `ai_agents(id)` |
| `social_agent_threads` | `agent_id` | → `ai_agents(id)` (يُملأ تلقائياً من الصفحة) |
| | `assigned_employee_id` | → `employees(id)` on delete set null |
| | `assigned_at`, `assigned_by` → `profiles(id)` on delete set null | |
| | `taken_over_by` → `profiles(id)` on delete set null, `taken_over_at` | |
| | `closed_at`, `closed_by` → `profiles(id)` on delete set null | |

`status` يبقى العمود الذي يقرؤه v5 (`bot/human/closed`) — الاستلام يكتبه.

## ٣. الفهارس
`ai_agents_one_v5` (فريد جزئي) · `ai_activity_log_thread_idx (thread_id, at desc)` · `ai_activity_log_agent_idx (agent_id, at desc)` · `ai_activity_log_at_idx (at desc)` · `social_agent_threads_client_idx (client_id)` · `…_assigned_idx` · `…_taken_idx` · `…_agent_idx (agent_id, status)`.

## ٤. المحفّزات

| المحفّز | الجدول | الحدث | لماذا لا يكسر v5 |
|---|---|---|---|
| `ai_thread_defaults` | threads، BEFORE INSERT | يملأ `agent_id` من الصفحة | خطؤه ⇒ warning ويُكمل الإدراج |
| `ai_thread_activity` | threads، AFTER INSERT/UPDATE | `CONVERSATION_STARTED`، `HUMAN_HANDOFF` (v5: echo موظف أو أداة التحويل)، `RETURNED_TO_AGENT`، `CONVERSATION_CLOSED`، `LEAD_CREATED`، `LEAD_LINKED` | كتلة `exception when others` |
| `ai_message_activity` | messages، AFTER INSERT | `MESSAGE_RECEIVED` / `RESPONSE_SENT` / `HUMAN_MESSAGE_SENT` | كذلك |
| `ai_runtime_error` | `mkt_event_errors`، AFTER INSERT **when source='social-agent'** | `RESPONSE_FAILED` (Claude/Meta) أو `RUNTIME_ERROR`، مربوطة بالمحادثة عبر `mid` | كذلك؛ لا يعمل لـmeta-leads |
| `ai_config_activity` | settings / pages / kb | `CONFIG_UPDATED` / `KNOWLEDGE_UPDATED` | كذلك |
| `trg_audit_*` (القائم `audit_row()`) | ai_agents, settings, pages, kb | صف في `audit_log` بالقيم قبل/بعد والفاعل | المحفّز القائم في النظام |
| `ai_activity_log_immutable` | ai_activity_log | يرفض التعديل والحذف | — |

أحداث الدوالّ تُكتب من الدالّة نفسها باسم المستخدم، والمحفّز يتخطّاها (`tilal.ai_rpc`) — فلا يتكرّر حدث (اختبار T6.6).

## ٥. الدوالّ والصلاحيات

| الدالّة | من يناديها | الشرط |
|---|---|---|
| `ai_thread_takeover(thread, note)` | `authenticated` | `ai_conversations:update` + المحادثة في نطاقه؛ مستلمة من غيره ⇒ يُرفض إلا لنطاق `all` |
| `ai_thread_release(thread, note)` | `authenticated` | كذلك؛ يعيد فتح المغلقة |
| `ai_thread_assign(thread, employee, note)` | `authenticated` | كذلك + الموظف فعّال + داخل فريقه (إلا `all`)؛ يُشعر الموظف بنظام الإشعارات القائم |
| `ai_thread_close(thread, note)` | `authenticated` | كذلك |
| `ai_agent_set_state(agent, status, reason)` | `authenticated` | `ai_agents:update` |
| `ai_agent_set_mode(agent, mode, reason)` | `authenticated` | `ai_agents:manage`؛ `supervised` على v5 ⇒ خطأ `0A000` |
| `ai_conv_can`, `ai_conv_sees_all`, `ai_visible_thread_ids` | `authenticated` (تناديها السياسات) | قراءة فقط |
| `ai_log`, `ai_apply_runtime`, `ai_actor_name`, دوالّ المحفّزات | **لا أحد** (داخلية) | — |

الجداول الجديدة: `authenticated` = **SELECT فقط** (الافتراضي كان يمنحه كتابة — سُحبت)؛ `anon` لا شيء؛ `service_role` كل شيء (للتشغيل لاحقاً). لا يُستعمل مفتاح الخدمة في الواجهة.

### مصفوفة الأدوار (D4) — صفوف `role_permissions`

| الدور | ai_agents | ai_conversations | ai_training | ai_analytics |
|---|---|---|---|---|
| `admin`, `general_manager` | read, update, manage — all | read, update — all | create…manage — all | read, export — all |
| `marketing_manager` | read, update, manage — all | read, update — all | create…manage — all | read, export — all |
| `sales_manager` | read | read, update — all | — | read, export — all |
| `supervisor` (مشرف المبيعات) | — | read, update — **team** | — | — |
| `sales_employee`, `employee` | — | read — **own** | — | — |
| `viewer` | — | — | — | read |

- **own/team** يُحسبان من `my_visible_client_ids()` (عملائي/عملاء فريقي) ومن الإسناد والاستلام — نفس قواعد CRM اليوم.
- `employee` العامّ مُدرج لأن ١٣ من حسابات الإنتاج على هذا الدور (منهم موظفو المبيعات)، ولا يرى إلا محادثات عملائه. يُحذف صفّه من شاشة الأدوار إن أردتم.
- من يملك `can_manage_lead_intake()` اليوم (مدير النظام، مدير المتابعة، مدير التسويق) يبقى يرى ويستلم الكل — لا يفقد أحد وصولاً قائماً.
- `ai_training` و`ai_analytics` محجوزتان (`enforced=false` = «غير مُطبَّق بعد» في شاشة الأدوار).

## ٦. RLS
| الجدول | السياسة الجديدة | ملاحظة |
|---|---|---|
| `social_agent_threads` | `p237 ai threads read`: `id in (select ai_visible_thread_ids())` | تُضاف بجانب `social_threads_read` القائمة (OR) |
| `social_agent_messages` | `p237 ai messages read`: `thread_id in (…)` | كذلك |
| `ai_agents` | `p237 ai agents read` | `ai_agents:read` أو قارئ المحادثات أو التحليلات |
| `ai_activity_log` | `p237 ai activity read` | أحداث المحادثات المرئية + أحداث الوكيل العامّة لـ`ai_agents:read` |

الرؤية **مجموعة تُحسب مرة للاستعلام** (`in (select …)`) لا دالّة لكل صف — نمط 211 الذي حلّ مهلة الموظفين.

## ٧. الأثر على الجداول القائمة

| الجدول | التغيير | القفل/الأثر |
|---|---|---|
| `social_agent_threads` | +8 أعمدة nullable، +4 فهارس، +2 محفّز، +1 سياسة قراءة، Realtime | `ALTER` لحظي (بلا إعادة كتابة)؛ الفهارس على ٢ صفوف حالياً |
| `social_agent_messages` | +1 محفّز، +1 سياسة، Realtime | إدراج إضافي واحد في السجلّ لكل رسالة |
| `social_agent_pages` | +1 عمود، +2 محفّز | — |
| `social_agent_kb`, `social_agent_settings` | +2 محفّز لكلٍّ | — |
| `mkt_event_errors` | +1 محفّز بشرط `source='social-agent'` | لا يعمل لغير الـAgent |
| `app_modules` | +4 صفوف | تظهر في شاشة الأدوار |
| `role_permissions` | +19 صفاً | `on conflict do nothing` |
| `social_agent_settings` | بيانات: لا تغيير عند التطبيق؛ تتغيّر `enabled` فقط عند نداء دوالّ التحكّم | |

لا تغيير على: الدالّة `social_agent_takeover`، سياسات 235، `clients`، `crm_lead_intake`، `employees`، أي دالّة قائمة.

## ٨. مخطّط القاعدة بعد 237

```mermaid
erDiagram
  ai_agents ||--o{ social_agent_pages : "agent_id (جديد)"
  ai_agents ||--o{ social_agent_threads : "agent_id (جديد)"
  social_agent_pages ||--o{ social_agent_threads : page_id
  social_agent_threads ||--o{ social_agent_messages : thread_id
  social_agent_threads }o--o| crm_lead_intake : lead_intake_id
  social_agent_threads }o--o| clients : client_id
  social_agent_threads }o--o| employees : "assigned_employee_id (جديد)"
  social_agent_threads }o--o| profiles : "taken_over_by / closed_by / assigned_by (جديد)"
  social_agent_pages }o--o| mkt_integrations : "integration_id (رمز Vault)"
  social_agent_pages }o--o| employees : assign_to
  social_agent_kb }o--o| projects : project_id
  ai_activity_log }o..o| social_agent_threads : "thread_id (بلا FK)"
  ai_activity_log }o..o| ai_agents : "agent_id (بلا FK)"
  app_modules ||--o{ role_permissions : "module (ai_* جديدة)"
  roles ||--o{ role_permissions : role_code
  clients }o--o| employees : owner_id
```

## ٩. الاختبار

### البيئة المعزولة (`npm run test:sql237`)
PGlite 0.4.6 = **PostgreSQL 17.5** في الذاكرة (الإنتاج 17.6)، بنية فقط منسوخة من فهرس الإنتاج (`sql/isolated/clone_base.sql`) + ملفّا 235s/235t حرفياً + بيانات وهمية. لا اتصال بالإنتاج.

| # | الخطوة | النتيجة |
|---|---|---|
| 05 | 235u على النسخة | **SNAPSHOT_OK** — النسخة تطابق بصمات الإنتاج لجداول الـAgent |
| 07 | تطبيق 237 (معاملة واحدة) | ✓ |
| 08 | 235u بعد 237 | SNAPSHOT_DRIFT (متوقّع) |
| 10, 12, 19 | 237b بعد التطبيق، وبعد إعادة التطبيق، وبعد التراجع ثم التطبيق | **ROLLBACK_OK** ×3 |
| 11 | إعادة تطبيق 237 | ✓ (آمن التكرار، لا صفوف مكرّرة) |
| 13–17 | التراجع 237r مرتين | ✓ · 235u = **SNAPSHOT_OK** · **760/760 عنصراً من المخطّط مطابقة لما قبل 237** (أعمدة، قيود، فهارس، سياسات، محفّزات، دوالّ وصلاحياتها، منشورات، صلاحيات الجداول، صفوف الصلاحيات والإعدادات) |
| 20 | 237 بعد التراجع | 921 عنصراً مطابقة للتطبيق الأول — 237 تضيف **161 عنصراً** |

### 237b (T1–T10)
البنية والبذرة · مسار كتابة v5 بدور `service_role` (٩ أحداث) · **المحفّزات لا تُسقط كتابة v5** · السجلّ للإلحاق فقط · **الرؤية بـRLS حقيقية لثمانية أدوار** (مدير نظام، تسويق، مبيعات، مشرف، موظفان، مُطالِع، موظف موقوف) · الاستلام والإرجاع والإسناد والإغلاق بحدود النطاق · التحكّم بالوكيل يصل مفتاح v5 · **المفتاح الفعلي و`ai_agents` لا يتعارضان بعد أي نداء** (60 حالة، ومنها الإيقاف بعد تشغيل مباشر) · لا كتابة مباشرة من المستخدمين · تدقيق المعرفة والإعدادات.

### فحص أن الاختبارات تكشف الأخطاء
سبع نسخ معطوبة عمداً من 237 — **كُشفت كلها**: حذف منح التنفيذ · تجاهل النطاق · التحكّم لا يصل v5 · تكرار الأحداث · السجلّ قابل للكتابة · محفّز غير آمن يُسقط كتابة v5 · مشرف يسند خارج فريقه.

### بقية الاختبارات
`npm run test:edge` 32/32 (سلوك v5 — لم يُلمس) · `npm test` 309/309 · `tsc --noEmit` بلا أخطاء.

## ١٠. حدود هذا الاختبار — ليس Staging

البيئة المعزولة **لا** تتضمّن: بقية جداول الإنتاج ومحفّزاتها (مثل محفّزات `crm_lead_intake` و`employees`)، PostgREST، خادم Realtime الفعلي، Vault، دالّة v5 تعمل فعلاً، حجم بيانات الإنتاج، ولا امتدادات Supabase. ما يغطّي ذلك: **Staging مستقل** (فرع Supabase أو مشروع منفصل) — يحتاج موافقتكم لأنه بكلفة ويتطلّب نقل المخطّط كاملاً، وتاريخ الهجرات على الإنتاج غير مكتمل في `schema_migrations` (طُبّق كثير منها من SQL Editor)، فلا يُعاد بناؤه تلقائياً من التاريخ.

## ١١. التراجع

`sql/237r_ai_foundation_rollback.sql` — معاملة واحدة، آمن التكرار، أُثبت في البيئة المعزولة أنه يعيد المخطّط حرفياً.
**يضيع به:** سجلّ النشاط، `ai_agents`، بيانات الإسناد والاستلام، صفوف الصلاحيات ai_*.
**لا يتغيّر به:** `social_agent_settings.enabled` (آخر قيمة)، حالة المحادثات `human/closed`، صفوف `audit_log`.

## ١٢. ما يلزم قبل التطبيق على الإنتاج (بموافقتكم المنفصلة)
1. مراجعتكم لهذا الملف ولـSQL.
2. (موصى) Staging مستقل.
3. التطبيق عبر `apply_migration` بمعاملة واحدة في وقت قليل الرسائل، ثم 235u (يُتوقّع DRIFT) وفحص جديد `237u` ببصمات ما بعد 237 يُكتب من نتيجة التطبيق.
4. مراقبة أول ساعة: `ai_activity_log` يمتلئ مع الرسائل، و`mkt_event_errors` بلا أخطاء جديدة، وv5 يردّ كالمعتاد.

# تدقيق معمارية تلال ERP — قبل بناء «مركز إدارة الذكاء الاصطناعي»

> كُتب في ٢٠٢٦-١٢-٠٦. المصادر: هذا المستودع (فرع `feat/lead-hub` عند `d6e3d3b`)، وقراءة **فقط** من القاعدة الحيّة `tilal-crm`
> (`edgblrqkushnznhmuxln`) عبر Supabase MCP، ومصدر دالّة الحافة المنشورة `social-agent` (v5).
> لم يُكتب شيء في الإنتاج. الأرقام الحيّة أدناه لحظة الكتابة.
>
> الوثائق المرافقة: `AI_ERP_DATABASE_MAPPING.md` · `AI_AGENT_INTEGRATION_PLAN.md` · `AI_MODULE_IMPLEMENTATION_PLAN.md`.

---

## ٠. الخلاصة في سطور

1. **الـAgent موجود ويعمل على الإنتاج ولا نسخة منه في git.** دالّة `social-agent` (v5) تردّ على ماسنجر وإنستغرام صفحة «تلال العقارية» بـ`claude-sonnet-5-5`،
   وجداولها الخمسة `social_agent_*` طُبّقت مباشرة في ٢٠٢٦-١٢-٠٣ (هجرتا `social_agent_core` و`social_agent_pages`) — ولا ملف لها في `sql/` ولا في `supabase/functions/`.
   هذا أول ما يُصلَح: لا يُبنى فوق كود لا يُرى في المستودع.
2. **المركز يُبنى فوق الـAgent القائم لا بجانبه.** الجداول `social_agent_threads/messages/pages/kb/settings` هي نواة المحادثات والقنوات والمعرفة؛ تُوسَّع ولا تُكرَّر.
3. **الـCRM جاهز للاستقبال:** الـAgent يكتب الليد في `crm_lead_intake` (provider `social_agent`) ثم `intake_lead()` — المطابقة بالهاتف والتوزيع والإشعار كلها موجودة. لا جدول ليدات جديد.
4. **مصدر الأسعار الحيّ ناقص:** من ٩ مشاريع نشطة، اثنان فقط لهما وحدات في `units` (لاماك: ١٣١ من ١٨٢ متاحة مسعّرة؛ الفرقان: ١ من ٣٩٠). السبعة الباقية لا مصدر لأسعارها إلا نصّ ثابت في `social_agent_kb`. هذا يصطدم مباشرة بشرط «لا أسعار من وثائق قديمة» — قرار مالك (D3).
5. **البنية تكفي بلا خدمات جديدة:** Postgres 17 + RLS + pg_cron + pg_net + Vault موجودة؛ `pgmq` (طوابير Supabase) و`vector` (pgvector 0.8.2) **متاحتان غير مثبّتتين** — تثبيتهما يحتاج موافقة.
6. **تعارض محتمل على ويبهوك Meta:** تطبيق Meta له رابط استدعاء واحد لكائن «Page»، وعندنا دالّتان تنتظران أحداث الصفحة (`meta-leads` للـleadgen و`social-agent` للرسائل). يجب التحقق من أيّهما مسجّل (التفصيل في §٧).

---

## ١. البنية التقنية

| الطبقة | الموجود | ملاحظات |
|---|---|---|
| الواجهة | Next.js **14.2.21** (App Router)، React 18، Tailwind 3، TypeScript 5 | ترقية Next 15/16 مركونة في `C:\dev\Tilal-Next15-Upgrade` — **لا تُخلط** بهذا العمل |
| الاستضافة | Vercel، منطقة `bom1`، `main` = الإنتاج | الفروع معاينات محميّة بـSSO |
| قاعدة البيانات | Supabase Postgres 17، `ap-south-1` | الإضافات المثبّتة: `pg_cron 1.6.4`، `pg_net 0.20.4`، `supabase_vault`، `pg_trgm`، `pgcrypto`، `pgtap`، `pg_stat_statements` |
| متاحة غير مثبّتة | `vector 0.8.2`، `pgmq 1.5.1` | تثبيتهما قرار مالك |
| دوالّ الحافة (Deno) | `marketing-sync` v7، `meta-leads` v5، `broker-accounts` v5، **`social-agent` v5** | الأولى ثلاث في المستودع؛ `social-agent` على الخادم فقط |
| الذكاء | `@anthropic-ai/sdk ^0.131` في Next (`/api/marketing/copilot`، Opus 5.5، أدوات قراءة فقط، سجلّ `mkt_ai_log`)؛ و`social-agent` ينادي `api.anthropic.com` بـ`fetch` خام | المفتاح `ANTHROPIC_API_KEY` في بيئة الخادم وأسرار Supabase — لا يصل المتصفح |
| الاختبارات | `vitest` (منطق TS صافٍ)، واختبارات SQL بنمط `do $$ … raise exception 'ROLLBACK_OK | …' $$` و`tests.run_*()` | لا اختبارات واجهة |
| الفحص | `next lint` (لا ملف ESLint مخصّص في الجذر)، `tsc` | |

## ٢. التوجيه والواجهة

- كل الشاشات تحت `/dashboard/*`؛ الغلاف في `src/app/dashboard/layout.tsx` + `app-shell.tsx`. القائمة الجانبية تُبنى في `layout.tsx` حسب الدور (`marketingNav`، عناصر CRM…).
- الوحدات الكبيرة لها شريط تبويب داخلي: التسويق `src/app/dashboard/marketing/mkt-nav.tsx` (٢٥ شاشة)، CRM `crm/crm-tabs.tsx`. **مركز الذكاء يتبع النمط نفسه**: عنصر واحد في القائمة + `ai-nav.tsx`.
- مكوّنات مشتركة: `src/components/dashboard/` (`page-header`, `data-table`, `filter-bar`, `states` للتحميل/الخطأ/الفراغ، `charts`, `view-tabs`, `command-palette`). الترجمة `src/lib/i18n` (عربي افتراضي + إنجليزي)، RTL.
- واجهات API في `src/app/api/*` (مثلاً `marketing/copilot`, `leads/import/preview`) تُنفَّذ بجلسة المستخدم (`@/lib/supabase/server`).

## ٣. المصادقة والأدوار والصلاحيات

- Supabase Auth واحد. `profiles(id, email, role, role_code)`؛ `employees.user_id` يربط الحساب بالموظف.
- **نموذج الصلاحيات القائم** (لا يُخترع غيره):
  - `roles` — ٢٢ دوراً (منها `general_manager`, `marketing_manager`, `marketing_employee`, `sales_manager`, `supervisor`, `followup_manager`, `crm_manager`, `viewer`…) كلٌّ بـ`base_role`.
  - `role_permissions(role_code, module, actions[], scope)` — ٣٨٠ صفاً، ٢٨ وحدة. الأفعال: `read, create, update, delete, approve, manage, export, view_*`. النطاق: `own / team / department / all`.
  - `has_permission(p_module, p_action)` + دوال متخصّصة (`can_manage_lead_intake`, `can_read_marketing`, `can_see_client`, `my_visible_client_ids()`…).
  - المناصب (`positions` + `employee_positions.grants_role_permissions`) تمنح صلاحيات دور المنصب — منها منصب **`MKT-AI` «أخصائي ذكاء اصطناعي»** القائم فعلاً.
  - في TS: `src/lib/auth.ts` (`getUserRole`, `isMarketingManager`, `canReadMarketing`…) مخزّنة بـ`cache()`.
- **قاعدة أداء ملزمة (236):** في سياسات RLS تُلفّ الدوال بـ`(select fn())`، ولا تُنادى دالّة صلاحية لكل صف في مسارات القراءة (درس 211 و199).

## ٤. الإشعارات والتدقيق والوقت الحقيقي

| الحاجة | الموجود |
|---|---|
| الإشعارات | جدول `notifications` (٢٢ ألف صف؛ `priority` حرجة/عالية/عادية/منخفضة، `category`, `entity_type/id`) — الـAgent يكتب فيه فعلاً `category='social_agent'` |
| التدقيق | `audit_log` (٤١ ألف صف) يكتبه المحفّز العام `audit_row()` (`trg_audit_<table>`) — يُركَّب على جداول الإعدادات الجديدة بلا كود إضافي |
| الوقت الحقيقي | منشور `supabase_realtime` يضمّ `notifications` و`messages` (الدردشة الداخلية) فقط. صندوق المحادثات يحتاج إضافة جداول المحادثات إليه (يحترم RLS) |
| المجدول | ٢٥ مهمة `pg_cron` (منها `lead-intake-scan` و`meta-leads-retry` كل ١٥ دقيقة، `mkt-sync-hourly`، `esc-tick`) تنادي دوال الحافة بـ`pg_net` وسرّ Vault (`mkt_cron_secret_ok`) |
| التصعيد | محرّك التصعيد 231 (`esc_*`، حالات، سلاسل، `esc_tick` كل ١٥ دقيقة) — يُعاد استعماله لـSLA ردّ الموظف |
| التخزين | حاويات خاصّة: `client-documents`, `marketing-assets`, `task-attachments`… — تُضاف `ai-knowledge` للوثائق |

⚠️ لا تُخلط `conversations` / `messages` / `conversation_members` (الدردشة **الداخلية** بين الموظفين) بمحادثات العملاء. الأسماء متشابهة والجداول مختلفة.

## ٥. الـCRM والمبيعات (ما يتصل به الـAgent)

السلسلة القائمة من الليد إلى العمولة:

```
crm_lead_intake ──intake_lead()──► clients ──► opportunities (الرحلة 201) ──► reservations ──► sale_commissions
   (السجلّ)        مطابقة هاتف/بريد،   (owner_id، project_id،   (stage، owner)      (opportunity_id،    (company_amount
                    توزيع، إشعار        campaign_id، qualified_at)                  unit_id، sale_price)   = إيراد تلال)
```

- `crm_lead_intake`: `unique(provider, external_id)`، حالات «جديد/بانتظار الجلب/خطأ/مُحوَّل/مرفوض»، إعادة محاولة تلقائية (`scan_lead_intake`). اليوم: ١٦٨٧ `legacy` + ٧٥٧ `card` — **صفر من `meta` وصفر من `social_agent`**.
- `clients` فيه حقول التأهيل جاهزة ولا يملؤها الـAgent: `budget_min/max`, `purchase_timeline`, `preferred_project_id`, `preferred_unit_type`, `preferred_area`, `urgency`, `lead_temperature`, `financing_required`, `is_decision_maker`. (`intake_lead` لا يكتبها اليوم.)
- المهام: `tasks` (V2) بـ`entity_type/entity_id`, `task_source`, `client_id`, `project_id` — يُنشأ منها عبر منطق المهام القائم (لا دالّة `create_task` عامة؛ يُحدَّد المسار في المرحلة 7).
- التوزيع: `auto_assign_client`, `crm_assignment_rules`، و`social_agent_pages.assign_to` يتجاوزها لصفحة بعينها (اليوم مضبوط على موظفة واحدة).

## ٦. الذكاء القائم

### أ) المساعد التسويقي — `src/app/api/marketing/copilot/route.ts`
Opus 5.5 بأدوات قراءة (`src/lib/marketing-ai-tools.ts`) بجلسة السائل، لا أداة كتابة، كل سؤال في `mkt_ai_log`. **نمط جيّد يُستعار**: الأرقام من الأدوات فقط، والصلاحية من جلسة المستخدم.

### ب) الـAgent الاجتماعي — دالّة `social-agent` v5 (على الخادم فقط)

| الجانب | الحاليّ |
|---|---|
| المسار | Meta ← توقيع HMAC ← `social_agent_threads` (upsert) ← `social_agent_messages` (`external_mid` فريد = منع التكرار) ← انتظار ٤ ث (تجميع رسائل متتالية) ← Claude ← إرسال Graph ← حفظ الردّ |
| النموذج | `claude-sonnet-5-5` من `social_agent_settings.model`، `max_tokens 800`، حتى ٤ جولات أدوات |
| المعرفة | **كل** `social_agent_kb` الفعّالة للصفحة تُحقن في التعليمات (٢١ مدخلاً اليوم، ٥ مشاريع، بينها مواضيع «الأسعار» نصّاً ثابتاً) |
| الأدوات | `save_lead` (→ `crm_lead_intake` + `intake_lead`)، `handoff_to_human` (→ `status='human'` + إشعار) |
| الاستلام البشري | ردّ موظف من صندوق الصفحة (echo بلا `app_id`) ⇒ `status='human'`؛ أو `social_agent_takeover()` |
| الحالة | صفحة واحدة مفعّلة (ماسنجر + إنستغرام)، محادثتان، ١٤ رسالة (٣–٦ ديسمبر)، صفر أخطاء مسجّلة، صفر ليدات |
| الصلاحية | كل الجداول تقرأ بـ`can_manage_lead_intake()` = مدير النظام أو مدير المتابعة أو مدير التسويق |

### ج) ثغرات الـAgent الحاليّ مقابل المواصفة

| # | الثغرة | الأثر |
|---|---|---|
| G1 | المصدر خارج git | لا مراجعة ولا تراجع؛ أي نشر من المستودع يحذف الـAgent |
| G2 | المعالجة داخل `EdgeRuntime.waitUntil` بلا طابور | إن ماتت الدالّة بعد حفظ الرسالة وقبل الردّ (مهلة، خطأ Claude، خطأ Graph) **لا إعادة محاولة** — الزبون بلا ردّ ولا أحد يعلم |
| G3 | لا حالة تسليم للرسائل الصادرة | فشل الإرسال يُسجَّل خطأً عاماً فقط؛ الردّ نفسه لا يُحفظ |
| G4 | الأسعار من نصّ ثابت | يخالف «لا أسعار قديمة»؛ لاماك لها أسعار حيّة في `units` لا يقرؤها الـAgent |
| G5 | لا إصدارات للتعليمات ولا للمعرفة | تعديل مدخل معرفة يصل للزبائن فوراً بلا مراجعة ولا اختبار ولا تراجع |
| G6 | لا سجلّ قرارات | لا يُعرف لماذا ردّ الـAgent بما ردّ (أي معرفة، أي أداة، أي إصدار) — فقط `tool_calls` خام |
| G7 | كشف «ردّ الموظف» بمطابقة نصّ الـecho | هشّ في إنستغرام؛ مطابقة جزئية قد تخطئ |
| G8 | ذاكرة مؤقتة لرمز الصفحة على مستوى الوحدة | تدوير الرمز لا يُرى حتى إعادة تشغيل باردة |
| G9 | حقول التأهيل لا تُكتب في `clients` | الملخص نصّ في `message` فقط؛ لا تقارير على الميزانية/النوع |
| G10 | الصلاحية ثلاثة أدوار فقط | مشرفو المبيعات وأخصائي الذكاء لا يرون المحادثات |
| G11 | `fetch` خام لـClaude | لا أنواع، لا إعادة محاولة 429/5xx، لا `fallbacks` عند الرفض |

## ٧. تكاملات Meta

| العنصر | الحاليّ |
|---|---|
| تطبيق Meta | سرّا `META_APP_SECRET` و`META_VERIFY_TOKEN` مشتركان بين `meta-leads` و`social-agent` |
| التكامل | `mkt_integrations` صفّ واحد `meta`، الصفحة `616439258208904`، الحالة «غير متصل»، الرمز في Vault (`mkt_integration_secret`، service_role فقط) |
| الحسابات | `social_agent_pages`: الصفحة + حساب إنستغرام `17841480524546290`، `integration_id` مربوط |
| الليدات (Lead Ads) | `meta-leads` (ويبهوك leadgen + كنس النماذج كل ساعة) — **صفر ليدات `meta` وصلت حتى الآن** |

**المخاطرة R-META-1:** حقلا `leadgen` و`messages` كلاهما على كائن **Page** في تطبيق Meta نفسه، وللكائن رابط استدعاء **واحد**. فإمّا أن أحداث الصفحة تذهب إلى `social-agent` (وهو يتجاهل leadgen — فلا يبقى لليدات النماذج إلا الكنس الساعيّ)، وإمّا إلى `meta-leads` (فلا تصل الرسائل). وصول ١٤ رسالة يرجّح الأول. **يُتحقَّق منه في لوحة Meta** قبل أي تغيير. الحل المقترح: دالّة استقبال واحدة توجّه كل حدث لمعالجه (`AI_AGENT_INTEGRATION_PLAN.md` §٣).

## ٨. المخاطر التقنية

| # | المخاطرة | الاحتمال/الأثر | المعالجة |
|---|---|---|---|
| R1 | المصدر خارج git (G1) | مؤكّد / عالٍ | المرحلة 0: سحب v5 والهجرتين إلى المستودع كما هي قبل أي تعديل |
| R2 | ضياع ردود بلا طابور (G2) | متوسط / عالٍ | طابور دائم (`pgmq`) + عامل منفصل + إعادة محاولة + رسائل ميتة |
| R3 | رابط استدعاء Meta الواحد (R-META-1) | مرجّح / عالٍ | تحقّق ثم موجّه واحد |
| R4 | أسعار سبعة مشاريع بلا مصدر حيّ | مؤكّد / عالٍ (سعر خاطئ لزبون) | قرار D3: إدخال الوحدات أو «بيان سعر معتمد» بتاريخ انتهاء |
| R5 | الضغط على PostgREST (حادثة 2026-10-14، خطة Micro) | متوسط | العامل يعمل بمفتاح الخدمة عبر RPC مجمّعة؛ صندوق المحادثات بـRealtime لا باستطلاع؛ تجميعات التحليلات بدوال SQL مُفهرسة |
| R6 | نافذة الـ٢٤ ساعة في Meta | مؤكّد | ردّ الموظف من ERP بعد ٢٤ ساعة يحتاج وسم `HUMAN_AGENT` (موافقة Meta، ٧ أيام) — يُعرض للموظف لا يُخفى |
| R7 | حقن تعليمات من رسائل الزبائن | متوسط | الحماية في البيانات لا في التعليمات: أدوات قراءة بأعمدة مسموحة فقط، لا أداة كتابة على الوحدات أو المال |
| R8 | تسرّب سرّي (عمولات، سعر الوسيط) | منخفض بعد التصميم | دوال الحقائق `security definer` تُرجع قائمة أعمدة بيضاء؛ اختبارات تقييم «سرّية» حرجة قبل كل نشر |
| R9 | الوثائق الممسوحة (OCR) وتضمين المتّجهات | — | Claude يقرأ PDF والصور مباشرة (لا خدمة OCR جديدة)؛ مزوّد التضمين قرار مالك (D2) |
| R10 | تعارض مع فرع ترقية Next | منخفض | العمل على فرع مستقل من `main`، بلا لمس `package.json` إلا للضرورة |

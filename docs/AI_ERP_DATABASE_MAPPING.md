# خريطة قاعدة البيانات — كيانات «مركز الذكاء» مقابل الموجود في تلال ERP

> ٢٠٢٦-١٢-٠٦، من القاعدة الحيّة (قراءة فقط). القاعدة: **لا جدول جديد لما له مقابل**. الأعمدة الجديدة إضافات `nullable` أو بقيم افتراضية؛ لا حذف ولا إعادة تسمية.
> التسمية: الجداول القائمة `social_agent_*` تبقى بأسمائها (نواة التشغيل)، والجداول الجديدة للحوكمة والتدريب بالبادئة `ai_*`.

---

## ١. الكيانات التجارية — إعادة استعمال كاملة (لا نسخ)

| ما تطلبه المواصفة | الجدول القائم | الأعداد الحيّة | ما يقرؤه الـAgent / يكتبه |
|---|---|---|---|
| المشاريع | `projects` (`name, governorate, area, status, description, supervisor_id`) | ٩ نشطة | قراءة: الاسم والموقع والحالة. **`description` فارغ** في ٧ من ٩ |
| الأبراج والطوابق | `project_nodes` (`kind ∈ {برج, طابق}`, `path`, `depth`) | ١٢٦ | قراءة |
| الوحدات والتوفّر | `units` (`status ∈ {متاحة, مباعة, موقوفة}`, `space_m2`, `rooms`, `unit_type`, `node_path`, `attrs{direction, layout, label}`) | ٧٠٦ (مشروعان فقط) | قراءة **المتاحة فقط**؛ لا كتابة أبداً |
| الأسعار | `units.price`, `units.price_per_m2` (يُحدَّث من Excel: `src/lib/unit-prices.ts`) | لاماك ١٣١/١٨٢ متاحة مسعّرة؛ الفرقان ١/٣٩٠ | قراءة سعر القائمة فقط |
| خطط الدفع | `payment_plans` (`status='معتمدة'`, `effective_from/until`, `is_default`) + `payment_plan_components` + `payment_plan_quote()` | خطة معتمدة واحدة (لاماك ٦ سنوات) | قراءة المعتمدة السارية + احتساب جدول لسعر وحدة |
| العملاء / الليدات | `clients` + `crm_lead_intake` (السجلّ) + `intake_lead()` | ٢٤٣٦ عميل؛ ٢٤٠٧ صف استقبال | كتابة **عبر البوّابة فقط** (`provider='social_agent'`) |
| حقول التأهيل | `clients.budget_min/max, purchase_timeline, preferred_project_id, preferred_unit_type, preferred_area, urgency, lead_temperature, financing_required` | — | تُملأ من التأهيل (المرحلة 7) عبر دالّة واحدة، لا تحديث حرّ |
| الفرص / الرحلة | `opportunities` + `opportunity_stage_history` (201) | ٢٤٤٨ | قراءة للتحليلات فقط |
| الحجوزات | `reservations` (`client_id`, `opportunity_id`, `unit_id`, `sale_price`, `down_payment_confirmed_at`) | ١٣ | قراءة للإسناد فقط |
| البيعات / الإيراد | `sale_commissions.company_amount` (= إيراد تلال، قاعدة 121) | ٥ | قراءة للتحليلات **لمن يملك `can_read_marketing_money`** فقط |
| الموظفون | `employees` + `employee_positions` + `positions` | ١٥ موظفاً | قراءة (الإسناد والإشعار) |
| المهام والمتابعة | `tasks` (V2: `entity_type/entity_id`, `task_source`, `client_id`) + `clients.follow_up_date` (قواعد 225) | ٧٧٧ | كتابة عبر منطق المهام القائم |
| الإشعارات | `notifications` | ٢٢ ألف | كتابة (قائم فعلاً) |
| التصعيد | `esc_*` (231) | — | ربط SLA ردّ الموظف بالمحرّك |
| التدقيق | `audit_log` + `audit_row()` | ٤١ ألف | محفّز على جداول الإعدادات الجديدة |
| الحملات والمصادر | `crm_campaigns`, `crm_sources` («سوشيل ميديا») | — | الإسناد |

## ٢. كيانات الـAgent — القائم يُوسَّع

| كيان المواصفة | القائم | القرار | الإضافات المقترحة |
|---|---|---|---|
| ai_agents | — (إعدادات عامة في `social_agent_settings`) | **جديد** `ai_agents` | `name, description, agent_type, status (running/paused/stopped), mode (autonomous/supervised/manual), auto_reply, test_mode, model, active_prompt_version_id, active_knowledge_release_id, state_changed_at/by` — صفّ أوّل يُنشأ من الإعدادات الحالية |
| ai_social_accounts | `social_agent_pages` + `mkt_integrations` (الرمز في Vault) | **توسيع** | `social_agent_pages.agent_id → ai_agents`. لا جدول حسابات جديد |
| ai_conversations | `social_agent_threads` | **توسيع** | `agent_id, assigned_employee_id, owner_kind (agent/human), owner_employee_id, taken_over_at/by, closed_at/by, unread_count, last_message_at, last_message_preview, lead_category (inquiry/qualified/opportunity), qualification jsonb, is_test` |
| ai_messages | `social_agent_messages` | **توسيع** | `status (received/draft/queued/sending/sent/delivered/read/failed/rejected), sender_kind (customer/agent/human/system), sender_employee_id, decision_id, prompt_version_id, knowledge_release_id, idempotency_key unique, attempts, error, sent_at, delivered_at, read_at, reply_to_id` — `body not null` يبقى |
| ai_settings | `social_agent_settings` | **يبقى** (مفاتيح عامة) | الإعدادات الخاصّة بالوكيل تنتقل إلى `ai_agents` |
| ai_knowledge_sources (نصّية) | `social_agent_kb` | **توسيع** | `status (draft/pending_review/approved/published/archived), category, language, effective_from/until, source_ref, version, approved_by/at, created_by` — المدخلات الـ٢١ الحالية تُعلَّم `published` (لا تغيير سلوك) |
| ai_webhook_events | — (`mkt_event_errors` للأخطاء فقط) | **جديد** | `id, provider, object, event_key unique, payload jsonb, signature_ok, received_at, processed_at, status, error` — الحدث الخام قبل أي معالجة |
| طابور المهام | — | **جديد** طابور `pgmq` باسم `ai_agent_jobs` (+ `ai_agent_jobs_dlq`) | يحتاج `create extension pgmq` — موافقة |
| ai_activity_logs + ai_decisions | `social_agent_messages.tool_calls` (خام) | **جديد** `ai_activity_log` (إلحاق فقط) | `id, agent_id, thread_id, message_id, event_type, actor_kind (agent/employee/system/customer), actor_id, status, duration_ms, metadata jsonb, error, at`. القرار = حدث بنوعه (`INTENT_CLASSIFIED`, `KNOWLEDGE_RETRIEVED`…) بشرح مختصر — **لا سلسلة تفكير** |
| ai_audit_logs | `audit_log` | **إعادة استعمال** | `trg_audit_*` على `ai_agents`, `ai_prompt_versions`, `ai_rules`, `social_agent_pages`, `social_agent_kb` |
| ai_handoff_requests | `handed_off_at` + إشعار | **حدث في السجلّ + حالة المحادثة** | لا جدول مستقل؛ SLA الردّ يمرّ بمحرّك التصعيد 231 |

## ٣. كيانات جديدة لا مقابل لها

| الجدول | الغرض | يشير إلى |
|---|---|---|
| `ai_prompt_versions` | تعليمات الوكيل بأقسام (هوية، نبرة، لهجة، طول، ترحيب، بيع، تأهيل، تصعيد، قيود، متابعة) + حالة + مقارنة + تراجع | `ai_agents` |
| `ai_knowledge_releases` | لقطة مجمّدة لمعرفة منشورة (قائمة معرّفات مدخلات + وثائق + إصداراتها) — ما يُنشر ويُتراجع عنه | `ai_agents` |
| `ai_knowledge_documents` | ملف مرفوع (PDF/DOCX/XLSX/CSV/TXT) في حاوية `ai-knowledge`: مشروع، فئة، إصدار، حالة، انتهاء، نصّ مستخرج | `projects` |
| `ai_knowledge_chunks` | مقاطع للبحث: `content`, `tsv tsvector` (+ `embedding vector(n)` لاحقاً، D2) | `ai_knowledge_documents` |
| `ai_training_examples` | رسالة زبون + ردّ مثالي + مشروع + نيّة + سيناريو + نبرة + لغة (عراقي/فصحى/إنجليزي) + حالة + `from_message_id` | `projects`, `social_agent_messages` |
| `ai_sales_objections` | اعتراض + ردّ معتمد + هدف بيعي + سؤال تالٍ + ادّعاءات محظورة + قاعدة تصعيد | `projects` |
| `ai_eval_cases` | حالة اختبار قابلة لإعادة التشغيل: فئة، رسائل، توقّعات (يجب/يُمنع/أداة متوقّعة)، حرجة؟ | `projects` |
| `ai_eval_runs` / `ai_eval_results` | تشغيل على (نموذج، إصدار تعليمات، إصدار معرفة) + نتيجة كل حالة + درجة | `ai_prompt_versions`, `ai_knowledge_releases` |
| `ai_training_feedback` | تقييم موظف لردّ حقيقي (صحيح/خطأ + التصحيح المقترح) — **لا يُنشر تلقائياً** | `social_agent_messages` |
| `ai_rules` (+ إصدارات) | قواعد أتمتة: شرط (نيّة/كلمة/حالة) ← فعل (تأهيل/مهمة/زيارة/تصعيد/تحويل) | `ai_agents` |
| `ai_playground_sessions` | محادثات المحاكاة — `is_test` دائماً، لا إرسال ولا CRM | `ai_agents` |

## ٤. الأعمدة السرّية — لا تصل الـAgent أبداً

القائمة البيضاء في دوال الحقائق هي الحماية، لا التعليمات. **مستبعَد**:
`sale_commissions.*`, `project_commissions.*`, `broker_deal_price()` وكل `broker_*`, `reservations.*` (عدا التجميع التحليلي), `units.blocked_reason`, `units.notes`, `units.created_by`,
`clients.*` لغير الزبون نفسه, `employees.base_salary/bank_*/national_id_no`, `crm_campaigns.budget/spent`, أي `*_cost`.
المسموح من `units`: `unit_code, unit_type, space_m2, rooms, bathrooms, node_path (برج/طابق), attrs.direction, attrs.layout, price, price_per_m2` — وللمتاحة فقط.

## ٥. تغطية بيانات الأسعار الحيّة (سبب القرار D3)

| المشروع | وحدات في ERP | متاحة | مسعّرة من المتاحة | خطة دفع معتمدة | مدخلات معرفة |
|---|---|---|---|---|---|
| لاماك | ٣٠٦ | ١٨٢ | ١٣١ | نعم (٦ سنوات) | ٧ (منها «الأسعار») |
| مجمع الفرقان | ٤٠٠ | ٣٩٠ | ١ | لا | ٠ |
| أبراج الحياة | ٠ | — | — | لا | ٥ (منها «الأسعار») |
| OCR | ٠ | — | — | لا | ٥ (منها «الأسعار») |
| البدور | ٠ | — | — | لا | ٣ |
| داماك | ٠ | — | — | لا | ١ |
| Waterfront، برج الزوراء، مدينة المستقبل | ٠ | — | — | لا | ٠ |

## ٦. الإسناد التجاري (تحليلات المرحلة 9)

```
social_agent_threads.lead_intake_id ─► crm_lead_intake.client_id ─► clients
     └─ client_id (مباشر)                                         │
                                                                   ├─► opportunities (client_id) ─► reservations (opportunity_id | client_id)
                                                                   │                                    └─► sale_commissions (reservation_id).company_amount
                                                                   └─ original_source_id / campaign_id (أول لمسة)
```
- «ليد من الـAgent» = صفّ `crm_lead_intake` بـ`provider='social_agent'`. إن كان الزبون موجوداً سلفاً (مطابقة هاتف) يُحسب «زبون عائد عبر الـAgent» لا ليداً جديداً — فئتان منفصلتان في التقارير.
- لا عمود إسناد جديد على `reservations`؛ الإسناد استعلام فوق الروابط القائمة.

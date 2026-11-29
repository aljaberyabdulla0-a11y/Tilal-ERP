-- ════════════════════════════════════════════════════════════════════════
-- 231_escalation_engine — محرّك التصعيد المركزي وفق التسلسل الإداري
-- يُطبَّق عبر apply_migration. المرجع: docs/ESCALATION_ENGINE_ARCHITECTURE.md
--
-- المشكلة (أرقام الإنتاج، آخر 30 يوماً قبل 2026-11-29):
--   • المدير العام تلقّى 329 تصعيداً مباشراً من escalate_breach (075) — المستوى ٣ يقفز
--     من المشرف إلى «كل admin» بالزمن وحده، ولا يمرّ بمدير القسم.
--   • crm_followup_scan (027) يرسل للمدير العام كل يوم ملخّص كل المتابعات المتأخرة.
--   • «المعالجة» لا تُسجَّل إلا تواصلاً مع العميل؛ المشرف لا يملك إجراءً يوقف التصعيد.
--
-- المبدأ:
--   الحالة (esc_cases) واقعة لها مسار: صاحبها ← المستوى ١ ← ٢ ← ٣ ...
--   كل مستوى لا يُشعَر إلا حين يُصعَّد إليه، ولا يُصعَّد إليه إلا بعد أن تنقضي
--   مهلة المستوى الذي تحته بلا «إجراء موثّق». المشاهدة ليست إجراءً.
--
-- ما يضيفه (خامل — لا cron ولا إرسال حتى 231c):
--   1) الإعدادات: esc_settings · company_holidays · esc_statuses · esc_case_types
--      esc_chain_levels (التسلسل لكل قسم) · esc_sla_rules (المهل لكل مرحلة)
--      esc_action_types · esc_delay_reasons
--   2) السجلّات: esc_cases · esc_escalations · esc_actions (لا تُعدَّل) ·
--      esc_events (لا تُعدَّل) · esc_notices (دفتر الإشعارات ومنع التكرار)
--   3) المحرّك: esc_add_hours (ساعات العمل، Asia/Baghdad) · esc_chain · esc_escalate ·
--      esc_advance · esc_flush (ملخّص عند الكثرة) · esc_tick
--   4) المحوّلات: esc_sync_tasks (كل أقسام وحدة المهام) · esc_sync_crm (خروق 075)
--      وواجهة عامة esc_upsert_case / esc_close_case لأي وحدة لاحقة
--   5) الواجهة: esc_board · esc_case_detail · esc_record_action · esc_mark_opened ·
--      esc_chain_preview · esc_admin_save · esc_admin_remove
--
-- لا يمسّ هذا الملف أي دالة قائمة. التحويل (إيقاف escalate_breach وملخّص 027 وجدولة
-- esc-tick) في 231c بعد نجاح 231b.
-- ════════════════════════════════════════════════════════════════════════

-- ------------------------------------------------------------------------
-- 1) الإعدادات العامة
-- ------------------------------------------------------------------------
create table if not exists public.esc_settings (
  id                          smallint primary key default 1 check (id = 1),
  enabled                     boolean not null default false,
  timezone                    text not null default 'Asia/Baghdad',
  general_manager_employee_id uuid references public.employees(id) on delete set null,
  gm_department_code          text not null default 'EXEC',
  fallback_employee_id        uuid references public.employees(id) on delete set null,
  open_horizon_hours          numeric not null default 72 check (open_horizon_hours between 1 and 2160),
  digest_threshold            int not null default 5 check (digest_threshold between 2 and 1000),
  min_note_chars              int not null default 10 check (min_note_chars between 0 and 500),
  max_cycles_before_bump      int not null default 3 check (max_cycles_before_bump between 1 and 50),
  near_escalation_hours       numeric not null default 4 check (near_escalation_hours between 0 and 720),
  legacy_cutoff_at            timestamptz,
  go_live_at                  timestamptz,
  updated_at                  timestamptz not null default now(),
  updated_by                  uuid default auth.uid()
);
insert into public.esc_settings (id) values (1) on conflict (id) do nothing;

comment on table public.esc_settings is
  'إعدادات محرّك التصعيد (231). general_manager_employee_id فارغ ⇒ مدير قسم gm_department_code. '
  'fallback_employee_id: من تذهب إليه حالة لا أحد فوق صاحبها. legacy_cutoff_at: خروق CRM المرصودة قبله تُستورد إرثاً بلا تصعيد. '
  'max_cycles_before_bump: بعد هذا العدد من إعادة الجدولة يبدأ التصعيد من المستوى الذي تصرّف آخر مرة لا من المشرف.';

create table if not exists public.company_holidays (
  holiday_date date primary key,
  name_ar      text not null check (btrim(name_ar) <> ''),
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now()
);
comment on table public.company_holidays is 'العطل الرسمية للشركة — تُستثنى من حساب مهل التصعيد بساعات العمل (231).';

create table if not exists public.esc_statuses (
  code        text primary key check (code ~ '^[a-z][a-z0-9_]*$'),
  label_ar    text not null,
  label_en    text not null,
  is_terminal boolean not null default false,
  is_system   boolean not null default false,
  color       text,
  sort_order  int not null default 0
);
insert into public.esc_statuses (code, label_ar, label_en, is_terminal, is_system, color, sort_order) values
  ('pending',     'لم يحن موعدها',  'Pending',     false, true, 'gray',   10),
  ('due_soon',    'اقترب موعدها',   'Due Soon',    false, true, 'amber',  20),
  ('overdue',     'متأخرة',         'Overdue',     false, true, 'orange', 30),
  ('escalated',   'مُصعَّدة',        'Escalated',   false, true, 'red',    40),
  ('in_progress', 'قيد المعالجة',   'In Progress', false, true, 'blue',   50),
  ('rescheduled', 'أُعيدت جدولتها', 'Rescheduled', false, true, 'indigo', 60),
  ('blocked',     'متوقفة بعائق',   'Blocked',     false, true, 'purple', 70),
  ('completed',   'مكتملة',         'Completed',   true,  true, 'green',  80),
  ('cancelled',   'ملغاة',          'Cancelled',   true,  true, 'gray',   90)
on conflict (code) do nothing;
comment on table public.esc_statuses is
  '«مُصعَّدة إلى المشرف/مدير القسم/المدير العام» = escalated + current_level_label من التسلسل. '
  'الحالات غير النظامية (is_system=false) تُضاف من الإعدادات لمحوّلات لاحقة.';

create table if not exists public.esc_case_types (
  code            text primary key check (code ~ '^[a-z][a-z0-9_.]*$'),
  label_ar        text not null,
  module          text not null,
  max_level       int not null default 3 check (max_level between 0 and 9),
  notify_due_soon boolean not null default true,
  is_active       boolean not null default true,
  description     text,
  sort_order      int not null default 0,
  updated_at      timestamptz not null default now()
);
insert into public.esc_case_types (code, label_ar, module, max_level, notify_due_soon, description, sort_order) values
  ('task.general', 'مهمة', 'tasks', 3, true,
   'كل مهام وحدة المهام في كل الأقسام. القسم من tasks.department_id وإلا قسم المسؤول؛ النوع الفرعي tasks.task_type.', 10),
  ('crm.followup_overdue', 'متابعة عميل فات موعدها', 'crm', 3, false,
   'من خروق 075: موعد المتابعة مضى بلا تواصل. التذكير قبل الموعد يرسله crm_followup_scan صباح كل يوم.', 20),
  ('crm.first_contact', 'أول تواصل مع ليد جديد', 'crm', 3, false,
   'من خروق 075: ليد أُسند ولم يُسجَّل عليه تواصل خلال المهلة.', 30),
  ('crm.no_next_action', 'فرصة مفتوحة بلا خطوة قادمة', 'crm', 2, false,
   'من خروق 075. سقفها مدير القسم.', 40),
  ('crm.stage_stalled', 'فرصة عالقة في مرحلتها', 'crm', 1, false,
   'من خروق 075. سقفها المشرف المباشر.', 50)
on conflict (code) do nothing;

-- التسلسل الإداري: department_id فارغ = الافتراضي لكل الأقسام. القسم يرث أقرب سلف له تسلسل خاص.
create table if not exists public.esc_chain_levels (
  id                uuid primary key default gen_random_uuid(),
  department_id     uuid references public.departments(id) on delete cascade,
  level             int not null check (level between 1 and 9),
  label_ar          text not null check (btrim(label_ar) <> ''),
  resolver          text not null check (resolver in ('line_manager','manager_of_previous','project_supervisor',
                                                      'department_head','parent_department_head','general_manager','role','employee')),
  resolver_arg      text,
  fallback_resolver text check (fallback_resolver is null or fallback_resolver in ('line_manager','manager_of_previous',
                                 'project_supervisor','department_head','parent_department_head','general_manager','role','employee')),
  fallback_arg      text,
  is_active         boolean not null default true,
  updated_at        timestamptz not null default now(),
  updated_by        uuid default auth.uid(),
  constraint esc_chain_levels_uq unique nulls not distinct (department_id, level),
  constraint esc_chain_levels_arg_chk check (resolver not in ('role','employee') or resolver_arg is not null),
  constraint esc_chain_levels_fb_arg_chk check (coalesce(fallback_resolver, '') not in ('role','employee') or fallback_arg is not null)
);
insert into public.esc_chain_levels (department_id, level, label_ar, resolver, fallback_resolver) values
  (null, 1, 'المشرف المباشر', 'line_manager',    'project_supervisor'),
  (null, 2, 'مدير القسم',     'department_head', 'manager_of_previous'),
  (null, 3, 'المدير العام',   'general_manager', null)
on conflict on constraint esc_chain_levels_uq do nothing;
comment on table public.esc_chain_levels is
  'line_manager = employees.manager_id لصاحب الحالة · manager_of_previous = مدير من صُعِّد إليه في المستوى السابق · '
  'project_supervisor = مشرف مشروعه الأساسي · department_head = أقرب manager_id في شجرة قسم الحالة (غير صاحبها) · '
  'parent_department_head = مثله بدءاً من القسم الأب · general_manager = esc_settings · role = كل من دوره resolver_arg · '
  'employee = الموظف resolver_arg. المستوى الذي لا يُحَلّ إلى أحد (أو إلى شخص سبق في مستوى أدنى أو إلى صاحب الحالة) يُتخطّى ويُسجَّل.';

-- المهل: stage = -1 «قبل الاستحقاق» (تذكير) · 0 مهلة الموظف بعد الموعد · k مهلة المستوى k.
-- الأدقّ يغلب: النوع ثم النوع الفرعي ثم القسم (الأقرب) ثم الأولوية ثم الخطورة.
create table if not exists public.esc_sla_rules (
  id             uuid primary key default gen_random_uuid(),
  case_type      text references public.esc_case_types(code) on delete cascade,
  subtype        text,
  department_id  uuid references public.departments(id) on delete cascade,
  priority       text,
  severity       text,
  stage          int not null check (stage between -1 and 9),
  hours          numeric not null check (hours >= 0 and hours <= 8760),
  business_hours boolean not null default true,
  reminder_hours numeric check (reminder_hours is null or reminder_hours > 0),
  is_active      boolean not null default true,
  note           text,
  updated_at     timestamptz not null default now(),
  updated_by     uuid default auth.uid(),
  constraint esc_sla_rules_uq unique nulls not distinct (case_type, subtype, department_id, priority, severity, stage)
);
insert into public.esc_sla_rules (case_type, priority, stage, hours, business_hours, reminder_hours, note) values
  (null, null, -1,  4, false, null, 'تذكير الموظف قبل الموعد (ساعات ساعة الحائط)'),
  (null, null,  0,  4, true,  null, 'مهلة الموظف بعد الموعد قبل إبلاغ مشرفه'),
  (null, null,  1,  8, true,  4,    'مهلة المشرف المباشر'),
  (null, null,  2,  8, true,  4,    'مهلة مدير القسم'),
  (null, null,  3, 16, true,  8,    'مهلة المدير العام (للتذكير والقياس)'),
  ('task.general', 'عاجلة', -1, 2, false, null, 'مهمة عاجلة'),
  ('task.general', 'عاجلة',  0, 2, true,  null, 'مهمة عاجلة'),
  ('task.general', 'عاجلة',  1, 4, true,  2,    'مهمة عاجلة'),
  ('task.general', 'عاجلة',  2, 4, true,  2,    'مهمة عاجلة'),
  ('crm.followup_overdue', null, 0, 2, true, null, 'الخرق يُفتح بعد يوم الموعد كاملاً'),
  ('crm.first_contact',    null, 0, 2, true, null, 'الخرق يُفتح بعد مهلة أول تواصل'),
  ('crm.no_next_action',   null, 0, 4, true, null, null),
  ('crm.stage_stalled',    null, 0, 8, true, null, null),
  ('crm.stage_stalled',    null, 1, 16, true, 8,   null)
on conflict on constraint esc_sla_rules_uq do nothing;

create table if not exists public.esc_action_types (
  code              text primary key check (code ~ '^[a-z][a-z0-9_]*$'),
  label_ar          text not null,
  description       text,
  for_owner         boolean not null default false,
  for_managers      boolean not null default true,
  min_level         int not null default 1 check (min_level between 0 and 9),
  stops_escalation  boolean not null default true,
  requires_new_due  boolean not null default false,
  requires_target   boolean not null default false,
  requires_reason   boolean not null default false,
  effect            text not null default 'none'
                    check (effect in ('none','notify_owner','notify_lower','reassign','progress','block','close')),
  modules           text[],
  is_active         boolean not null default true,
  sort_order        int not null default 0
);
insert into public.esc_action_types
  (code, label_ar, description, for_owner, for_managers, min_level, stops_escalation, requires_new_due, requires_target, requires_reason, effect, modules, sort_order) values
  ('remind_employee',     'تنبيه الموظف',                          'يصل الموظف إشعار بالتنبيه وملاحظتك', false, true, 1, true,  false, false, false, 'notify_owner', null, 10),
  ('contact_logged',      'تسجيل اتصال أو متابعة مع الموظف',       null, false, true, 1, true,  false, false, false, 'none',         null, 20),
  ('follow_cause',        'متابعة سبب التأخير وتسجيله',            null, false, true, 1, true,  false, false, true,  'none',         null, 30),
  ('reschedule',          'تحديد موعد جديد للتنفيذ',               'تبدأ دورة جديدة بالموعد الجديد', false, true, 1, true, true, false, false, 'notify_owner', null, 40),
  ('reassign',            'إعادة توزيع المهمة على موظف آخر',       'يغيّر المسند إليه في وحدة المهام', false, true, 1, true, false, true, false, 'reassign', array['tasks'], 50),
  ('decision',            'قرار إداري',                            null, false, true, 1, true,  false, false, false, 'notify_owner', null, 60),
  ('instruct_lower',      'توجيه المستوى الأدنى لاتخاذ الإجراء',   'يصل من صُعِّدت إليهم الحالة قبلك', false, true, 2, true, false, false, false, 'notify_lower', null, 70),
  ('direct_intervention', 'تدخّل مباشر في المشكلة',                null, false, true, 2, true,  false, false, false, 'none',         null, 80),
  ('close_case',          'إغلاق الحالة — لم تعد مطلوبة',          'يغلق التصعيد لا المهمة المصدر', false, true, 1, true, false, false, true, 'close', null, 90),
  ('progress_update',     'تحديث التقدّم (قيد المعالجة)',          'لا يوقف التصعيد', true, false, 0, false, false, false, false, 'progress', null, 100),
  ('report_blocker',      'الإبلاغ عن عائق',                       'يُصعَّد فوراً إلى المستوى التالي', true, false, 0, false, false, false, true, 'block', null, 110),
  ('owner_delay_reason',  'تسجيل سبب التأخير',                     'لا يوقف التصعيد', true, false, 0, false, false, false, true, 'none', null, 120)
on conflict (code) do nothing;
comment on table public.esc_action_types is
  'إجراء يوقف التصعيد = stops_escalation ومن صاحب المستوى الحالي أو أعلى. إجراء الموظف صاحب الحالة لا يوقف التصعيد أبداً — '
  'الذي يوقفه إنجاز المهمة في وحدتها.';

create table if not exists public.esc_delay_reasons (
  code       text primary key check (code ~ '^[a-z][a-z0-9_]*$'),
  label_ar   text not null,
  is_active  boolean not null default true,
  sort_order int not null default 0
);
insert into public.esc_delay_reasons (code, label_ar, sort_order) values
  ('client_unreachable', 'العميل لا يردّ',          10),
  ('workload',           'ضغط عمل',                20),
  ('waiting_other',      'بانتظار طرف آخر',        30),
  ('missing_info',       'نقص معلومات أو صلاحية',  40),
  ('employee_absent',    'غياب الموظف أو إجازته',  50),
  ('system_issue',       'مشكلة تقنية',            60),
  ('negligence',         'إهمال أو تقصير',         70),
  ('other',              'أخرى',                   99)
on conflict (code) do nothing;

-- ------------------------------------------------------------------------
-- 2) السجلّات
-- ------------------------------------------------------------------------
create table if not exists public.esc_cases (
  id                   uuid primary key default gen_random_uuid(),
  case_type            text not null references public.esc_case_types(code),
  subtype              text,
  source_table         text not null,
  source_id            uuid not null,
  title                text not null,
  link                 text,
  department_id        uuid references public.departments(id) on delete set null,
  department_name      text,
  owner_employee_id    uuid references public.employees(id) on delete set null,
  owner_name           text,
  created_by_user      uuid,
  created_by_name      text,
  priority             text,
  severity             text,
  source_created_at    timestamptz,
  source_due_at        timestamptz not null,
  due_at               timestamptz not null,
  status               text not null default 'pending' references public.esc_statuses(code),
  current_level        int not null default 0 check (current_level between 0 and 9),
  current_level_label  text,
  cycle                int not null default 1 check (cycle >= 1),
  cycle_started_at     timestamptz not null default now(),
  stage_started_at     timestamptz,
  stage_deadline_at    timestamptz,
  hold_until           timestamptz,
  acted_level          int,
  exhausted            boolean not null default false,
  is_legacy            boolean not null default false,
  delay_reason         text references public.esc_delay_reasons(code),
  last_reminder_at     timestamptz,
  last_action_at       timestamptz,
  opened_at            timestamptz not null default now(),
  resolved_at          timestamptz,
  resolution           text,
  updated_at           timestamptz not null default now()
);
create unique index if not exists esc_cases_one_open_uq on public.esc_cases (case_type, source_id) where resolved_at is null;
create index if not exists esc_cases_open_idx  on public.esc_cases (opened_at) where resolved_at is null;
create index if not exists esc_cases_owner_idx on public.esc_cases (owner_employee_id, resolved_at);
create index if not exists esc_cases_dept_idx  on public.esc_cases (department_id, opened_at desc);
create index if not exists esc_cases_src_idx   on public.esc_cases (source_table, source_id);
comment on table public.esc_cases is
  'حالة متابعة/تصعيد واحدة لكل مصدر مفتوح. owner_name/department_name لقطات: نقل الموظف لا يغيّر التاريخ. '
  'current_level 0 = عند صاحبها. hold_until = مهلة منحها مسؤول بإجرائه (بلا موعد صريح). is_legacy = مستوردة بلا تصعيد.';

create table if not exists public.esc_escalations (
  id             uuid primary key default gen_random_uuid(),
  case_id        uuid not null references public.esc_cases(id) on delete restrict,
  cycle          int not null,
  level          int not null check (level between 1 and 9),
  level_label    text not null,
  via            text not null,
  to_employee_id uuid not null references public.employees(id) on delete restrict,
  to_user_id     uuid,
  to_name        text not null,
  to_title       text,
  reason         text not null,
  escalated_at   timestamptz not null,
  deadline_at    timestamptz,
  acted_at       timestamptz,
  action_id      uuid,
  outcome        text not null default 'open'
                 check (outcome in ('open','acted','no_action','superseded','resolved')),
  closed_at      timestamptz,
  constraint esc_escalations_once unique (case_id, cycle, level, to_employee_id)
);
create index if not exists esc_escalations_case_idx on public.esc_escalations (case_id, cycle, level);
create index if not exists esc_escalations_to_idx   on public.esc_escalations (to_user_id, outcome);
create index if not exists esc_escalations_emp_idx  on public.esc_escalations (to_employee_id, outcome, closed_at desc);
comment on table public.esc_escalations is
  'من صُعِّدت إليه الحالة ومتى ومهلته ونتيجته: acted (تصرّف) · no_action (انقضت مهلته فصعدت) · superseded (تصرّف غيره) · resolved (أُغلق المصدر). '
  'الاسم والمسمّى لقطة وقت التصعيد.';

create table if not exists public.esc_actions (
  id                 uuid primary key default gen_random_uuid(),
  case_id            uuid not null references public.esc_cases(id) on delete restrict,
  cycle              int not null,
  level              int not null,
  actor_role         text not null check (actor_role in ('owner','holder','chain','admin')),
  action_type        text not null references public.esc_action_types(code),
  actor_user_id      uuid not null,
  actor_employee_id  uuid references public.employees(id) on delete set null,
  actor_name         text not null,
  note               text not null,
  delay_reason       text references public.esc_delay_reasons(code),
  new_due_at         timestamptz,
  target_employee_id uuid references public.employees(id) on delete set null,
  target_name        text,
  stopped_escalation boolean not null default false,
  created_at         timestamptz not null default now()
);
create index if not exists esc_actions_case_idx on public.esc_actions (case_id, created_at);

create table if not exists public.esc_events (
  id            bigserial primary key,
  case_id       uuid not null references public.esc_cases(id) on delete restrict,
  cycle         int,
  level         int,
  event         text not null,
  from_status   text,
  to_status     text,
  actor_user_id uuid,
  actor_name    text,
  detail        jsonb not null default '{}'::jsonb,
  at            timestamptz not null default now()
);
create index if not exists esc_events_case_idx on public.esc_events (case_id, at);

create table if not exists public.esc_notices (
  id              uuid primary key default gen_random_uuid(),
  case_id         uuid not null references public.esc_cases(id) on delete restrict,
  cycle           int,
  level           int,
  user_id         uuid not null,
  employee_id     uuid,
  notice_key      text not null,
  kind            text not null,
  title           text not null,
  body            text,
  priority        text not null default 'عادية',
  notification_id uuid,
  digest          boolean not null default false,
  sent_at         timestamptz not null,
  read_at         timestamptz,
  constraint esc_notices_once unique (user_id, notice_key)
);
create index if not exists esc_notices_pending_idx on public.esc_notices (user_id) where notification_id is null;
create index if not exists esc_notices_notif_idx   on public.esc_notices (notification_id);
create index if not exists esc_notices_case_idx    on public.esc_notices (case_id);
comment on table public.esc_notices is
  'دفتر إشعارات المحرّك: مفتاح فريد لكل (مستخدم، حدث) ⇒ لا إشعار مكرّر حتى لو حذف المستخدم إشعاره. '
  'notification_id فارغ = بانتظار الإرسال (esc_flush). read_at من قراءة الإشعار — مشاهدة لا إجراء.';

-- السجلّ غير قابل للتعديل ولا الحذف — لأحد.
create or replace function public.esc_block_mutation()
returns trigger language plpgsql as $$
begin
  raise exception 'سجلّ التصعيد غير قابل للتعديل أو الحذف (%)', tg_table_name using errcode = '42501';
end $$;
create or replace trigger esc_events_immutable  before update or delete on public.esc_events  for each row execute function public.esc_block_mutation();
create or replace trigger esc_actions_immutable before update or delete on public.esc_actions for each row execute function public.esc_block_mutation();

-- تدقيق تغييرات الإعدادات في audit_log (227)
create or replace trigger trg_audit_esc_settings     after insert or update or delete on public.esc_settings     for each row execute function public.audit_row();
create or replace trigger trg_audit_esc_chain_levels after insert or update or delete on public.esc_chain_levels for each row execute function public.audit_row();
create or replace trigger trg_audit_esc_sla_rules    after insert or update or delete on public.esc_sla_rules    for each row execute function public.audit_row();
create or replace trigger trg_audit_esc_case_types   after insert or update or delete on public.esc_case_types   for each row execute function public.audit_row();
create or replace trigger trg_audit_esc_action_types after insert or update or delete on public.esc_action_types for each row execute function public.audit_row();
create or replace trigger trg_audit_company_holidays after insert or update or delete on public.company_holidays for each row execute function public.audit_row();

-- ------------------------------------------------------------------------
-- 3) أدوات أساسية
-- ------------------------------------------------------------------------

-- الزمن: tilal.esc_now للاختبار فقط — لا يُقرأ من جلسات PostgREST.
create or replace function public.esc_now()
returns timestamptz language sql stable set search_path = public as $$
  select case when session_user <> 'authenticator' and coalesce(current_setting('tilal.esc_now', true), '') <> ''
              then current_setting('tilal.esc_now', true)::timestamptz
              else now() end;
$$;

create or replace function public.esc_tz()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select timezone from public.esc_settings where id = 1), 'Asia/Baghdad');
$$;

create or replace function public.esc_fmt(p_at timestamptz)
returns text language sql stable security definer set search_path = public as $$
  select to_char(p_at at time zone public.esc_tz(), 'YYYY-MM-DD HH24:MI');
$$;

-- يضيف ساعات إلى لحظة: بساعات وأيام العمل (company_settings) مستثنياً company_holidays، أو بساعة الحائط.
create or replace function public.esc_add_hours(p_from timestamptz, p_hours numeric, p_business boolean)
returns timestamptz language plpgsql stable security definer set search_path = public as $$
declare
  v_tz    text := public.esc_tz();
  cs      record;
  v_local timestamp;
  v_day   date;
  v_start timestamp;
  v_end   timestamp;
  v_left  interval;
  v_guard int := 0;
begin
  if p_from is null then return null; end if;
  if coalesce(p_hours, 0) <= 0 then return p_from; end if;
  v_left := make_interval(secs => (p_hours * 3600)::double precision);
  if not coalesce(p_business, false) then return p_from + v_left; end if;

  select work_start_time, work_end_time, work_days into cs from public.company_settings where id = 1;
  if cs.work_start_time is null or cs.work_end_time is null or cs.work_end_time <= cs.work_start_time
     or coalesce(array_length(cs.work_days, 1), 0) = 0 then
    return p_from + v_left;
  end if;

  v_local := p_from at time zone v_tz;
  loop
    v_guard := v_guard + 1;
    if v_guard > 800 then
      return p_from + v_left;  -- حارس: تقويم بلا أيام عمل تقريباً
    end if;
    v_day := v_local::date;
    if extract(dow from v_day)::int = any (cs.work_days)
       and not exists (select 1 from public.company_holidays h where h.holiday_date = v_day) then
      v_start := v_day + cs.work_start_time;
      v_end   := v_day + cs.work_end_time;
      if v_local < v_start then v_local := v_start; end if;
      if v_local < v_end then
        if v_local + v_left <= v_end then
          return (v_local + v_left) at time zone v_tz;
        end if;
        v_left := v_left - (v_end - v_local);
      end if;
    end if;
    v_local := (v_day + 1)::timestamp;
  end loop;
end $$;

create or replace function public.esc_dept_ancestors(p_dept uuid)
returns table (id uuid, depth int) language sql stable security definer set search_path = public as $$
  with recursive up as (
    select d.id, d.parent_id, 0 as depth from public.departments d where d.id = p_dept
    union all
    select p.id, p.parent_id, up.depth + 1 from public.departments p join up on p.id = up.parent_id where up.depth < 20
  )
  select up.id, up.depth from up;
$$;

create or replace function public.esc_emp_ok(p_emp uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.employees e
                  where e.id = p_emp and e.user_id is not null and e.status = 'active'
                    and (e.end_date is null or e.end_date >= public.baghdad_today()));
$$;

create or replace function public.esc_general_manager()
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(s.general_manager_employee_id,
                  (select d.manager_id from public.departments d where d.code = s.gm_department_code and d.status = 'نشط'))
    from public.esc_settings s where s.id = 1;
$$;

-- قاعدة المهلة لمرحلة من حالة: الأدقّ يغلب. المستوى k بلا قاعدة يأخذ قاعدة أعلى مستوى أدنى منه.
create or replace function public.esc_rule_for(p_case uuid, p_stage int)
returns table (hours numeric, business boolean, reminder numeric)
language sql stable security definer set search_path = public as $$
  select r.hours, r.business_hours, r.reminder_hours
    from public.esc_cases c
    join public.esc_sla_rules r
      on r.is_active
     and (r.case_type is null or r.case_type = c.case_type)
     and (r.subtype   is null or r.subtype   = c.subtype)
     and (r.priority  is null or r.priority  = c.priority)
     and (r.severity  is null or r.severity  = c.severity)
     and (r.stage = p_stage or (p_stage >= 1 and r.stage between 1 and p_stage))
    left join lateral (select a.depth from public.esc_dept_ancestors(c.department_id) a where a.id = r.department_id) da on true
   where c.id = p_case
     and (r.department_id is null or da.depth is not null)
   order by (r.stage = p_stage) desc, r.stage desc,
            (case when r.case_type     is not null then 1000 else 0 end
           + case when r.subtype       is not null then 500  else 0 end
           + case when r.department_id is not null then 200 - coalesce(da.depth, 0) * 10 else 0 end
           + case when r.priority      is not null then 50   else 0 end
           + case when r.severity      is not null then 20   else 0 end) desc
   limit 1;
$$;

-- ------------------------------------------------------------------------
-- 4) التسلسل الإداري
-- ------------------------------------------------------------------------
create or replace function public.esc_resolve_level(p_resolver text, p_arg text, p_owner uuid, p_dept uuid, p_prev uuid[])
returns setof uuid language plpgsql stable security definer set search_path = public as $$
begin
  if p_resolver = 'line_manager' then
    return query select e.manager_id from public.employees e where e.id = p_owner and e.manager_id is not null;
  elsif p_resolver = 'manager_of_previous' then
    return query select e.manager_id from public.employees e where e.id = any (coalesce(p_prev, '{}'::uuid[])) and e.manager_id is not null;
  elsif p_resolver = 'project_supervisor' then
    return query select pr.supervisor_id from public.employees e join public.projects pr on pr.id = e.project_id
                  where e.id = p_owner and pr.supervisor_id is not null;
  elsif p_resolver in ('department_head', 'parent_department_head') then
    return query
      select d.manager_id from public.esc_dept_ancestors(p_dept) a join public.departments d on d.id = a.id
       where d.manager_id is not null and d.status = 'نشط' and d.manager_id is distinct from p_owner
         and a.depth >= case when p_resolver = 'parent_department_head' then 1 else 0 end
       order by a.depth limit 1;
  elsif p_resolver = 'general_manager' then
    return query select public.esc_general_manager();
  elsif p_resolver = 'role' then
    return query select e.id from public.employees e join public.profiles p on p.id = e.user_id
                  where (p.role_code = p_arg or p.role = p_arg) and e.status = 'active';
  elsif p_resolver = 'employee' then
    if p_arg ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return query select p_arg::uuid;
    end if;
  end if;
  return;
end $$;

-- يحلّ التسلسل الحالي لصاحب حالة في قسم. صفّ بلا emp_id = مستوى يُتخطّى (skip_reason).
create or replace function public.esc_chain(p_owner uuid, p_dept uuid)
returns table (lvl int, lvl_label text, emp_id uuid, emp_user uuid, emp_name text, emp_title text, via text, skip_reason text)
language plpgsql stable security definer set search_path = public as $$
declare
  v_dept  uuid := coalesce(p_dept, (select e.department_id from public.employees e where e.id = p_owner));
  v_src   uuid;
  lv      record;
  v_ids   uuid[];
  v_valid uuid[];
  v_seen  uuid[] := '{}'::uuid[];
  v_prev  uuid[] := '{}'::uuid[];
  v_via   text;
  v_dup   boolean;
  x       uuid;
begin
  select a.id into v_src from public.esc_dept_ancestors(v_dept) a
   where exists (select 1 from public.esc_chain_levels c where c.department_id = a.id and c.is_active)
   order by a.depth limit 1;

  for lv in select c.* from public.esc_chain_levels c
             where c.is_active and c.department_id is not distinct from v_src order by c.level loop
    v_via := lv.resolver;
    v_ids := array(select distinct r from public.esc_resolve_level(lv.resolver, lv.resolver_arg, p_owner, v_dept, v_prev) r where r is not null);
    v_valid := array(select u from unnest(v_ids) u where u is distinct from p_owner and public.esc_emp_ok(u));
    if coalesce(array_length(v_valid, 1), 0) = 0 and lv.fallback_resolver is not null then
      v_ids := array(select distinct r from public.esc_resolve_level(lv.fallback_resolver, lv.fallback_arg, p_owner, v_dept, v_prev) r where r is not null);
      v_valid := array(select u from unnest(v_ids) u where u is distinct from p_owner and public.esc_emp_ok(u));
      v_via := lv.fallback_resolver || ' (بديل)';
    end if;
    if coalesce(array_length(v_valid, 1), 0) > 0 then
      v_prev := v_valid;
    end if;
    v_dup := coalesce(array_length(v_valid, 1), 0) > 0 and v_valid <@ v_seen;
    v_valid := array(select u from unnest(v_valid) u where not (u = any (v_seen)));

    if coalesce(array_length(v_valid, 1), 0) = 0 then
      lvl := lv.level; lvl_label := lv.label_ar; emp_id := null; emp_user := null; emp_name := null; emp_title := null;
      via := v_via;
      skip_reason := case when v_dup then 'same_person' else 'nobody' end;
      return next;
    else
      foreach x in array v_valid loop
        select lv.level, lv.label_ar, e.id, e.user_id, e.full_name, e.job_title, v_via, null::text
          into lvl, lvl_label, emp_id, emp_user, emp_name, emp_title, via, skip_reason
          from public.employees e where e.id = x;
        return next;
      end loop;
      v_seen := v_seen || v_valid;
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------------------
-- 5) السجلّ والإشعارات
-- ------------------------------------------------------------------------
create or replace function public.esc_actor_name()
returns text language sql stable security definer set search_path = public as $$
  select case when auth.uid() is null then 'النظام' else coalesce(public.display_name(auth.uid()), 'مستخدم') end;
$$;

create or replace function public.esc_log(p_case uuid, p_event text, p_detail jsonb default '{}'::jsonb, p_at timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into public.esc_events (case_id, cycle, level, event, actor_user_id, actor_name, detail, at)
  select c.id, c.cycle, c.current_level, p_event, auth.uid(), public.esc_actor_name(),
         coalesce(p_detail, '{}'::jsonb), coalesce(p_at, public.esc_now())
    from public.esc_cases c where c.id = p_case;
end $$;

create or replace function public.esc_set_status(p_case uuid, p_status text, p_at timestamptz, p_detail jsonb default '{}'::jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_old text;
begin
  select status into v_old from public.esc_cases where id = p_case;
  if v_old is not distinct from p_status then return false; end if;
  update public.esc_cases set status = p_status, updated_at = p_at where id = p_case;
  insert into public.esc_events (case_id, cycle, level, event, from_status, to_status, actor_user_id, actor_name, detail, at)
  select c.id, c.cycle, c.current_level, 'status', v_old, p_status, auth.uid(), public.esc_actor_name(),
         coalesce(p_detail, '{}'::jsonb), p_at
    from public.esc_cases c where c.id = p_case;
  return true;
end $$;

-- يضع إشعاراً في الدفتر. المفتاح الفريد (user, key) يمنع التكرار؛ يُرسَل في esc_flush.
create or replace function public.esc_queue(p_case uuid, p_employee uuid, p_key text, p_kind text,
                                            p_title text, p_body text, p_priority text, p_at timestamptz)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_name text; v_id uuid;
begin
  select e.user_id, e.full_name into v_user, v_name from public.employees e where e.id = p_employee;
  if v_user is null then return false; end if;
  insert into public.esc_notices (case_id, cycle, level, user_id, employee_id, notice_key, kind, title, body, priority, sent_at)
  select c.id, c.cycle, c.current_level, v_user, p_employee, p_key, p_kind, left(p_title, 200), left(coalesce(p_body, ''), 500),
         case when p_priority in ('حرجة','عالية','عادية','منخفضة') then p_priority else 'عادية' end, p_at
    from public.esc_cases c where c.id = p_case
  on conflict on constraint esc_notices_once do nothing
  returning id into v_id;
  if v_id is null then return false; end if;
  perform public.esc_log(p_case, 'notice', jsonb_build_object('kind', p_kind, 'to', v_name, 'key', p_key), p_at);
  return true;
end $$;

-- يرسل الدفتر المعلّق: عند الكثرة لمستخدم واحد (≥ digest_threshold) إشعار ملخّص واحد.
create or replace function public.esc_flush(p_at timestamptz default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_thr   int := coalesce((select digest_threshold from public.esc_settings where id = 1), 5);
  v_pr    text[] := array['حرجة','عالية','عادية','منخفضة'];
  u       record;
  n       record;
  v_nid   uuid;
  v_sent  int := 0;
  v_lines text;
  v_pri   text;
begin
  perform pg_advisory_xact_lock(hashtext('esc_flush'));
  for u in select user_id, count(*) as cnt from public.esc_notices where notification_id is null group by user_id loop
    if u.cnt >= v_thr then
      select string_agg(x.title, ' • ' order by x.sent_at) into v_lines
        from (select title, sent_at from public.esc_notices where user_id = u.user_id and notification_id is null
               order by sent_at limit 5) x;
      select v_pr[min(array_position(v_pr, priority))] into v_pri
        from public.esc_notices where user_id = u.user_id and notification_id is null;
      insert into public.notifications (user_id, title, body, link, kind, priority, category, entity_type, entity_id)
      values (u.user_id, u.cnt || ' حالة متابعة وتصعيد جديدة تحتاج انتباهك',
              left(coalesce(v_lines, '') || case when u.cnt > 5 then ' • و' || (u.cnt - 5) || ' غيرها' else '' end, 500),
              '/dashboard/escalations', 'تصعيد', coalesce(v_pri, 'عالية'), 'escalation', 'esc_digest', null)
      returning id into v_nid;
      update public.esc_notices set notification_id = v_nid, digest = true
       where user_id = u.user_id and notification_id is null;
      v_sent := v_sent + 1;
    else
      for n in select * from public.esc_notices where user_id = u.user_id and notification_id is null order by sent_at loop
        insert into public.notifications (user_id, title, body, link, kind, priority, category, entity_type, entity_id)
        values (n.user_id, n.title, n.body, '/dashboard/escalations/' || n.case_id,
                case when n.kind in ('escalated','reminder','blocker','lower') then 'تصعيد' else 'متابعة' end,
                n.priority, 'escalation', 'esc_case', n.case_id)
        returning id into v_nid;
        update public.esc_notices set notification_id = v_nid where id = n.id;
        v_sent := v_sent + 1;
      end loop;
    end if;
  end loop;
  return v_sent;
end $$;

-- قراءة الإشعار: read_at لكل الإشعارات، و«شوهد» في سجلّ الحالة — مشاهدةٌ لا تُوقف التصعيد.
create or replace function public.notifications_set_read_at()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.read_at is null then new.read_at := now(); end if;
  return new;
end $$;
create or replace trigger notifications_read_at before update of is_read on public.notifications
  for each row when (new.is_read and not coalesce(old.is_read, false)) execute function public.notifications_set_read_at();

create or replace function public.esc_notification_viewed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.esc_notices set read_at = coalesce(read_at, now()) where notification_id = new.id and read_at is null;
  insert into public.esc_events (case_id, cycle, level, event, actor_user_id, actor_name, detail, at)
  select distinct on (x.case_id) x.case_id, c.cycle, c.current_level, 'viewed', new.user_id, public.display_name(new.user_id),
         jsonb_build_object('notification_id', new.id, 'digest', x.digest), now()
    from public.esc_notices x join public.esc_cases c on c.id = x.case_id
   where x.notification_id = new.id;
  return null;
end $$;
create or replace trigger notifications_esc_viewed after update of is_read on public.notifications
  for each row when (new.is_read and not coalesce(old.is_read, false) and new.entity_type in ('esc_case','esc_digest'))
  execute function public.esc_notification_viewed();

-- ------------------------------------------------------------------------
-- 6) دورة الحالة
-- ------------------------------------------------------------------------

-- واجهة عامة لأي وحدة: تفتح حالة أو تحدّثها. لا تعيد فتح حالة أُغلقت لنفس الموعد.
create or replace function public.esc_upsert_case(
  p_case_type text, p_source_table text, p_source_id uuid, p_title text, p_link text,
  p_owner uuid, p_department uuid, p_priority text, p_severity text, p_due_at timestamptz,
  p_subtype text default null, p_created_by uuid default null, p_source_created_at timestamptz default null,
  p_is_legacy boolean default false, p_at timestamptz default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_at   timestamptz := coalesce(p_at, public.esc_now());
  c      public.esc_cases%rowtype;
  v_dept text;
begin
  if p_due_at is null or p_owner is null then return null; end if;
  if not exists (select 1 from public.esc_case_types where code = p_case_type and is_active) then return null; end if;
  select name_ar into v_dept from public.departments where id = p_department;

  select * into c from public.esc_cases
   where case_type = p_case_type and source_id = p_source_id and resolved_at is null for update;

  if c.id is null then
    if exists (select 1 from public.esc_cases where case_type = p_case_type and source_id = p_source_id
                                               and source_due_at = p_due_at) then
      return null;  -- أُغلقت لهذا الموعد نفسه (أُنجزت أو أغلقها مسؤول)
    end if;
    insert into public.esc_cases (case_type, subtype, source_table, source_id, title, link, department_id, department_name,
                                  owner_employee_id, owner_name, created_by_user, created_by_name, priority, severity,
                                  source_created_at, source_due_at, due_at, cycle_started_at, opened_at, is_legacy, updated_at)
    values (p_case_type, p_subtype, p_source_table, p_source_id, left(p_title, 300), p_link, p_department, v_dept,
            p_owner, (select full_name from public.employees where id = p_owner), p_created_by,
            case when p_created_by is null then null else public.display_name(p_created_by) end,
            p_priority, p_severity, p_source_created_at, p_due_at, p_due_at, v_at, v_at, coalesce(p_is_legacy, false), v_at)
    returning * into c;
    perform public.esc_log(c.id, 'created', jsonb_build_object('source', p_source_table, 'due_at', p_due_at,
                                                               'owner', c.owner_name, 'department', v_dept, 'legacy', c.is_legacy), v_at);
    return c.id;
  end if;

  update public.esc_cases
     set title = left(p_title, 300), link = p_link, priority = p_priority, severity = p_severity, subtype = p_subtype,
         department_id = p_department, department_name = v_dept, updated_at = v_at
   where id = c.id
     and (title, link, priority, severity, subtype, department_id) is distinct from
         (left(p_title, 300), p_link, p_priority, p_severity, p_subtype, p_department);

  -- تغيّر صاحبها من وحدتها: دورة جديدة له بمهلة كاملة من الآن
  if c.owner_employee_id is distinct from p_owner then
    update public.esc_escalations set outcome = 'superseded', closed_at = v_at
     where case_id = c.id and cycle = c.cycle and outcome = 'open';
    update public.esc_cases
       set owner_employee_id = p_owner, owner_name = (select full_name from public.employees where id = p_owner),
           cycle = cycle + 1, cycle_started_at = v_at, current_level = 0, current_level_label = null,
           stage_started_at = null, stage_deadline_at = null, hold_until = null, exhausted = false,
           last_reminder_at = null, source_due_at = p_due_at, due_at = p_due_at, updated_at = v_at
     where id = c.id;
    perform public.esc_log(c.id, 'owner_changed', jsonb_build_object('from', c.owner_name,
                           'to', (select full_name from public.employees where id = p_owner)), v_at);
    perform public.esc_set_status(c.id, 'pending', v_at);
    return c.id;
  end if;

  if c.source_due_at is distinct from p_due_at then
    if c.current_level = 0 and c.hold_until is null then
      -- إعادة جدولة قبل التصعيد: الحالة نفسها، دورة جديدة لتنبيهات الموعد الجديد
      update public.esc_cases
         set source_due_at = p_due_at, due_at = p_due_at, cycle = cycle + 1, cycle_started_at = v_at,
             stage_started_at = null, stage_deadline_at = null, last_reminder_at = null, updated_at = v_at
       where id = c.id;
      perform public.esc_log(c.id, 'rescheduled', jsonb_build_object('from', c.source_due_at, 'to', p_due_at, 'by', 'source'), v_at);
      perform public.esc_set_status(c.id, case when p_due_at > v_at then 'rescheduled' else 'overdue' end, v_at);
    else
      -- بعد التصعيد: تغيير الموعد في المصدر لا يوقفه — يوقفه إجراء موثّق من المسؤول
      update public.esc_cases set source_due_at = p_due_at, updated_at = v_at where id = c.id;
      perform public.esc_log(c.id, 'source_due_changed', jsonb_build_object('from', c.source_due_at, 'to', p_due_at,
                             'note', 'التصعيد مستمر حتى يسجّل المسؤول إجراءً'), v_at);
    end if;
  end if;
  return c.id;
end $$;

create or replace function public.esc_close_case(p_case_type text, p_source_id uuid, p_status text, p_resolution text,
                                                 p_at timestamptz default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_at timestamptz := coalesce(p_at, public.esc_now());
  c    public.esc_cases%rowtype;
begin
  if p_status not in ('completed', 'cancelled') then raise exception 'esc_close_case: % ليست حالة إغلاق', p_status; end if;
  select * into c from public.esc_cases where case_type = p_case_type and source_id = p_source_id and resolved_at is null for update;
  if c.id is null then return false; end if;
  update public.esc_escalations set outcome = 'resolved', closed_at = v_at where case_id = c.id and outcome = 'open';
  update public.esc_cases set resolved_at = v_at, resolution = p_resolution, hold_until = null, updated_at = v_at where id = c.id;
  perform public.esc_set_status(c.id, p_status, v_at, jsonb_build_object('resolution', p_resolution));
  return true;
end $$;

-- يصعّد مستوى واحداً: أول مستوى أعلى يُحَلّ إلى شخص، ولا يتجاوز سقف النوع.
create or replace function public.esc_escalate(p_case uuid, p_at timestamptz, p_reason text)
returns int language plpgsql security definer set search_path = public as $$
declare
  c          public.esc_cases%rowtype;
  t          public.esc_case_types%rowtype;
  s          public.esc_settings%rowtype;
  ch         record;
  v_rule     record;
  v_next     int;
  v_label    text;
  v_ids      uuid[] := '{}'::uuid[];
  v_vias     text[] := '{}'::text[];
  v_done     uuid[] := '{}'::uuid[];
  v_deadline timestamptz;
  v_prev     text;
  v_names    text;
  v_fb       uuid;
  v_n        int := 0;
  i          int;
begin
  select * into c from public.esc_cases where id = p_case for update;
  if c.id is null or c.resolved_at is not null then return 0; end if;
  select * into t from public.esc_case_types where code = c.case_type;
  select * into s from public.esc_settings where id = 1;
  if t.max_level <= c.current_level then
    if not c.exhausted then
      update public.esc_cases set exhausted = true, updated_at = p_at where id = c.id;
      perform public.esc_log(c.id, 'exhausted', jsonb_build_object('level', c.current_level, 'cap', t.max_level), p_at);
    end if;
    return 0;
  end if;

  for ch in select * from public.esc_chain(c.owner_employee_id, c.department_id) x
             where x.lvl > c.current_level and x.lvl <= t.max_level order by x.lvl loop
    exit when v_next is not null and ch.lvl > v_next;
    if ch.emp_id is null then
      if v_next is null then
        perform public.esc_log(c.id, 'chain_skip', jsonb_build_object('level', ch.lvl, 'label', ch.lvl_label,
                               'reason', ch.skip_reason, 'via', ch.via), p_at);
      end if;
    else
      v_next := ch.lvl; v_label := ch.lvl_label;
      v_ids := array_append(v_ids, ch.emp_id); v_vias := array_append(v_vias, ch.via);
    end if;
  end loop;

  if v_next is null then
    if c.current_level = 0 then
      -- لا أحد فوق صاحب الحالة: المسار البديل
      v_fb := coalesce(s.fallback_employee_id, public.esc_general_manager());
      if v_fb is null or v_fb = c.owner_employee_id or not public.esc_emp_ok(v_fb) then
        update public.esc_cases set exhausted = true, updated_at = p_at where id = c.id;
        perform public.esc_log(c.id, 'no_recipient', jsonb_build_object('reason', 'لا أحد فوق صاحب الحالة ولا مسار بديل مضبوط'), p_at);
        return 0;
      end if;
      v_next := greatest(1, least(t.max_level, coalesce((select max(level) from public.esc_chain_levels
                                                          where is_active and department_id is null), 1)));
      v_label := 'مسار بديل';
      v_ids := array[v_fb]; v_vias := array['fallback'];
    else
      if not c.exhausted then
        update public.esc_cases set exhausted = true, updated_at = p_at where id = c.id;
        perform public.esc_log(c.id, 'exhausted', jsonb_build_object('level', c.current_level), p_at);
      end if;
      return 0;
    end if;
  end if;

  select string_agg(e.to_name || ' (' || e.level_label || ')', '، ') into v_prev
    from public.esc_escalations e where e.case_id = c.id and e.cycle = c.cycle and e.outcome = 'open';
  update public.esc_escalations set outcome = 'no_action', closed_at = p_at
   where case_id = c.id and cycle = c.cycle and outcome = 'open';

  select * into v_rule from public.esc_rule_for(c.id, v_next);
  v_deadline := public.esc_add_hours(p_at, coalesce(v_rule.hours, 0), coalesce(v_rule.business, true));

  for i in 1 .. coalesce(array_length(v_ids, 1), 0) loop
    insert into public.esc_escalations (case_id, cycle, level, level_label, via, to_employee_id, to_user_id, to_name, to_title,
                                        reason, escalated_at, deadline_at)
    select c.id, c.cycle, v_next, v_label, v_vias[i], e.id, e.user_id, e.full_name, e.job_title, p_reason, p_at, v_deadline
      from public.employees e where e.id = v_ids[i]
    on conflict on constraint esc_escalations_once do nothing;
    if found then
      v_done := array_append(v_done, v_ids[i]);
      v_n := v_n + 1;
    end if;
  end loop;
  if v_n = 0 then return 0; end if;

  select string_agg(full_name, '، ') into v_names from public.employees where id = any (v_done);
  update public.esc_cases
     set current_level = v_next, current_level_label = v_label, stage_started_at = p_at, stage_deadline_at = v_deadline,
         last_reminder_at = null, exhausted = false, updated_at = p_at
   where id = c.id;
  perform public.esc_set_status(c.id, 'escalated', p_at, jsonb_build_object('level', v_next, 'label', v_label));
  perform public.esc_log(c.id, 'escalated', jsonb_build_object('level', v_next, 'label', v_label, 'to', v_names,
                         'reason', p_reason, 'deadline', v_deadline, 'previous_no_action', v_prev), p_at);

  for i in 1 .. coalesce(array_length(v_done, 1), 0) loop
    perform public.esc_queue(c.id, v_done[i], 'esc:' || c.id || ':c' || c.cycle || ':L' || v_next, 'escalated',
      'تصعيد إليك (' || v_label || '): ' || c.title,
      'المسؤول: ' || coalesce(c.owner_name, '—') || ' · الموعد ' || public.esc_fmt(c.due_at)
        || case when v_prev is not null then ' · لم يتخذ إجراءً: ' || v_prev else '' end
        || ' · مهلتك حتى ' || public.esc_fmt(v_deadline) || ' · ' || p_reason,
      case when v_next >= 3 then 'حرجة' else 'عالية' end, p_at);
  end loop;

  -- مرآة لتقارير CRM القديمة (crm_sla_summary): مستويات 075 = ١ الموظف، ٢ المشرف، ٣ الإدارة
  if c.source_table = 'crm_sla_breaches' then
    update public.crm_sla_breaches set escalation_level = greatest(escalation_level, least(v_next + 1, 3)) where id = c.source_id;
    insert into public.crm_escalations (breach_id, level, to_user_id, to_name, reason, sent_at)
    select c.source_id, least(v_next + 1, 3), e.to_user_id, e.to_name, p_reason, p_at
      from public.esc_escalations e where e.case_id = c.id and e.cycle = c.cycle and e.level = v_next
    on conflict do nothing;
  end if;
  return v_n;
end $$;

-- يقدّم حالة واحدة خطوة وفق الزمن.
create or replace function public.esc_advance(p_case uuid, p_at timestamptz default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_at    timestamptz := coalesce(p_at, public.esc_now());
  c       public.esc_cases%rowtype;
  t       public.esc_case_types%rowtype;
  s       public.esc_settings%rowtype;
  r0      record;
  rs      record;
  rl      record;
  x       record;
  v_start int;
  v_n     int := 0;
  v_k     int;
  v_actor text;
begin
  select * into c from public.esc_cases where id = p_case for update;
  if c.id is null or c.resolved_at is not null or c.is_legacy then return 0; end if;
  select * into t from public.esc_case_types where code = c.case_type;
  if not coalesce(t.is_active, false) then return 0; end if;
  select * into s from public.esc_settings where id = 1;

  -- (أ) مهلة منحها مسؤول بإجرائه دون موعد صريح
  if c.hold_until is not null then
    if v_at < c.hold_until then return 0; end if;
    v_start := case when c.cycle >= s.max_cycles_before_bump then greatest(coalesce(c.acted_level, 1), 1) else 1 end;
    select a.actor_name into v_actor from public.esc_actions a
     where a.case_id = c.id and a.stopped_escalation order by a.created_at desc limit 1;
    update public.esc_cases
       set cycle = cycle + 1, cycle_started_at = v_at, due_at = c.hold_until, hold_until = null,
           current_level = v_start - 1, current_level_label = null, stage_started_at = null, stage_deadline_at = null,
           exhausted = false, last_reminder_at = null, updated_at = v_at
     where id = c.id;
    perform public.esc_log(c.id, 'hold_expired', jsonb_build_object('hold_until', c.hold_until, 'restart_level', v_start,
                           'bumped', v_start > 1), v_at);
    perform public.esc_set_status(c.id, 'overdue', v_at);
    if public.esc_queue(c.id, c.owner_employee_id, 'esc:' || c.id || ':c' || (c.cycle + 1) || ':overdue', 'overdue',
         'انتهت المهلة الجديدة: ' || c.title,
         'انقضت المهلة التي منحها ' || coalesce(v_actor, 'المسؤول') || ' دون إنجاز — أُعيد التصعيد', 'عالية', v_at) then
      v_n := 1;
    end if;
    return v_n + public.esc_escalate(c.id, v_at,
      'انتهت المهلة التي منحها ' || coalesce(v_actor, 'المسؤول') || ' (' || public.esc_fmt(c.hold_until) || ') دون إنجاز');
  end if;

  -- (ب) عند صاحبها
  if c.current_level = 0 then
    select * into rs from public.esc_rule_for(c.id, -1);
    select * into r0 from public.esc_rule_for(c.id, 0);
    if v_at < c.due_at then
      if t.notify_due_soon and rs.hours is not null
         and v_at >= c.due_at - make_interval(secs => (rs.hours * 3600)::double precision) then
        if c.status not in ('in_progress', 'blocked') then
          perform public.esc_set_status(c.id, 'due_soon', v_at);
        end if;
        if public.esc_queue(c.id, c.owner_employee_id, 'esc:' || c.id || ':c' || c.cycle || ':due_soon', 'due_soon',
             'اقترب موعد: ' || c.title, 'الموعد ' || public.esc_fmt(c.due_at), 'عادية', v_at) then
          v_n := v_n + 1;
        end if;
      elsif c.status not in ('pending', 'rescheduled', 'in_progress', 'blocked') then
        perform public.esc_set_status(c.id, 'pending', v_at);
      end if;
      return v_n;
    end if;

    if c.stage_deadline_at is null then
      update public.esc_cases
         set stage_started_at  = greatest(c.due_at, c.cycle_started_at),
             stage_deadline_at = public.esc_add_hours(greatest(c.due_at, c.cycle_started_at), coalesce(r0.hours, 0), coalesce(r0.business, true)),
             updated_at = v_at
       where id = c.id
      returning * into c;
      if c.status <> 'blocked' then
        perform public.esc_set_status(c.id, 'overdue', v_at);
      end if;
      if public.esc_queue(c.id, c.owner_employee_id, 'esc:' || c.id || ':c' || c.cycle || ':overdue', 'overdue',
           'متأخرة: ' || c.title,
           'تجاوزت موعدها ' || public.esc_fmt(c.due_at) || ' — أنجزها قبل ' || public.esc_fmt(c.stage_deadline_at)
             || ' وإلا أُبلغ مسؤولك المباشر', 'عالية', v_at) then
        v_n := v_n + 1;
      end if;
    end if;

    if v_at >= c.stage_deadline_at then
      if c.cycle > s.max_cycles_before_bump and coalesce(c.acted_level, 0) > 1 then
        update public.esc_cases set current_level = c.acted_level - 1 where id = c.id;
        perform public.esc_log(c.id, 'bumped', jsonb_build_object('start_level', c.acted_level,
                               'reason', 'تكرّرت إعادة الجدولة ' || (c.cycle - 1) || ' مرة'), v_at);
      end if;
      return v_n + public.esc_escalate(c.id, v_at, 'تجاوزت المهلة الممنوحة لصاحب المهمة دون إنجاز');
    end if;

    if r0.reminder is not null
       and v_at >= coalesce(c.last_reminder_at, c.stage_started_at) + make_interval(secs => (r0.reminder * 3600)::double precision) then
      v_k := floor(extract(epoch from (v_at - c.stage_started_at)) / (r0.reminder * 3600))::int;
      if public.esc_queue(c.id, c.owner_employee_id, 'esc:' || c.id || ':c' || c.cycle || ':L0:r' || v_k, 'reminder',
           'تذكير — ما زالت متأخرة: ' || c.title, 'التصعيد إلى مسؤولك في ' || public.esc_fmt(c.stage_deadline_at), 'عالية', v_at) then
        v_n := v_n + 1;
      end if;
      update public.esc_cases set last_reminder_at = v_at where id = c.id;
    end if;
    return v_n;
  end if;

  -- (ج) عند مستوى إداري
  if not c.exhausted and v_at >= c.stage_deadline_at then
    return public.esc_escalate(c.id, v_at,
      'لم يُتخذ إجراء خلال مهلة «' || coalesce(c.current_level_label, 'المستوى ' || c.current_level) || '»');
  end if;

  select * into rl from public.esc_rule_for(c.id, c.current_level);
  if rl.reminder is not null
     and v_at >= coalesce(c.last_reminder_at, c.stage_started_at) + make_interval(secs => (rl.reminder * 3600)::double precision) then
    v_k := floor(extract(epoch from (v_at - c.stage_started_at)) / (rl.reminder * 3600))::int;
    for x in select e.to_employee_id from public.esc_escalations e
              where e.case_id = c.id and e.cycle = c.cycle and e.level = c.current_level and e.outcome = 'open' loop
      if public.esc_queue(c.id, x.to_employee_id, 'esc:' || c.id || ':c' || c.cycle || ':L' || c.current_level || ':r' || v_k,
           'reminder', 'تذكير — بانتظار إجرائك: ' || c.title,
           'صُعِّدت إليك منذ ' || public.esc_fmt(c.stage_started_at)
             || case when c.exhausted then ' · لا مستوى أعلى — المساءلة عندك'
                     else ' · تصعد إلى المستوى التالي في ' || public.esc_fmt(c.stage_deadline_at) end,
           case when c.current_level >= 3 then 'حرجة' else 'عالية' end, v_at) then
        v_n := v_n + 1;
      end if;
    end loop;
    update public.esc_cases set last_reminder_at = v_at where id = c.id;
  end if;
  return v_n;
end $$;

-- ------------------------------------------------------------------------
-- 7) المحوّلات
-- ------------------------------------------------------------------------

-- وحدة المهام (كل الأقسام): المسند إليه = صاحب الحالة، القسم يحدّد التسلسل.
-- الموعد = due_date + due_time (وإلا نهاية الدوام). deadline_at مهلة نوع المهمة الداخلية (stamp_task) لا موعد المستخدم.
create or replace function public.esc_sync_tasks(p_at timestamptz default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_at  timestamptz := coalesce(p_at, public.esc_now());
  v_h   numeric := coalesce((select open_horizon_hours from public.esc_settings where id = 1), 72);
  v_tz  text := public.esc_tz();
  v_end time := (select work_end_time from public.company_settings where id = 1);
  r     record;
  n     int := 0;
begin
  if not exists (select 1 from public.esc_case_types where code = 'task.general' and is_active) then return 0; end if;

  for r in
    select c.source_id, t.id as task_id, t.status
      from public.esc_cases c left join public.tasks t on t.id = c.source_id
     where c.case_type = 'task.general' and c.resolved_at is null
       and (t.id is null or t.status in ('منجزة', 'ملغاة') or t.archived_at is not null or t.due_date is null)
  loop
    perform public.esc_close_case('task.general', r.source_id,
      case when r.status = 'منجزة' then 'completed' else 'cancelled' end,
      case when r.task_id is null then 'حُذفت المهمة' when r.status = 'منجزة' then 'أُنجزت المهمة'
           when r.status = 'ملغاة' then 'أُلغيت المهمة' else 'أُزيل موعد المهمة أو أُرشفت' end, v_at);
    n := n + 1;
  end loop;

  for r in
    select t.id, t.title, t.priority, t.task_type, t.created_by, t.created_at, e.id as emp_id,
           coalesce(t.department_id, e.department_id) as dep,
           ((t.due_date + coalesce(t.due_time, v_end, time '23:59'))::timestamp at time zone v_tz) as due
      from public.tasks t
      cross join lateral (select e.id, e.department_id from public.employees e where e.user_id = t.assigned_to
                           order by (e.status = 'active') desc, e.created_at limit 1) e
     where t.status in ('جديدة', 'قيد التنفيذ') and t.archived_at is null and t.due_date is not null
       and (((t.due_date + coalesce(t.due_time, v_end, time '23:59'))::timestamp at time zone v_tz)
              <= v_at + make_interval(secs => (v_h * 3600)::double precision)
            or exists (select 1 from public.esc_cases c where c.case_type = 'task.general' and c.source_id = t.id and c.resolved_at is null))
  loop
    perform public.esc_upsert_case('task.general', 'tasks', r.id, r.title, '/dashboard/tasks/' || r.id, r.emp_id, r.dep,
                                   r.priority, null, r.due, r.task_type, r.created_by, r.created_at, false, v_at);
    n := n + 1;
  end loop;
  return n;
end $$;

-- خروق CRM (075): الرصد والإغلاق يبقيان في scan_crm_sla؛ هنا التوجيه وحده.
create or replace function public.esc_sync_crm(p_at timestamptz default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_at  timestamptz := coalesce(p_at, public.esc_now());
  v_cut timestamptz := (select legacy_cutoff_at from public.esc_settings where id = 1);
  r     record;
  n     int := 0;
begin
  for r in
    select c.case_type, c.source_id, b.id as bid, b.resolution
      from public.esc_cases c left join public.crm_sla_breaches b on b.id = c.source_id
     where c.source_table = 'crm_sla_breaches' and c.resolved_at is null
       and (b.id is null or b.resolved_at is not null)
  loop
    perform public.esc_close_case(r.case_type, r.source_id,
      case when r.bid is null or r.resolution = 'نُقل' then 'cancelled' else 'completed' end,
      case when r.bid is null then 'حُذف الخرق' else 'أُغلق في CRM: ' || coalesce(r.resolution, '—') end, v_at);
    n := n + 1;
  end loop;

  for r in
    select b.id, b.rule_code, b.entity_type, b.client_id, b.entity_id, b.owner_id, b.severity, b.due_at, b.detected_at,
           rl.label, cl.name as client_name, e.department_id as dep
      from public.crm_sla_breaches b
      join public.esc_case_types ct on ct.code = 'crm.' || b.rule_code and ct.is_active
      join public.crm_sla_rules rl on rl.code = b.rule_code
      left join public.clients cl on cl.id = b.client_id
      left join public.employees e on e.id = b.owner_id
     where b.resolved_at is null and b.owner_id is not null
  loop
    perform public.esc_upsert_case('crm.' || r.rule_code, 'crm_sla_breaches', r.id,
      r.label || ' — ' || coalesce(r.client_name, 'عميل'),
      case when r.client_id is not null then '/dashboard/clients/' || r.client_id else '/dashboard/crm/opportunities' end,
      r.owner_id, r.dep, null, r.severity, r.due_at, r.entity_type, null, r.detected_at,
      v_cut is not null and r.detected_at < v_cut, v_at);
    n := n + 1;
  end loop;
  return n;
end $$;

-- النبضة: كل 15 دقيقة (231c). لا تعتمد على فتح أحد للنظام.
create or replace function public.esc_tick(p_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_at     timestamptz := coalesce(p_at, public.esc_now());
  v_synced int := 0;
  v_moves  int := 0;
  v_sent   int;
  r        record;
begin
  if p_at is null and not coalesce((select enabled from public.esc_settings where id = 1), false) then
    return jsonb_build_object('skipped', 'disabled');
  end if;
  if not pg_try_advisory_xact_lock(hashtext('esc_tick')) then
    return jsonb_build_object('skipped', 'running');
  end if;
  perform public.scan_crm_sla(true);   -- يغلق خروق من تواصل قبل أن يُصعَّد عليه
  v_synced := public.esc_sync_tasks(v_at) + public.esc_sync_crm(v_at);
  for r in select id from public.esc_cases where resolved_at is null and not is_legacy order by opened_at loop
    v_moves := v_moves + public.esc_advance(r.id, v_at);
  end loop;
  v_sent := public.esc_flush(v_at);
  return jsonb_build_object('at', v_at, 'synced', v_synced, 'moves', v_moves, 'notifications', v_sent);
end $$;

-- ------------------------------------------------------------------------
-- 8) الرؤية والصلاحية
-- ------------------------------------------------------------------------

-- مرة لكل استعلام لا لكل صفّ (درس 211): صاحبها، ومن صُعِّدت إليه، ومن تحته في خط الإدارة أو قسمه أو مشروعه.
create or replace function public.esc_my_visible_case_ids()
returns setof uuid language sql stable security definer set search_path = public as $$
  with recursive me as (select public.my_employee_id() as id),
  subs as (
    select e.id, 1 as d from public.employees e, me where me.id is not null and e.manager_id = me.id
    union
    select e.id, s.d + 1 from public.employees e join subs s on e.manager_id = s.id where s.d < 15
  ),
  team as (
    select id from subs
    union select ep.id from public.my_scope_employees() ep
    union select e.id from public.employees e where e.department_id in (select m.id from public.my_managed_department_ids() m)
  )
  select c.id from public.esc_cases c, me where c.owner_employee_id = me.id
  union select x.case_id from public.esc_escalations x where x.to_user_id = auth.uid()
  union select c.id from public.esc_cases c where c.owner_employee_id in (select id from team)
  union select c.id from public.esc_cases c where c.department_id in (select m.id from public.my_managed_department_ids() m);
$$;

-- دور المستخدم الحالي في حالة: owner · holder (صُعِّدت إليه في الدورة الحالية) · chain (في التسلسل فوق) · admin
create or replace function public.esc_actor(p_case uuid)
returns table (role text, lvl int) language plpgsql stable security definer set search_path = public as $$
declare
  c    public.esc_cases%rowtype;
  v_me uuid := public.my_employee_id();
  v_l  int;
begin
  select * into c from public.esc_cases where id = p_case;
  if c.id is null or auth.uid() is null then return; end if;
  if v_me is not null and c.owner_employee_id = v_me then
    role := 'owner'; lvl := 0; return next; return;
  end if;
  select max(x.level) into v_l from public.esc_escalations x
   where x.case_id = c.id and x.cycle = c.cycle and x.to_user_id = auth.uid();
  if v_l is not null then
    role := 'holder'; lvl := v_l; return next; return;
  end if;
  if v_me is not null then
    select min(ch.lvl) into v_l from public.esc_chain(c.owner_employee_id, c.department_id) ch where ch.emp_id = v_me;
    if v_l is not null then
      role := 'chain'; lvl := v_l; return next; return;
    end if;
  end if;
  if public.is_admin() then
    role := 'admin'; lvl := 9; return next;
  end if;
end $$;

-- ------------------------------------------------------------------------
-- 9) RPC الواجهة
-- ------------------------------------------------------------------------
create or replace function public.esc_record_action(p_case uuid, p_action text, p_note text,
                                                    p_new_due timestamptz default null, p_delay_reason text default null,
                                                    p_target_employee uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_me    uuid := public.my_employee_id();
  v_at    timestamptz := public.esc_now();
  c       public.esc_cases%rowtype;
  t       public.esc_action_types%rowtype;
  s       public.esc_settings%rowtype;
  v_mod   text;
  v_role  text;
  v_level int;
  v_stop  boolean;
  v_aid   uuid;
  v_hold  timestamptz;
  v_tgt   public.employees%rowtype;
  v_r0    record;
  x       record;
begin
  if v_uid is null then raise exception 'يلزم تسجيل الدخول' using errcode = '42501'; end if;
  select * into s from public.esc_settings where id = 1;
  select * into c from public.esc_cases where id = p_case for update;
  if c.id is null or not (public.is_admin() or c.id in (select public.esc_my_visible_case_ids())) then
    raise exception 'الحالة غير موجودة' using errcode = 'P0002';
  end if;
  if c.resolved_at is not null then raise exception 'الحالة مغلقة' using errcode = '22023'; end if;
  select * into t from public.esc_action_types where code = p_action and is_active;
  if t.code is null then raise exception 'نوع إجراء غير معروف' using errcode = '22023'; end if;
  select module into v_mod from public.esc_case_types where code = c.case_type;
  if t.modules is not null and not (v_mod = any (t.modules)) then
    raise exception '«%» لا ينطبق على هذا النوع من الحالات', t.label_ar using errcode = '22023';
  end if;

  select a.role, a.lvl into v_role, v_level from public.esc_actor(c.id) a;
  if v_role is null then raise exception 'لست في خطّ المسؤولية عن هذه الحالة' using errcode = '42501'; end if;
  if v_role = 'owner' and not t.for_owner then raise exception 'هذا الإجراء للمسؤولين لا لصاحب المهمة' using errcode = '42501'; end if;
  if v_role <> 'owner' and not t.for_managers then raise exception 'هذا الإجراء لصاحب المهمة' using errcode = '42501'; end if;
  if v_role in ('holder', 'chain') and v_level < t.min_level then
    raise exception '«%» لمستوى % فما فوق', t.label_ar, t.min_level using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_note, ''))) < s.min_note_chars then
    raise exception 'اكتب ملاحظة توضّح الإجراء (% أحرف على الأقل)', s.min_note_chars using errcode = '22023';
  end if;
  if t.requires_new_due and p_new_due is null then raise exception 'حدّد الموعد الجديد' using errcode = '22023'; end if;
  if p_new_due is not null and p_new_due <= v_at then raise exception 'الموعد الجديد يجب أن يكون في المستقبل' using errcode = '22023'; end if;
  if t.requires_reason and p_delay_reason is null then raise exception 'اختر سبب التأخير' using errcode = '22023'; end if;
  if p_delay_reason is not null and not exists (select 1 from public.esc_delay_reasons where code = p_delay_reason and is_active) then
    raise exception 'سبب تأخير غير معروف' using errcode = '22023';
  end if;
  if t.requires_target then
    select * into v_tgt from public.employees where id = p_target_employee;
    if v_tgt.id is null or not public.esc_emp_ok(v_tgt.id) then raise exception 'اختر موظفاً فعّالاً' using errcode = '22023'; end if;
    if v_tgt.id = c.owner_employee_id then raise exception 'المهمة مسندة إليه أصلاً' using errcode = '22023'; end if;
  end if;

  -- يوقف التصعيد: إجراء موقِف من صاحب المستوى الحالي أو أعلى — لا من صاحب المهمة
  v_stop := t.stops_escalation and v_role <> 'owner' and (v_role = 'admin' or v_level >= c.current_level);

  insert into public.esc_actions (case_id, cycle, level, actor_role, action_type, actor_user_id, actor_employee_id, actor_name,
                                  note, delay_reason, new_due_at, target_employee_id, target_name, stopped_escalation, created_at)
  values (c.id, c.cycle, v_level, v_role, t.code, v_uid, v_me, public.esc_actor_name(), btrim(p_note), p_delay_reason, p_new_due,
          v_tgt.id, v_tgt.full_name, v_stop, v_at)
  returning id into v_aid;
  perform public.esc_log(c.id, 'action', jsonb_build_object('action_id', v_aid, 'type', t.code, 'label', t.label_ar,
                         'role', v_role, 'level', v_level, 'stopped', v_stop, 'note', btrim(p_note),
                         'new_due', p_new_due, 'target', v_tgt.full_name), v_at);
  update public.esc_cases set last_action_at = v_at, delay_reason = coalesce(p_delay_reason, delay_reason) where id = c.id;

  if t.effect = 'reassign' then
    perform set_config('tilal.task_user_action', 'on', true);
    update public.tasks set assigned_to = v_tgt.user_id where id = c.source_id;
    update public.esc_cases set owner_employee_id = v_tgt.id, owner_name = v_tgt.full_name where id = c.id;
    perform public.esc_log(c.id, 'reassigned', jsonb_build_object('from', c.owner_name, 'to', v_tgt.full_name), v_at);
  end if;

  if t.effect = 'close' and v_stop then
    update public.esc_escalations set outcome = 'acted', acted_at = v_at, action_id = v_aid, closed_at = v_at
     where case_id = c.id and cycle = c.cycle and outcome = 'open' and to_user_id = v_uid;
    update public.esc_escalations set outcome = 'superseded', closed_at = v_at
     where case_id = c.id and cycle = c.cycle and outcome = 'open';
    update public.esc_cases set resolved_at = v_at, resolution = 'أغلقها ' || public.esc_actor_name() || ': ' || btrim(p_note),
                                hold_until = null, updated_at = v_at where id = c.id;
    perform public.esc_set_status(c.id, 'cancelled', v_at);
    perform public.esc_flush(v_at);
    return jsonb_build_object('ok', true, 'action_id', v_aid, 'stopped', true, 'closed', true);
  end if;

  if v_stop then
    update public.esc_escalations set outcome = 'acted', acted_at = v_at, action_id = v_aid, closed_at = v_at
     where case_id = c.id and cycle = c.cycle and outcome = 'open' and to_user_id = v_uid;
    update public.esc_escalations set outcome = 'superseded', closed_at = v_at
     where case_id = c.id and cycle = c.cycle and outcome = 'open';
    if p_new_due is not null then
      -- موعد صريح: دورة جديدة تبدأ عند صاحب المهمة بالموعد الجديد
      update public.esc_cases
         set cycle = cycle + 1, cycle_started_at = v_at, due_at = p_new_due, hold_until = null,
             current_level = 0, current_level_label = null, stage_started_at = null, stage_deadline_at = null,
             acted_level = greatest(v_level, 1), exhausted = false, last_reminder_at = null, updated_at = v_at
       where id = c.id;
      perform public.esc_set_status(c.id, 'rescheduled', v_at, jsonb_build_object('new_due', p_new_due));
      v_hold := p_new_due;
    else
      -- بلا موعد: مهلة صاحب المهمة (المرحلة ٠) من الآن؛ إن انقضت بلا إنجاز عاد التصعيد
      select * into v_r0 from public.esc_rule_for(c.id, 0);
      v_hold := public.esc_add_hours(v_at, coalesce(v_r0.hours, 0), coalesce(v_r0.business, true));
      if v_hold <= v_at then v_hold := v_at + interval '1 hour'; end if;
      update public.esc_cases set hold_until = v_hold, acted_level = greatest(least(v_level, 9), 1), exhausted = false,
                                  updated_at = v_at
       where id = c.id;
      perform public.esc_set_status(c.id, 'in_progress', v_at, jsonb_build_object('hold_until', v_hold));
    end if;
    perform public.esc_log(c.id, 'escalation_stopped', jsonb_build_object('by', public.esc_actor_name(), 'until', v_hold), v_at);
  else
    if t.effect = 'progress' and c.current_level = 0 then
      perform public.esc_set_status(c.id, 'in_progress', v_at);
    elsif t.effect = 'block' then
      perform public.esc_set_status(c.id, 'blocked', v_at);
      if c.current_level = 0 and c.hold_until is null then
        perform public.esc_escalate(c.id, v_at, 'أبلغ صاحب المهمة عن عائق: ' || btrim(p_note));
      else
        for x in select e.to_employee_id from public.esc_escalations e
                  where e.case_id = c.id and e.cycle = c.cycle and e.outcome = 'open' loop
          perform public.esc_queue(c.id, x.to_employee_id, 'esc:' || c.id || ':blk:' || v_aid, 'blocker',
                                   'عائق في حالة لديك: ' || c.title, btrim(p_note), 'عالية', v_at);
        end loop;
      end if;
    elsif v_role in ('holder', 'chain') and t.stops_escalation then
      perform public.esc_log(c.id, 'late_action', jsonb_build_object('note', 'إجراء بعد انتقال الحالة إلى مستوى أعلى — لا يوقف تصعيدها'), v_at);
    end if;
  end if;

  if t.effect = 'notify_owner' then
    perform public.esc_queue(c.id, c.owner_employee_id, 'esc:' || c.id || ':act:' || v_aid, 'owner_ping',
      t.label_ar || ' من ' || public.esc_actor_name() || ': ' || c.title,
      btrim(p_note) || case when p_new_due is not null then ' · الموعد الجديد ' || public.esc_fmt(p_new_due) else '' end,
      'عالية', v_at);
  elsif t.effect = 'notify_lower' then
    for x in select distinct e.to_employee_id from public.esc_escalations e
              where e.case_id = c.id and e.level < greatest(v_level, 1) and e.to_employee_id is distinct from v_me loop
      perform public.esc_queue(c.id, x.to_employee_id, 'esc:' || c.id || ':low:' || v_aid, 'lower',
        'توجيه من ' || public.esc_actor_name() || ': ' || c.title, btrim(p_note), 'عالية', v_at);
    end loop;
  end if;

  perform public.esc_flush(v_at);
  return jsonb_build_object('ok', true, 'action_id', v_aid, 'stopped', v_stop, 'until', v_hold);
end $$;

-- «فتح الحالة» يُسجَّل مرة لكل مستخدم في كل دورة — للمساءلة، ولا يوقف التصعيد.
create or replace function public.esc_mark_opened(p_case uuid)
returns void language plpgsql security definer set search_path = public as $$
declare c public.esc_cases%rowtype;
begin
  if auth.uid() is null then return; end if;
  select * into c from public.esc_cases where id = p_case;
  if c.id is null or not (public.is_admin() or public.is_followup_manager() or c.id in (select public.esc_my_visible_case_ids())) then
    return;
  end if;
  if not exists (select 1 from public.esc_events e where e.case_id = c.id and e.cycle = c.cycle
                    and e.event = 'opened' and e.actor_user_id = auth.uid()) then
    perform public.esc_log(c.id, 'opened', '{}'::jsonb, public.esc_now());
  end if;
end $$;

create or replace function public.esc_case_row(c public.esc_cases)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', c.id, 'case_type', c.case_type, 'type_label', (select label_ar from public.esc_case_types where code = c.case_type),
    'title', c.title, 'link', c.link, 'status', c.status,
    'status_label', (select label_ar from public.esc_statuses where code = c.status),
    'owner_employee_id', c.owner_employee_id, 'owner_name', c.owner_name,
    'department_id', c.department_id, 'department_name', c.department_name,
    'priority', c.priority, 'severity', c.severity, 'due_at', c.due_at, 'source_due_at', c.source_due_at,
    'current_level', c.current_level, 'current_level_label', c.current_level_label, 'cycle', c.cycle,
    'stage_deadline_at', c.stage_deadline_at, 'hold_until', c.hold_until, 'exhausted', c.exhausted,
    'is_legacy', c.is_legacy, 'opened_at', c.opened_at, 'resolved_at', c.resolved_at, 'resolution', c.resolution);
$$;

create or replace function public.esc_board()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_uid  uuid := auth.uid();
  v_me   uuid := public.my_employee_id();
  v_adm  boolean := public.is_admin();
  v_all  boolean := public.is_admin() or public.is_followup_manager();
  v_now  timestamptz := public.esc_now();
  s      public.esc_settings%rowtype;
  v_ids  uuid[];
  v_top  int;
  v_near interval;
  v      jsonb;
begin
  if v_uid is null then return null; end if;
  select * into s from public.esc_settings where id = 1;
  v_near := make_interval(secs => (s.near_escalation_hours * 3600)::double precision);
  v_top := coalesce((select max(level) from public.esc_chain_levels where is_active and department_id is null), 3);
  if not v_all then v_ids := array(select public.esc_my_visible_case_ids()); end if;

  select jsonb_build_object(
    'me', jsonb_build_object('employee_id', v_me, 'is_admin', v_adm, 'sees_all', v_all, 'enabled', s.enabled,
                             'near_hours', s.near_escalation_hours, 'top_level', v_top, 'now', v_now),
    'mine', (select coalesce(jsonb_agg(public.esc_case_row(c) order by c.due_at), '[]'::jsonb)
               from public.esc_cases c where (v_all or c.id = any (v_ids)) and c.owner_employee_id = v_me and c.resolved_at is null),
    'inbox', (select coalesce(jsonb_agg(public.esc_case_row(c) || jsonb_build_object('my_deadline', x.deadline_at,
                                        'my_level', x.level, 'my_label', x.level_label,
                                        'near', x.deadline_at - v_now < v_near) order by x.deadline_at), '[]'::jsonb)
                from public.esc_cases c join public.esc_escalations x
                  on x.case_id = c.id and x.cycle = c.cycle and x.outcome = 'open' and x.to_user_id = v_uid
               where (v_all or c.id = any (v_ids)) and c.resolved_at is null),
    'team', (select coalesce(jsonb_agg(z.j order by z.k), '[]'::jsonb) from (
               select public.esc_case_row(c) || jsonb_build_object('near', c.stage_deadline_at is not null
                        and c.stage_deadline_at - v_now < v_near) as j,
                      c.stage_deadline_at as k
                 from public.esc_cases c
                where (v_all or c.id = any (v_ids)) and c.resolved_at is null and c.owner_employee_id is distinct from v_me and not c.is_legacy
                  and c.status in ('overdue', 'escalated', 'blocked', 'due_soon', 'in_progress', 'rescheduled')
                order by c.stage_deadline_at nulls last limit 300) z),
    'people', (select coalesce(jsonb_agg(z order by z.escalated desc, z.overdue desc), '[]'::jsonb) from (
               select c.owner_employee_id as employee_id, max(c.owner_name) as name,
                      count(*) as open, count(*) filter (where c.status = 'overdue') as overdue,
                      count(*) filter (where c.current_level >= 1) as escalated
                 from public.esc_cases c where (v_all or c.id = any (v_ids)) and c.resolved_at is null and not c.is_legacy and c.owner_employee_id is distinct from v_me
                group by c.owner_employee_id) z),
    'no_action', (select coalesce(jsonb_agg(z order by z.n desc), '[]'::jsonb) from (
               select x.to_employee_id as employee_id, x.to_name as name, x.level_label as label, count(*) as n,
                      max(x.closed_at) as last_at
                 from public.esc_escalations x join public.esc_cases c on c.id = x.case_id
                where (v_all or c.id = any (v_ids)) and x.outcome = 'no_action' and x.closed_at > v_now - interval '30 days'
                  and x.to_employee_id is distinct from v_me
                group by 1, 2, 3 limit 50) z),
    'departments', (select coalesce(jsonb_agg(z order by z.escalated desc), '[]'::jsonb) from (
               select c.department_id, coalesce(max(c.department_name), 'بلا قسم') as name,
                      count(*) filter (where c.resolved_at is null and not c.is_legacy) as open,
                      count(*) filter (where c.resolved_at is null and c.current_level >= 1) as escalated,
                      count(*) filter (where c.resolved_at is null and (c.current_level >= v_top or c.exhausted)) as at_top,
                      count(*) filter (where c.status = 'completed' and c.resolved_at > v_now - interval '30 days') as done30,
                      count(*) filter (where c.status = 'completed' and c.resolved_at > v_now - interval '30 days'
                                         and c.resolved_at <= c.source_due_at) as ontime30,
                      count(*) filter (where c.is_legacy and c.resolved_at is null) as legacy
                 from public.esc_cases c where (v_all or c.id = any (v_ids)) group by c.department_id) z),
    'top', (select coalesce(jsonb_agg(public.esc_case_row(c) order by c.stage_started_at), '[]'::jsonb)
              from public.esc_cases c where v_all and c.resolved_at is null and (c.current_level >= v_top or c.exhausted)),
    'kpi', (select jsonb_build_object(
               'open', count(*) filter (where c.resolved_at is null and not c.is_legacy),
               'escalated', count(*) filter (where c.resolved_at is null and c.current_level >= 1),
               'done30', count(*) filter (where c.status = 'completed' and c.resolved_at > v_now - interval '30 days'),
               'ontime30', count(*) filter (where c.status = 'completed' and c.resolved_at > v_now - interval '30 days'
                                              and c.resolved_at <= c.source_due_at),
               'before_escalation30', count(*) filter (where c.status = 'completed' and c.resolved_at > v_now - interval '30 days'
                                              and not exists (select 1 from public.esc_escalations x where x.case_id = c.id)),
               'legacy', count(*) filter (where c.is_legacy and c.resolved_at is null))
              from public.esc_cases c where (v_all or c.id = any (v_ids)))
  ) into v;
  return v;
end $$;

create or replace function public.esc_case_detail(p_case uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  c      public.esc_cases%rowtype;
  v_role text;
  v_lvl  int;
  v_now  timestamptz := public.esc_now();
begin
  select * into c from public.esc_cases where id = p_case;
  if c.id is null or not (public.is_admin() or public.is_followup_manager() or c.id in (select public.esc_my_visible_case_ids())) then
    return null;
  end if;
  select a.role, a.lvl into v_role, v_lvl from public.esc_actor(c.id) a;
  return jsonb_build_object(
    'case', public.esc_case_row(c) || jsonb_build_object(
              'created_by_name', c.created_by_name, 'source_created_at', c.source_created_at, 'source_table', c.source_table,
              'cycle_started_at', c.cycle_started_at, 'stage_started_at', c.stage_started_at, 'acted_level', c.acted_level,
              'delay_reason', c.delay_reason,
              'delay_reason_label', (select label_ar from public.esc_delay_reasons where code = c.delay_reason),
              'late_hours', case when c.resolved_at is null and v_now > c.source_due_at
                                 then round((extract(epoch from (v_now - c.source_due_at)) / 3600)::numeric, 1)
                                 when c.resolved_at > c.source_due_at
                                 then round((extract(epoch from (c.resolved_at - c.source_due_at)) / 3600)::numeric, 1) end),
    'escalations', (select coalesce(jsonb_agg(jsonb_build_object(
              'id', x.id, 'cycle', x.cycle, 'level', x.level, 'label', x.level_label, 'via', x.via, 'to_name', x.to_name,
              'to_title', x.to_title, 'reason', x.reason, 'escalated_at', x.escalated_at, 'deadline_at', x.deadline_at,
              'acted_at', x.acted_at, 'outcome', x.outcome, 'closed_at', x.closed_at,
              'hours', round((extract(epoch from (coalesce(x.acted_at, x.closed_at, v_now) - x.escalated_at)) / 3600)::numeric, 1),
              'viewed_at', (select min(n.read_at) from public.esc_notices n where n.case_id = x.case_id and n.cycle = x.cycle
                               and n.level = x.level and n.employee_id = x.to_employee_id and n.kind = 'escalated'))
              order by x.escalated_at, x.level), '[]'::jsonb) from public.esc_escalations x where x.case_id = c.id),
    'actions', (select coalesce(jsonb_agg(jsonb_build_object(
              'id', a.id, 'cycle', a.cycle, 'level', a.level, 'role', a.actor_role, 'type', a.action_type,
              'label', (select label_ar from public.esc_action_types where code = a.action_type),
              'actor_name', a.actor_name, 'note', a.note, 'new_due_at', a.new_due_at, 'target_name', a.target_name,
              'delay_reason', (select label_ar from public.esc_delay_reasons where code = a.delay_reason),
              'stopped', a.stopped_escalation, 'at', a.created_at) order by a.created_at), '[]'::jsonb)
              from public.esc_actions a where a.case_id = c.id),
    'events', (select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'cycle', e.cycle, 'level', e.level, 'event', e.event,
              'from', e.from_status, 'to', e.to_status, 'actor', e.actor_name, 'detail', e.detail, 'at', e.at)
              order by e.at, e.id), '[]'::jsonb) from public.esc_events e where e.case_id = c.id),
    'chain', (select coalesce(jsonb_agg(jsonb_build_object('level', ch.lvl, 'label', ch.lvl_label, 'name', ch.emp_name,
              'title', ch.emp_title, 'via', ch.via, 'skip', ch.skip_reason) order by ch.lvl), '[]'::jsonb)
              from public.esc_chain(c.owner_employee_id, c.department_id) ch),
    'my', jsonb_build_object('role', v_role, 'level', v_lvl, 'can_act', v_role is not null and c.resolved_at is null),
    'action_types', (select coalesce(jsonb_agg(jsonb_build_object('code', t.code, 'label', t.label_ar, 'description', t.description,
              'requires_new_due', t.requires_new_due, 'requires_target', t.requires_target, 'requires_reason', t.requires_reason,
              'stops', t.stops_escalation) order by t.sort_order), '[]'::jsonb)
              from public.esc_action_types t
             where t.is_active and v_role is not null
               and (t.modules is null or (select module from public.esc_case_types where code = c.case_type) = any (t.modules))
               and ((v_role = 'owner' and t.for_owner)
                    or (v_role <> 'owner' and t.for_managers and (v_role = 'admin' or v_lvl >= t.min_level)))),
    'delay_reasons', (select coalesce(jsonb_agg(jsonb_build_object('code', r.code, 'label', r.label_ar) order by r.sort_order), '[]'::jsonb)
              from public.esc_delay_reasons r where r.is_active),
    'min_note_chars', (select min_note_chars from public.esc_settings where id = 1)
  );
end $$;

-- معاينة التسلسل لموظف (الإعدادات وصفحة الحالة): للمدير العام ولمن يرى الموظف.
create or replace function public.esc_chain_preview(p_employee uuid, p_department uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.is_admin() or p_employee = public.my_employee_id() or public.is_manager_of(p_employee)) then
    raise exception 'غير مسموح' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('level', ch.lvl, 'label', ch.lvl_label, 'name', ch.emp_name,
            'title', ch.emp_title, 'via', ch.via, 'skip', ch.skip_reason) order by ch.lvl), '[]'::jsonb)
            from public.esc_chain(p_employee, p_department) ch);
end $$;

-- إعدادات المدير العام. كل تغيير يدخل audit_log عبر audit_row.
create or replace function public.esc_admin_save(p_entity text, p_data jsonb)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid;
  v_txt text;
begin
  if not public.is_admin() then raise exception 'للمدير العام فقط' using errcode = '42501'; end if;
  perform set_config('tilal.audit_source', 'esc_admin_save', true);

  if p_entity = 'settings' then
    update public.esc_settings set
      enabled = coalesce((p_data->>'enabled')::boolean, enabled),
      general_manager_employee_id = case when p_data ? 'general_manager_employee_id'
                                         then nullif(p_data->>'general_manager_employee_id', '')::uuid else general_manager_employee_id end,
      gm_department_code = coalesce(nullif(p_data->>'gm_department_code', ''), gm_department_code),
      fallback_employee_id = case when p_data ? 'fallback_employee_id'
                                  then nullif(p_data->>'fallback_employee_id', '')::uuid else fallback_employee_id end,
      open_horizon_hours = coalesce((p_data->>'open_horizon_hours')::numeric, open_horizon_hours),
      digest_threshold = coalesce((p_data->>'digest_threshold')::int, digest_threshold),
      min_note_chars = coalesce((p_data->>'min_note_chars')::int, min_note_chars),
      max_cycles_before_bump = coalesce((p_data->>'max_cycles_before_bump')::int, max_cycles_before_bump),
      near_escalation_hours = coalesce((p_data->>'near_escalation_hours')::numeric, near_escalation_hours),
      legacy_cutoff_at = case when p_data ? 'legacy_cutoff_at' then nullif(p_data->>'legacy_cutoff_at', '')::timestamptz
                              else legacy_cutoff_at end,
      updated_at = now(), updated_by = auth.uid()
    where id = 1;
    return 'settings';

  elsif p_entity = 'chain_level' then
    v_id := nullif(p_data->>'id', '')::uuid;
    if v_id is null then
      insert into public.esc_chain_levels (department_id, level, label_ar, resolver, resolver_arg, fallback_resolver, fallback_arg, is_active)
      values (nullif(p_data->>'department_id', '')::uuid, (p_data->>'level')::int, p_data->>'label_ar', p_data->>'resolver',
              nullif(p_data->>'resolver_arg', ''), nullif(p_data->>'fallback_resolver', ''), nullif(p_data->>'fallback_arg', ''),
              coalesce((p_data->>'is_active')::boolean, true))
      returning id into v_id;
    else
      update public.esc_chain_levels set
        level = coalesce((p_data->>'level')::int, level), label_ar = coalesce(p_data->>'label_ar', label_ar),
        resolver = coalesce(p_data->>'resolver', resolver),
        resolver_arg = case when p_data ? 'resolver_arg' then nullif(p_data->>'resolver_arg', '') else resolver_arg end,
        fallback_resolver = case when p_data ? 'fallback_resolver' then nullif(p_data->>'fallback_resolver', '') else fallback_resolver end,
        fallback_arg = case when p_data ? 'fallback_arg' then nullif(p_data->>'fallback_arg', '') else fallback_arg end,
        is_active = coalesce((p_data->>'is_active')::boolean, is_active), updated_at = now(), updated_by = auth.uid()
      where id = v_id;
    end if;
    return v_id::text;

  elsif p_entity = 'sla_rule' then
    v_id := nullif(p_data->>'id', '')::uuid;
    if v_id is null then
      insert into public.esc_sla_rules (case_type, subtype, department_id, priority, severity, stage, hours, business_hours, reminder_hours, is_active, note)
      values (nullif(p_data->>'case_type', ''), nullif(p_data->>'subtype', ''), nullif(p_data->>'department_id', '')::uuid,
              nullif(p_data->>'priority', ''), nullif(p_data->>'severity', ''), (p_data->>'stage')::int, (p_data->>'hours')::numeric,
              coalesce((p_data->>'business_hours')::boolean, true), nullif(p_data->>'reminder_hours', '')::numeric,
              coalesce((p_data->>'is_active')::boolean, true), nullif(p_data->>'note', ''))
      returning id into v_id;
    else
      update public.esc_sla_rules set
        hours = coalesce((p_data->>'hours')::numeric, hours),
        business_hours = coalesce((p_data->>'business_hours')::boolean, business_hours),
        reminder_hours = case when p_data ? 'reminder_hours' then nullif(p_data->>'reminder_hours', '')::numeric else reminder_hours end,
        is_active = coalesce((p_data->>'is_active')::boolean, is_active),
        note = case when p_data ? 'note' then nullif(p_data->>'note', '') else note end,
        updated_at = now(), updated_by = auth.uid()
      where id = v_id;
    end if;
    return v_id::text;

  elsif p_entity = 'case_type' then
    update public.esc_case_types set
      label_ar = coalesce(p_data->>'label_ar', label_ar), max_level = coalesce((p_data->>'max_level')::int, max_level),
      notify_due_soon = coalesce((p_data->>'notify_due_soon')::boolean, notify_due_soon),
      is_active = coalesce((p_data->>'is_active')::boolean, is_active), updated_at = now()
    where code = p_data->>'code';
    if not found then raise exception 'نوع غير معروف — الأنواع تأتي من محوّلات الوحدات' using errcode = 'P0002'; end if;
    return p_data->>'code';

  elsif p_entity = 'action_type' then
    insert into public.esc_action_types (code, label_ar, description, for_owner, for_managers, min_level, stops_escalation,
                                         requires_new_due, requires_target, requires_reason, effect, is_active, sort_order)
    values (p_data->>'code', p_data->>'label_ar', nullif(p_data->>'description', ''),
            coalesce((p_data->>'for_owner')::boolean, false), coalesce((p_data->>'for_managers')::boolean, true),
            coalesce((p_data->>'min_level')::int, 1), coalesce((p_data->>'stops_escalation')::boolean, true),
            coalesce((p_data->>'requires_new_due')::boolean, false), false,
            coalesce((p_data->>'requires_reason')::boolean, false), 'none',
            coalesce((p_data->>'is_active')::boolean, true), coalesce((p_data->>'sort_order')::int, 200))
    on conflict (code) do update set
      label_ar = excluded.label_ar, description = excluded.description, min_level = excluded.min_level,
      is_active = excluded.is_active, sort_order = excluded.sort_order;
    return p_data->>'code';

  elsif p_entity = 'delay_reason' then
    insert into public.esc_delay_reasons (code, label_ar, is_active, sort_order)
    values (p_data->>'code', p_data->>'label_ar', coalesce((p_data->>'is_active')::boolean, true), coalesce((p_data->>'sort_order')::int, 50))
    on conflict (code) do update set label_ar = excluded.label_ar, is_active = excluded.is_active, sort_order = excluded.sort_order;
    return p_data->>'code';

  elsif p_entity = 'holiday' then
    insert into public.company_holidays (holiday_date, name_ar) values ((p_data->>'holiday_date')::date, p_data->>'name_ar')
    on conflict (holiday_date) do update set name_ar = excluded.name_ar;
    return p_data->>'holiday_date';

  elsif p_entity = 'status' then
    v_txt := p_data->>'code';
    if exists (select 1 from public.esc_statuses where code = v_txt and is_system) then
      raise exception 'حالات النظام لا تُعدَّل' using errcode = '42501';
    end if;
    insert into public.esc_statuses (code, label_ar, label_en, is_terminal, is_system, color, sort_order)
    values (v_txt, p_data->>'label_ar', coalesce(p_data->>'label_en', v_txt), coalesce((p_data->>'is_terminal')::boolean, false),
            false, nullif(p_data->>'color', ''), coalesce((p_data->>'sort_order')::int, 100))
    on conflict (code) do update set label_ar = excluded.label_ar, label_en = excluded.label_en,
                                     is_terminal = excluded.is_terminal, color = excluded.color, sort_order = excluded.sort_order;
    return v_txt;
  end if;
  raise exception 'كيان غير معروف: %', p_entity using errcode = '22023';
end $$;

create or replace function public.esc_admin_remove(p_entity text, p_key text)
returns boolean language plpgsql security definer set search_path = public as $$
declare r record;
begin
  if not public.is_admin() then raise exception 'للمدير العام فقط' using errcode = '42501'; end if;
  perform set_config('tilal.audit_source', 'esc_admin_remove', true);
  if p_entity = 'chain_level' then
    select * into r from public.esc_chain_levels where id = p_key::uuid;
    if r.id is null then return false; end if;
    if r.department_id is null and (select count(*) from public.esc_chain_levels where department_id is null and is_active) <= 1 then
      raise exception 'لا بدّ من مستوى افتراضي واحد على الأقل' using errcode = '22023';
    end if;
    delete from public.esc_chain_levels where id = r.id;
    return true;
  elsif p_entity = 'sla_rule' then
    select * into r from public.esc_sla_rules where id = p_key::uuid;
    if r.id is null then return false; end if;
    if r.case_type is null and r.subtype is null and r.department_id is null and r.priority is null and r.severity is null
       and r.stage in (-1, 0, 1) then
      raise exception 'القواعد الافتراضية للمراحل -١ و٠ و١ تُعدَّل ولا تُحذف' using errcode = '22023';
    end if;
    delete from public.esc_sla_rules where id = r.id;
    return true;
  elsif p_entity = 'holiday' then
    delete from public.company_holidays where holiday_date = p_key::date;
    return found;
  elsif p_entity = 'status' then
    if exists (select 1 from public.esc_statuses where code = p_key and is_system) then
      raise exception 'حالات النظام لا تُحذف' using errcode = '42501';
    end if;
    if exists (select 1 from public.esc_cases where status = p_key) then
      raise exception 'الحالة مستعملة' using errcode = '22023';
    end if;
    delete from public.esc_statuses where code = p_key;
    return found;
  end if;
  raise exception 'كيان غير معروف: %', p_entity using errcode = '22023';
end $$;

-- ------------------------------------------------------------------------
-- 10) RLS والصلاحيات
-- ------------------------------------------------------------------------
alter table public.esc_settings      enable row level security;
alter table public.company_holidays  enable row level security;
alter table public.esc_statuses      enable row level security;
alter table public.esc_case_types    enable row level security;
alter table public.esc_chain_levels  enable row level security;
alter table public.esc_sla_rules     enable row level security;
alter table public.esc_action_types  enable row level security;
alter table public.esc_delay_reasons enable row level security;
alter table public.esc_cases         enable row level security;
alter table public.esc_escalations   enable row level security;
alter table public.esc_actions       enable row level security;
alter table public.esc_events        enable row level security;
alter table public.esc_notices       enable row level security;

do $pol$
declare t text;
begin
  foreach t in array array['esc_settings','company_holidays','esc_statuses','esc_case_types','esc_chain_levels',
                           'esc_sla_rules','esc_action_types','esc_delay_reasons'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'read config') then
      execute format('create policy "read config" on public.%I for select to authenticated using (true)', t);
    end if;
  end loop;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'esc_cases' and policyname = 'read visible cases') then
    create policy "read visible cases" on public.esc_cases for select to authenticated
      using ((select public.is_admin()) or (select public.is_followup_manager()) or id in (select public.esc_my_visible_case_ids()));
  end if;
  foreach t in array array['esc_escalations','esc_actions','esc_events','esc_notices'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'read visible cases') then
      execute format('create policy "read visible cases" on public.%I for select to authenticated using ('
                     '(select public.is_admin()) or (select public.is_followup_manager()) '
                     'or case_id in (select public.esc_my_visible_case_ids()))', t);
    end if;
  end loop;
end $pol$;

revoke insert, update, delete, truncate on
  public.esc_settings, public.company_holidays, public.esc_statuses, public.esc_case_types, public.esc_chain_levels,
  public.esc_sla_rules, public.esc_action_types, public.esc_delay_reasons, public.esc_cases, public.esc_escalations,
  public.esc_actions, public.esc_events, public.esc_notices
  from anon, authenticated;
revoke all on public.esc_settings, public.company_holidays, public.esc_statuses, public.esc_case_types, public.esc_chain_levels,
  public.esc_sla_rules, public.esc_action_types, public.esc_delay_reasons, public.esc_cases, public.esc_escalations,
  public.esc_actions, public.esc_events, public.esc_notices from anon;
grant select on
  public.esc_settings, public.company_holidays, public.esc_statuses, public.esc_case_types, public.esc_chain_levels,
  public.esc_sla_rules, public.esc_action_types, public.esc_delay_reasons, public.esc_cases, public.esc_escalations,
  public.esc_actions, public.esc_events, public.esc_notices
  to authenticated;

grant execute on function public.esc_my_visible_case_ids() to authenticated;
grant execute on function public.esc_board() to authenticated;
grant execute on function public.esc_case_detail(uuid) to authenticated;
grant execute on function public.esc_record_action(uuid, text, text, timestamptz, text, uuid) to authenticated;
grant execute on function public.esc_mark_opened(uuid) to authenticated;
grant execute on function public.esc_chain_preview(uuid, uuid) to authenticated;
grant execute on function public.esc_admin_save(text, jsonb) to authenticated;
grant execute on function public.esc_admin_remove(text, text) to authenticated;

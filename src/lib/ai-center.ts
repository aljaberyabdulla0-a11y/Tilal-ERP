// ============================================================
// مركز الذكاء الاصطناعي — الأنواع ودوالّ تحويل البيانات.
//
// خالص: بلا خادم ولا قاعدة ولا React، فيُختبر كلّه في vitest.
// المصدر جداول وكيل الرسائل القائمة وحدها (sql/235s و 235t):
//   social_agent_threads / messages / pages / settings
//
// ⚠️ حدود البيانات التي تُراعى هنا ولا تُخفى في الواجهة:
//   • الوكيل يحفظ ردّ الموظف برسالة model = 'human' — إن أبلغنا Meta به.
//     فالواجهة تقول «بلا ردّ مسجَّل» ولا تقول إن أحداً لم يردّ.
//   • last_bot_msg_at لردّ الوكيل وحده؛ ردّ الموظف يُعرف من الرسالة الأخيرة.
//   • social_agent_settings.updated_at لا يتغيّر عند التعديل (قيمة ابتدائية بلا
//     trigger)، فلا يُعرض «آخر تعديل»: إيقاف ٩ ديسمبر ظهر بتاريخ ٣ ديسمبر.
//   • handed_off_at يُكتب عند حفظ الليد (save_lead)، لا عند التحويل لموظف.
//   • رسالة الصادر تحمل الأدوات التي استُعملت في ردّها (tool_calls)، وفيها
//     رقم الزبون: لا يُمرَّر منها إلى العرض إلا اسم الأداة ونجاحها.
// ============================================================

export const THREAD_STATUSES = ["bot", "human", "closed"] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

export const PLATFORMS = ["messenger", "instagram"] as const;
export type Platform = (typeof PLATFORMS)[number];

export type ThreadRow = {
  id: string;
  platform: string;
  page_id: string;
  user_name: string | null;
  status: string;
  project_id: string | null;
  lead_intake_id: string | null;
  client_id: string | null;
  last_user_msg_at: string | null;
  last_bot_msg_at: string | null;
  handed_off_at: string | null;
  created_at: string;
  // أعمدة 237
  assigned_employee_id?: string | null;
  taken_over_by?: string | null;
  closed_at?: string | null;
  /** آخر رسالة محفوظة — حين تُطلب معها (القائمة و«تحتاج نظرة») */
  last?: LastMessage | null;
};

export type LastMessage = { direction: string; model: string | null; body: string; created_at: string };

export type MessageRow = {
  id: string;
  thread_id: string;
  direction: string;
  body: string;
  tool_calls: unknown;
  model: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  created_at: string;
};

export type PageRow = {
  page_id: string;
  ig_account_id: string | null;
  brand_name: string;
  persona: string | null;
  project_ids: string[] | null;
  default_project_id: string | null;
  integration_id: string | null;
  assign_to: string | null;
  is_active: boolean;
  created_at: string;
};

export type SettingRow = { key: string; value: unknown };

// ===== المرشّحات من الرابط =====

export const INBOX_PAGE_SIZE = 25;
export const ACTIVITY_LIMIT = 60;
export const THREAD_MESSAGES_LIMIT = 200;

export type SearchParams = Record<string, string | string[] | undefined>;

export type InboxFilters = {
  status: ThreadStatus | null;
  platform: Platform | null;
  pageId: string | null;
  q: string;
  page: number;
  threadId: string | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
}

export function parseInboxFilters(sp: SearchParams): InboxFilters {
  const status = one(sp.status);
  const platform = one(sp.platform);
  const pageId = one(sp.source);
  const page = Number(one(sp.page));
  const thread = one(sp.thread);
  return {
    status: (THREAD_STATUSES as readonly string[]).includes(status) ? (status as ThreadStatus) : null,
    platform: (PLATFORMS as readonly string[]).includes(platform) ? (platform as Platform) : null,
    pageId: /^\d{1,32}$/.test(pageId) ? pageId : null,
    q: one(sp.q).slice(0, 60),
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
    threadId: UUID.test(thread) ? thread : null,
  };
}

/** رابط الصندوق: يحمل المرشّحات كلّها إلا ما تغيّر. تغيير مرشّحٍ يعيد إلى الصفحة الأولى ويغلق المحادثة. */
export function inboxHref(f: InboxFilters, patch: Partial<InboxFilters> = {}): string {
  const filterChanged = (["status", "platform", "pageId", "q"] as const).some((k) => k in patch && patch[k] !== f[k]);
  const next: InboxFilters = { ...f, ...(filterChanged ? { page: 1, threadId: null } : {}), ...patch };
  const q = new URLSearchParams();
  if (next.status) q.set("status", next.status);
  if (next.platform) q.set("platform", next.platform);
  if (next.pageId) q.set("source", next.pageId);
  if (next.q) q.set("q", next.q);
  if (next.page > 1) q.set("page", String(next.page));
  if (next.threadId) q.set("thread", next.threadId);
  const s = q.toString();
  return `/dashboard/ai/inbox${s ? `?${s}` : ""}`;
}

/** نمط ilike من نصّ المستخدم: رموز البدل تُهرَّب، و«*» (بديل % في PostgREST) تُحذف. */
export function likePattern(q: string): string {
  return `%${q.replace(/\*/g, "").replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// ===== المحادثات =====

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

export function threadStatus(s: string): ThreadStatus | "unknown" {
  return (THREAD_STATUSES as readonly string[]).includes(s) ? (s as ThreadStatus) : "unknown";
}

/** الوكيل ينتظر ثواني ثم يردّ؛ خمس دقائق بلا ردّ مسجَّل تستحقّ النظر. */
export const REPLY_GRACE_MIN = 5;

/**
 * آخر رسالة من الزبون، ومضت المهلة بلا ردّ محفوظ بعدها من أي أحد.
 * محادثة الوكيل: تكفيها أوقاتها (ردّ الموظف يحوّل الحالة إلى human فوراً).
 * محادثة الموظف: من الرسالة الأخيرة؛ إن لم تُحمَّل فلا يُدّعى شيء.
 * والمنتهية: ما كتبه الزبون بعد إنهائها. الوكيل لا يردّ فيها، فلولا هذا
 * لضاعت رسالته بلا أثر.
 */
export function awaitingReply(t: ThreadRow, now: Date): boolean {
  const due = (iso: string | null | undefined) => {
    const at = ms(iso);
    return at !== null && now.getTime() - at >= REPLY_GRACE_MIN * 60_000;
  };
  if (t.status === "human") return t.last?.direction === "in" && due(t.last.created_at);
  if (t.status === "closed") return !!t.closed_at && (ms(t.last_user_msg_at) ?? 0) > (ms(t.closed_at) ?? 0) && due(t.last_user_msg_at);
  if (t.status !== "bot" || !due(t.last_user_msg_at)) return false;
  const bot = ms(t.last_bot_msg_at);
  return bot === null || bot < (ms(t.last_user_msg_at) ?? 0);
}

export function lastActivityAt(t: ThreadRow): string {
  const times = [t.last_user_msg_at, t.last_bot_msg_at, t.last?.created_at ?? null, t.created_at].filter((x): x is string => ms(x) !== null);
  return times.reduce((a, b) => ((ms(b) ?? 0) > (ms(a) ?? 0) ? b : a), times[0] ?? t.created_at);
}

export type ThreadSummary = {
  total: number;
  bot: number;
  human: number;
  closed: number;
  withLead: number;
  awaiting: number;
  active24h: number;
};

export function summarizeThreads(rows: ThreadRow[], now: Date): ThreadSummary {
  const s: ThreadSummary = { total: rows.length, bot: 0, human: 0, closed: 0, withLead: 0, awaiting: 0, active24h: 0 };
  for (const t of rows) {
    const st = threadStatus(t.status);
    if (st !== "unknown") s[st] += 1;
    if (t.lead_intake_id) s.withLead += 1;
    if (awaitingReply(t, now)) s.awaiting += 1;
    const user = ms(t.last_user_msg_at);
    if (user !== null && now.getTime() - user <= 24 * 3_600_000) s.active24h += 1;
  }
  return s;
}

/** آخر ردّ أرسله الوكيل نفسه في هذه المحادثات */
export function lastAgentReplyAt(rows: ThreadRow[]): string | null {
  return rows.reduce<string | null>((a, t) => ((ms(t.last_bot_msg_at) ?? 0) > (ms(a) ?? 0) ? t.last_bot_msg_at : a), null);
}

/** عدد المحادثات لكل صفحة — لشاشتي النظرة العامة والوكلاء. */
export function threadsPerPage(rows: ThreadRow[]): Map<string, { total: number; human: number; withLead: number }> {
  const m = new Map<string, { total: number; human: number; withLead: number }>();
  for (const t of rows) {
    const c = m.get(t.page_id) ?? { total: 0, human: 0, withLead: 0 };
    c.total += 1;
    if (t.status === "human") c.human += 1;
    if (t.lead_intake_id) c.withLead += 1;
    m.set(t.page_id, c);
  }
  return m;
}

// ===== الرسائل =====

export type Speaker = "customer" | "agent" | "staff";

export function speakerOf(m: Pick<MessageRow, "direction" | "model">): Speaker {
  if (m.direction === "in") return "customer";
  return m.model === "human" ? "staff" : "agent";
}

export type ToolUse = { name: string; ok: boolean };

/** من tool_calls: الاسم والنتيجة فقط. المدخلات والنتائج النصّية (وفيها رقم الزبون) لا تخرج من هنا. */
export function toolUses(raw: unknown): ToolUse[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((c) => {
    if (!c || typeof c !== "object") return [];
    const { name, error } = c as { name?: unknown; error?: unknown };
    return typeof name === "string" && name ? [{ name, ok: error !== true }] : [];
  });
}

// الدالّة تحفظ المرفق نصّاً موجَّهاً للنموذج («[أرسل الزبون صورة — لا تستطيع
// فتحها؛ اطلب منه…]»). يُعرض للموظف مرفقاً لا تعليمةً.
const ATTACHMENT = /^\[أرسل الزبون (.+?) — لا تستطيع فتحها؛.*\]$/;
const ATTACHMENT_KIND: Record<string, string> = {
  "صورة": "image", "رسالة صوتية": "audio", "فيديو": "video", "ملف": "file", "ملصق": "sticker",
};

export function attachmentKinds(body: string): string[] | null {
  const m = ATTACHMENT.exec(body.trim());
  return m ? m[1].split(" و").map((k) => ATTACHMENT_KIND[k] ?? "other") : null;
}

export type MessagePreview = { speaker: Speaker; text: string; attachments: string[] | null };

/** سطر آخر رسالة في القائمة: به تُميَّز محادثاتٌ لم يصلنا اسم زبونها */
export function messagePreview(m: LastMessage): MessagePreview {
  return {
    speaker: speakerOf(m),
    text: m.body.replace(/\s+/g, " ").trim().slice(0, 120),
    attachments: m.direction === "in" ? attachmentKinds(m.body) : null,
  };
}

export type ChatMessage = { id: string; speaker: Speaker; body: string; at: string; tools: ToolUse[]; attachments: string[] | null };

/** القاعدة تعيد الأحدث أولاً (مع حدّ)؛ العرض بالترتيب الزمني. */
export function toChatMessages(newestFirst: MessageRow[]): ChatMessage[] {
  return [...newestFirst].reverse().map((m) => ({
    id: m.id,
    speaker: speakerOf(m),
    body: m.body,
    at: m.created_at,
    tools: toolUses(m.tool_calls),
    attachments: m.direction === "in" ? attachmentKinds(m.body) : null,
  }));
}

// ===== السجل التشغيلي =====

export type ActivityKind = "started" | "lead_saved" | "customer_message" | "agent_reply" | "staff_reply" | "handoff" | "tool_failed";

export type ActivityEvent = {
  key: string;
  at: string;
  kind: ActivityKind;
  threadId: string;
  /** لا نصّ رسالة في السجل: عدد الأحرف والنموذج والرموز فقط */
  chars: number | null;
  model: string | null;
  tokens: number | null;
  tool: string | null;
};

export const ACTIVITY_KINDS: ActivityKind[] = [
  "started", "customer_message", "agent_reply", "staff_reply", "handoff", "lead_saved", "tool_failed",
];

/**
 * السجل مشتقّ من الجداول القائمة — لا جدول أحداث قبل مرحلة الأساس.
 * نافذتا المصدرين مختلفتان (آخر N رسالة، وآخر N محادثة)، فما هو أقدم من
 * أقدم رسالة محمَّلة يُسقَط حين تكون الرسائل مقتطعة: وإلا ظهر السجل
 * كأن المحادثات بدأت بلا رسائل.
 */
export function buildActivity(messages: MessageRow[], threads: ThreadRow[], limit: number, messagesTruncated = false): ActivityEvent[] {
  const blank = { chars: null, model: null, tokens: null, tool: null };
  const events: ActivityEvent[] = [];

  for (const m of messages) {
    const speaker = speakerOf(m);
    const base = { at: m.created_at, threadId: m.thread_id };
    const tokens = m.tokens_in === null && m.tokens_out === null ? null : (m.tokens_in ?? 0) + (m.tokens_out ?? 0);
    events.push({
      ...base, key: `m:${m.id}`,
      kind: speaker === "customer" ? "customer_message" : speaker === "staff" ? "staff_reply" : "agent_reply",
      chars: m.body.length, model: speaker === "agent" ? m.model : null, tokens: speaker === "agent" ? tokens : null, tool: null,
    });
    toolUses(m.tool_calls).forEach((u, i) => {
      // حفظ الليد الناجح يُؤخذ من المحادثة (handed_off_at) فلا يتكرّر هنا
      if (!u.ok) events.push({ ...base, ...blank, key: `t:${m.id}:${i}`, kind: "tool_failed", tool: u.name });
      else if (u.name === "handoff_to_human") events.push({ ...base, ...blank, key: `t:${m.id}:${i}`, kind: "handoff" });
    });
  }

  for (const t of threads) {
    events.push({ ...blank, key: `s:${t.id}`, at: t.created_at, kind: "started", threadId: t.id });
    if (t.handed_off_at && t.lead_intake_id) {
      events.push({ ...blank, key: `l:${t.id}`, at: t.handed_off_at, kind: "lead_saved", threadId: t.id });
    }
  }

  const floor = messagesTruncated && messages.length
    ? Math.min(...messages.map((m) => ms(m.created_at) ?? Infinity))
    : -Infinity;

  return events
    .filter((e) => (ms(e.at) ?? -Infinity) >= floor)
    .sort((a, b) => (ms(b.at) ?? 0) - (ms(a.at) ?? 0) || a.key.localeCompare(b.key))
    .slice(0, limit);
}

export function parseActivityKind(v: string | string[] | undefined): ActivityKind | null {
  const k = one(v);
  return (ACTIVITY_KINDS as string[]).includes(k) ? (k as ActivityKind) : null;
}

// ===== إعدادات الوكيل =====

export type AgentState = "on" | "off" | "unknown";

export type AgentConfig = {
  state: AgentState;
  /** يعمل ولا يرسل: كل ردّ مسودّة تنتظر موافقة موظف */
  review: boolean;
  model: string | null;
  maxHistory: number | null;
  handoffEmployeeId: string | null;
};

/**
 * كما تقرؤها الدالّة نفسها: الوكيل يتوقّف فقط عند enabled === false، وغياب
 * المفتاح يعني أنه يعمل. وغياب الإعدادات كلّها هنا = «غير معروف» لا «يعمل».
 * المفاتيح غير المعروفة لا تُعرض.
 */
export function parseSettings(rows: SettingRow[]): AgentConfig {
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const str = (k: string) => (typeof m.get(k) === "string" && m.get(k) ? (m.get(k) as string) : null);
  // 252: في وضع الموافقة enabled=false وreview=true معاً — يعمل، ويكتب مسودّات
  const review = m.get("enabled") === false && m.get("review") === true;
  const max = m.has("max_history") ? Number(m.get("max_history")) : NaN;
  return {
    state: rows.length === 0 ? "unknown" : m.get("enabled") === false && !review ? "off" : "on",
    review,
    model: str("model"),
    maxHistory: Number.isFinite(max) ? max : null,
    handoffEmployeeId: str("handoff_employee_id"),
  };
}

export type PageIssue = "no_integration" | "no_instagram";

/** ما ينقص الصفحة لتعمل: بلا تكامل لا يستطيع الوكيل الإرسال أصلاً. */
export function pageIssues(p: PageRow): PageIssue[] {
  const out: PageIssue[] = [];
  if (!p.integration_id) out.push("no_integration");
  if (!p.ig_account_id) out.push("no_instagram");
  return out;
}

/** هل تردّ هذه الصفحة الآن؟ المفتاح العام، ثم تفعيل الصفحة، ثم رمزها. */
export function pageReplying(p: PageRow, state: AgentState): AgentState {
  if (!p.is_active || !p.integration_id) return "off";
  return state;
}

/** حالة الوكيل على صفحةٍ برقمها. صفحةٌ لم تُقرأ تتبع المفتاح العام. */
export function agentStateByPage(pages: PageRow[], state: AgentState): (pageId: string) => AgentState {
  const m = new Map(pages.map((p) => [p.page_id, pageReplying(p, state)]));
  return (id) => m.get(id) ?? state;
}

import { cache } from "react";
import { getCurrentUser, isAdmin } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import {
  INBOX_PAGE_SIZE, THREAD_MESSAGES_LIMIT, likePattern,
  type InboxFilters, type LastMessage, type MessageRow, type PageRow, type SettingRow, type ThreadRow,
} from "@/lib/ai-center";

// ============================================================
// قراءات مركز الذكاء الاصطناعي — select فقط، بجلسة المستخدم.
//
// RLS على جداول الوكيل: can_manage_lead_intake() (المدير ومدير المتابعة
// ومدير التسويق). وبيانات الـCRM المرتبطة (العميل، الليد، المشروع) تحت
// سياساتها هي: ما لا يراه المستخدم يعود غائباً فيُقال «غير متاح».
//
// • لا كتابة ولا rpc في هذا الملف (يحرسه ai-center-readonly.test.ts).
//   الإجراءات في src/app/dashboard/ai/actions.ts وحده.
// • الخطأ يُعاد ولا يُبتلع: «لا بيانات» و«تعذّرت القراءة» شيئان مختلفان.
// • user_ref (معرّف الزبون عند Meta) لا يُطلب: لا حاجة للعرض به.
// ============================================================

const THREAD_COLS =
  "id, platform, page_id, user_name, status, project_id, lead_intake_id, client_id, last_user_msg_at, last_bot_msg_at, handed_off_at, created_at, assigned_employee_id, taken_over_by, closed_at";
// آخر رسالة لكل محادثة في الطلب نفسه (order + limit على الجدول المضمَّن)
const LAST = "last:social_agent_messages(direction, model, body, created_at)";
const LAST_FIRST = { referencedTable: "last", ascending: false } as const;
const LAST_ONE = { referencedTable: "last" } as const;
const MESSAGE_COLS = "id, thread_id, direction, body, tool_calls, model, tokens_in, tokens_out, created_at";
const PAGE_COLS =
  "page_id, ig_account_id, brand_name, persona, project_ids, default_project_id, integration_id, assign_to, is_active, created_at";

export type Read<T> = { data: T; error: string | null };

/** حدّ المحادثات التي تُحسب منها الأرقام. إن زاد العدد عنه تقول الواجهة ذلك. */
export const SUMMARY_LIMIT = 1000;

// cache(): أقسام الصفحة تُبثّ مستقلّةً وتسأل عن الشيء نفسه — يُجلب مرّةً للطلب
export const getPages = cache(async (): Promise<Read<PageRow[]>> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from("social_agent_pages").select(PAGE_COLS).order("created_at");
  return { data: (data ?? []) as PageRow[], error: error?.message ?? null };
});

export const getSettings = cache(async (): Promise<Read<SettingRow[]>> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from("social_agent_settings").select("key, value");
  return { data: (data ?? []) as SettingRow[], error: error?.message ?? null };
});

/** أحدث المحادثات نشأةً مع العدد الكلّي الحقيقي. */
export async function getRecentThreads(limit = SUMMARY_LIMIT): Promise<Read<ThreadRow[]> & { total: number }> {
  const supabase = await createClient();
  const { data, error, count } = await supabase
    .from("social_agent_threads")
    .select(THREAD_COLS, { count: "exact" })
    .order("created_at", { ascending: false })
    .limit(limit);
  return { data: (data ?? []) as ThreadRow[], total: count ?? data?.length ?? 0, error: error?.message ?? null };
}

export async function getInboxThreads(f: InboxFilters): Promise<Read<ThreadRow[]> & { total: number }> {
  const supabase = await createClient();
  let q = supabase.from("social_agent_threads").select(`${THREAD_COLS}, ${LAST}`, { count: "exact" });
  if (f.status) q = q.eq("status", f.status);
  if (f.platform) q = q.eq("platform", f.platform);
  if (f.pageId) q = q.eq("page_id", f.pageId);
  if (f.q) q = q.ilike("user_name", likePattern(f.q));
  const from = (f.page - 1) * INBOX_PAGE_SIZE;
  const { data, error, count } = await q
    .order("last_user_msg_at", { ascending: false, nullsFirst: false })
    .order("id")
    .order("created_at", LAST_FIRST)
    .limit(1, LAST_ONE)
    .range(from, from + INBOX_PAGE_SIZE - 1);
  // صفحةٌ بعد الأخيرة (رابط قديم) ليست عطلاً
  if (error?.code === "PGRST103") return { data: [], total: count ?? 0, error: null };
  const rows = ((data ?? []) as unknown as (ThreadRow & { last: LastMessage[] })[]).map((t) => ({ ...t, last: t.last?.[0] ?? null }));
  return { data: rows, total: count ?? rows.length, error: error?.message ?? null };
}

/** آخر رسالة لمحادثاتٍ بعينها. العدد محدود عند المستدعي: المعرّفات في الرابط. */
export async function getLastMessages(ids: string[]): Promise<Read<Map<string, LastMessage>>> {
  if (ids.length === 0) return { data: new Map(), error: null };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("social_agent_threads")
    .select(`id, ${LAST}`)
    .in("id", ids)
    .order("created_at", LAST_FIRST)
    .limit(1, LAST_ONE);
  const rows = (data ?? []) as unknown as { id: string; last: LastMessage[] }[];
  return { data: new Map(rows.flatMap((r) => (r.last?.[0] ? [[r.id, r.last[0]] as const] : []))), error: error?.message ?? null };
}

export const getThread = cache(async (id: string): Promise<Read<ThreadRow | null>> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from("social_agent_threads").select(THREAD_COLS).eq("id", id).maybeSingle();
  return { data: (data as ThreadRow | null) ?? null, error: error?.message ?? null };
});

/** آخر الرسائل (الأحدث أولاً). truncated = في المحادثة أقدم منها. */
export async function getThreadMessages(threadId: string): Promise<Read<MessageRow[]> & { truncated: boolean }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("social_agent_messages")
    .select(MESSAGE_COLS)
    .eq("thread_id", threadId)
    .order("created_at", { ascending: false })
    .limit(THREAD_MESSAGES_LIMIT + 1);
  const rows = (data ?? []) as MessageRow[];
  return { data: rows.slice(0, THREAD_MESSAGES_LIMIT), truncated: rows.length > THREAD_MESSAGES_LIMIT, error: error?.message ?? null };
}

export async function getRecentMessages(limit: number): Promise<Read<MessageRow[]> & { truncated: boolean }> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("social_agent_messages")
    .select(MESSAGE_COLS)
    .order("created_at", { ascending: false })
    .limit(limit + 1);
  const rows = (data ?? []) as MessageRow[];
  return { data: rows.slice(0, limit), truncated: rows.length > limit, error: error?.message ?? null };
}

export async function getThreadsByIds(ids: string[]): Promise<Read<ThreadRow[]>> {
  if (ids.length === 0) return { data: [], error: null };
  const supabase = await createClient();
  const { data, error } = await supabase.from("social_agent_threads").select(THREAD_COLS).in("id", ids);
  return { data: (data ?? []) as ThreadRow[], error: error?.message ?? null };
}

// ===== بيانات الـCRM المرتبطة =====

export async function getProjectNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter((x): x is string => !!x)));
  if (unique.length === 0) return new Map();
  const supabase = await createClient();
  const { data } = await supabase.from("projects").select("id, name").in("id", unique);
  return new Map((data ?? []).map((p) => [p.id as string, p.name as string]));
}

/** أسماء الموظفين. سياسة employees تُظهرها للإدارة؛ لغيرها يعود الاسم غائباً. */
export async function getEmployeeNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(ids.filter((x): x is string => !!x)));
  if (unique.length === 0) return new Map();
  const supabase = await createClient();
  const { data } = await supabase.from("employees").select("id, full_name").in("id", unique);
  return new Map((data ?? []).map((e) => [e.id as string, e.full_name as string]));
}

/** الموظفون الفعّالون المتاحون لصاحب الجلسة — لقائمة الإسناد */
export async function getActiveEmployees(): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("employees").select("id, full_name").eq("status", "active").order("full_name");
  return (data ?? []).map((e) => ({ id: e.id as string, name: e.full_name as string }));
}

// ===== الوكيل والصلاحية (237) =====

/** سجلّ الوكيل: معرّفه ووضعه. حالته تُقرأ من enabled وreview: هما ما يقرؤه الوكيل فعلاً. */
export async function getAgent(): Promise<{ id: string; mode: string } | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("ai_agents").select("id, mode").eq("code", "social-main").maybeSingle();
  return data ? { id: data.id as string, mode: data.mode as string } : null;
}

/**
 * مرآة has_permission('ai_agents', …): المدير، ثم ما يملكه رمز الدور في
 * role_permissions. القاعدة تفحصه ثانيةً.
 */
const agentActions = cache(async (): Promise<string[]> => {
  if (await isAdmin()) return ["read", "update", "manage"];
  const user = await getCurrentUser();
  if (!user) return [];
  const supabase = await createClient();
  const { data: me } = await supabase.from("profiles").select("role_code").eq("id", user.id).maybeSingle();
  if (!me?.role_code) return [];
  const { data } = await supabase.from("role_permissions").select("actions").eq("role_code", me.role_code).eq("module", "ai_agents").maybeSingle();
  return (data?.actions ?? []) as string[];
});
/** التشغيل والإيقاف، وإضافة الصفحات وتفعيلها */
export const canSwitchAgent = async () => (await agentActions()).includes("update");
/** تغيير وضع الردّ */
export const canManageAgent = async () => (await agentActions()).includes("manage");

// ===== إضافة صفحة (251) =====

/** تكاملات Meta العادية ذات معرّف صفحة. من لا يقرأ التسويق يعود له صفر. */
export async function getPageIntegrations(): Promise<{ id: string; name: string; pageId: string }[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("mkt_integrations").select("id, name, page_ref").eq("provider", "meta").eq("is_candidate", false).not("page_ref", "is", null).order("name");
  return (data ?? []).map((i) => ({ id: i.id as string, name: i.name as string, pageId: String(i.page_ref).trim() }));
}

export async function getActiveProjects(): Promise<{ id: string; name: string }[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("projects").select("id, name").eq("status", "نشط").order("name");
  return (data ?? []).map((p) => ({ id: p.id as string, name: p.name as string }));
}

// ===== المسودّات (252) — قبل تطبيقها يعود الخطأ فلا مسودّات =====

export type Draft = { id: string; thread_id: string; body: string; error: string | null; created_at: string };

export async function getPendingDrafts(limit: number): Promise<Draft[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("ai_replies").select("id, thread_id, body, error, created_at").eq("status", "pending").order("created_at").limit(limit);
  return (data ?? []) as Draft[];
}

export async function getThreadDraft(threadId: string): Promise<Draft | null> {
  const supabase = await createClient();
  const { data } = await supabase.from("ai_replies").select("id, thread_id, body, error, created_at").eq("thread_id", threadId).eq("status", "pending").maybeSingle();
  return (data as Draft | null) ?? null;
}

export type LinkedCrm = {
  client: { id: string; name: string; stage: string | null } | null;
  intake: { id: string; status: string; received_at: string } | null;
};

export async function getLinkedCrm(t: ThreadRow): Promise<LinkedCrm> {
  if (!t.client_id && !t.lead_intake_id) return { client: null, intake: null };
  const supabase = await createClient();
  const [client, intake] = await Promise.all([
    t.client_id
      ? supabase.from("clients").select("id, name, stage").eq("id", t.client_id).maybeSingle()
      : Promise.resolve({ data: null }),
    t.lead_intake_id
      ? supabase.from("crm_lead_intake").select("id, status, received_at").eq("id", t.lead_intake_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  return { client: client.data as LinkedCrm["client"], intake: intake.data as LinkedCrm["intake"] };
}

"use server";

import { revalidatePath } from "next/cache";
import {
  MAX_INSTRUCTIONS, cleanInstructions, describeDbError, isInstagramId, isPageId, isUuid, type ActionError, type ActionResult, type NewPage,
} from "@/lib/ai-center-actions";
import { canManageAgent, canSwitchAgent } from "@/lib/ai-center-server";
import { canManageLeadIntake, getCurrentUser, isAccountActive } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

// ============================================================
// إجراءات مركز الذكاء — الموضع الوحيد في القسم الذي يغيّر شيئاً.
//
// لكلٍّ منها دالّة واحدة من sql/237 و250–252 بجلسة المستخدم، ولا كتابة على
// جدول. إجراءٌ واحد يرسل لزبون: sendReply، بدالّة الحافة social-agent-reply
// التي تحجز الردّ بجلسة الموظف نفسها قبل أن تنادي Meta. يحرس ذلك بالاسم
// src/lib/ai-center-readonly.test.ts.
//
// • إجراء الخادم عنوانٌ يُنادى مباشرةً ولا يمرّ بحارس layout، فالحارس هنا
//   أيضاً. والمنع الحقيقي في القاعدة: كل دالّة تفحص الصلاحية والنطاق.
// • المدخلات من المتصفح: نوعها في TypeScript لا يضمن شيئاً، فتُفحص.
// • النتيجة رمزٌ فقط. الدوالّ تعيد صفّ المحادثة كاملاً ولا يخرج من هنا.
// ============================================================

const no = (error: ActionError): ActionResult => ({ ok: false, error });

async function refusal(...ids: unknown[]): Promise<ActionResult | null> {
  if (!ids.every(isUuid)) return no("bad_input");
  if (!(await getCurrentUser())) return no("signed_out");
  if (!(await isAccountActive()) || !(await canManageLeadIntake())) return no("forbidden");
  return null;
}

type Reply = { data: unknown; error: { code?: string; message?: string } | null };

/** التحديث بعد الفشل أيضاً: سببه غالباً أن غيرك سبقك، فتظهر الحالة الفعلية */
function finish({ data, error }: Reply, applied: (row: Record<string, unknown>) => boolean): ActionResult {
  revalidatePath("/dashboard/ai", "layout");
  if (error) return no(describeDbError(error));
  return applied((data ?? {}) as Record<string, unknown>) ? { ok: true } : no("not_applied");
}

export async function setAgentState(agentId: string, status: "running" | "stopped"): Promise<ActionResult> {
  if (status !== "running" && status !== "stopped") return no("bad_input");
  const refused = await refusal(agentId);
  if (refused) return refused;
  if (!(await canSwitchAgent())) return no("forbidden");
  const supabase = await createClient();
  const reply = await supabase.rpc("ai_agent_set_state", { p_agent: agentId, p_status: status });
  // النجاح هو المفتاح الذي يقرؤه الوكيل، لا حالة السجلّ وحدها. وruntime_enabled مفتاح الإرسال
  // التلقائي: يبقى مطفأً في وضع الموافقة والوكيل يعمل. أمّا «يدوي» فلا يعمل فيه شيء ولو شُغّل.
  return finish(reply, (r) => r.status === status && (status === "stopped"
    ? r.runtime_enabled === false
    : r.runtime_enabled === (r.mode === "autonomous") && (r.mode === "autonomous" || r.mode === "supervised")));
}

export async function setAgentMode(agentId: string, mode: "autonomous" | "supervised"): Promise<ActionResult> {
  if (mode !== "autonomous" && mode !== "supervised") return no("bad_input");
  const refused = await refusal(agentId);
  if (refused) return refused;
  if (!(await canManageAgent())) return no("forbidden");
  const supabase = await createClient();
  return finish(await supabase.rpc("ai_agent_set_mode", { p_agent: agentId, p_mode: mode }), (r) => r.mode === mode);
}

export async function addPage(page: NewPage): Promise<ActionResult> {
  const p = (page ?? {}) as NewPage;
  if (typeof p.brand !== "string" || typeof p.instagramId !== "string" || !isInstagramId(p.instagramId.trim()) || !Array.isArray(p.projectIds)) return no("bad_input");
  const optional = [p.defaultProjectId, p.assignTo].filter((x) => x !== null);
  const refused = await refusal(p.integrationId, ...p.projectIds, ...optional);
  if (refused) return refused;
  if (!(await canSwitchAgent())) return no("forbidden");
  const supabase = await createClient();
  const reply = await supabase.rpc("ai_page_add", {
    p_integration: p.integrationId, p_brand: p.brand.trim(), p_ig: p.instagramId.trim() || null, p_projects: p.projectIds.length ? p.projectIds : null,
    p_default_project: p.defaultProjectId, p_assign_to: p.assignTo,
  });
  return finish(reply, (r) => isPageId(r.page_id));
}

export async function setPageActive(pageId: string, active: boolean): Promise<ActionResult> {
  if (!isPageId(pageId) || typeof active !== "boolean") return no("bad_input");
  const refused = await refusal();
  if (refused) return refused;
  if (!(await canSwitchAgent())) return no("forbidden");
  const supabase = await createClient();
  return finish(await supabase.rpc("ai_page_set_active", { p_page: pageId, p_active: active }), (r) => r.is_active === active);
}

/** seen: النصّ المحفوظ كما رآه المحرّر. إن تغيّر بعده ترفض القاعدة، فلا يُمحى تعديل غيره. */
export async function setPageInstructions(pageId: string, instructions: string, seen: string | null): Promise<ActionResult> {
  if (!isPageId(pageId) || typeof instructions !== "string" || (seen !== null && typeof seen !== "string")) return no("bad_input");
  const text = cleanInstructions(instructions);
  if (text.length > MAX_INSTRUCTIONS) return no("too_long");
  const refused = await refusal();
  if (refused) return refused;
  const supabase = await createClient();
  const reply = await supabase.rpc("ai_page_set_instructions", { p_page: pageId, p_instructions: text, p_expected: seen });
  return finish(reply, (r) => r.page_id === pageId && (r.persona ?? "") === text);
}

export async function takeOverThread(threadId: string): Promise<ActionResult> {
  const refused = await refusal(threadId);
  if (refused) return refused;
  const supabase = await createClient();
  return finish(await supabase.rpc("ai_thread_takeover", { p_thread: threadId }), (r) => r.status === "human");
}

export async function releaseThread(threadId: string): Promise<ActionResult> {
  const refused = await refusal(threadId);
  if (refused) return refused;
  const supabase = await createClient();
  return finish(await supabase.rpc("ai_thread_release", { p_thread: threadId }), (r) => r.status === "bot");
}

export async function assignThread(threadId: string, employeeId: string | null): Promise<ActionResult> {
  const refused = await (employeeId === null ? refusal(threadId) : refusal(threadId, employeeId));
  if (refused) return refused;
  const supabase = await createClient();
  const reply = await supabase.rpc("ai_thread_assign", { p_thread: threadId, p_employee: employeeId });
  return finish(reply, (r) => (r.assigned_employee_id ?? null) === employeeId);
}

export async function closeThread(threadId: string): Promise<ActionResult> {
  const refused = await refusal(threadId);
  if (refused) return refused;
  const supabase = await createClient();
  return finish(await supabase.rpc("ai_thread_close", { p_thread: threadId }), (r) => r.status === "closed");
}

export async function rejectDraft(replyId: string): Promise<ActionResult> {
  const refused = await refusal(replyId);
  if (refused) return refused;
  const supabase = await createClient();
  return finish(await supabase.rpc("ai_draft_reject", { p_reply: replyId }), (r) => r.status === "rejected");
}

/** يصل الزبونَ فعلاً. draftId: مسودّة الوكيل الموافَق عليها؛ null: ردٌّ كتبه الموظف في محادثة بيده. */
export async function sendReply(threadId: string, text: string, draftId: string | null): Promise<ActionResult> {
  const refused = await (draftId === null ? refusal(threadId) : refusal(threadId, draftId));
  if (refused) return refused;
  if (typeof text !== "string" || !text.trim()) return no("bad_input");
  const supabase = await createClient();
  const { data, error } = await supabase.functions.invoke("social-agent-reply", { body: { thread_id: threadId, text: text.trim(), reply_id: draftId } });
  if (error) {
    // الردّ بحالة HTTP = لم تُرسَل. بلا ردّ = لا يُعرف.
    const status = (error as { context?: { status?: number } }).context?.status ?? 0;
    const known = ({ 400: "bad_input", 401: "signed_out", 404: "not_installed" } as Record<number, ActionError>)[status];
    revalidatePath("/dashboard/ai", "layout");
    return no(known ?? "send_unknown");
  }
  return finish({ data, error: data?.ok ? null : data?.error ?? { code: "meta_unknown" } }, (r) => r.ok === true);
}

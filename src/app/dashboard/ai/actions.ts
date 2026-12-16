"use server";

import { revalidatePath } from "next/cache";
import { describeDbError, isUuid, type ActionError, type ActionResult } from "@/lib/ai-center-actions";
import { canSwitchAgent } from "@/lib/ai-center-server";
import { canManageLeadIntake, getCurrentUser, isAccountActive } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

// ============================================================
// إجراءات مركز الذكاء — الموضع الوحيد في القسم الذي يغيّر شيئاً.
//
// خمسة إجراءات، لكلٍّ منها دالّة واحدة من sql/237 بجلسة المستخدم. لا كتابة
// على جدول، ولا اتصال بـMeta، ولا إرسال لزبون. يحرس ذلك بالاسم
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
  // النجاح هو المفتاح الذي يقرؤه الوكيل، لا حالة السجلّ وحدها
  return finish(reply, (r) => r.status === status && r.runtime_enabled === (status === "running"));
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

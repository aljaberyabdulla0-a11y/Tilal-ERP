// ============================================================
// social-agent-reply — sends one reply an employee approved or wrote in the AI Center (sql/252)
//
//   POST { thread_id, text, reply_id? }   with the employee's own session (Authorization: Bearer <user JWT>)
//     reply_id  = a draft written by the Agent (approved, possibly edited)
//     no reply_id = a reply the employee typed, in a conversation they took over
//
// Three steps, so nothing is sent twice and nothing is sent without permission:
//   1) ai_reply_claim   as the employee: permission, scope, Meta's 24-hour window; the reply is reserved
//   2) Meta Send API    with the page token (Vault, service_role only)
//   3) ai_reply_finish  as service_role: sent | refused (Meta said no, nothing arrived) | unknown (connection lost)
//
// Answers 200 with { ok, state } or { ok: false, error: { code, message } } for every expected refusal. The
// customer's Meta id and the page token never appear in an answer.
//
// Deploy: verify_jwt = true. Variables: the automatic ones only.
// ============================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const GRAPH = "https://graph.facebook.com/v21.0";
const SEND_TIMEOUT_MS = 15_000;

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const refuse = (code: string, message: string, status = 200) => answer({ ok: false, error: { code, message } }, status);

type State = "sent" | "refused" | "unknown";

Deno.serve(async (req) => {
  if (req.method !== "POST") return refuse("bad_request", "POST only", 405);
  const authorization = req.headers.get("Authorization") ?? "";
  if (!authorization) return refuse("42501", "يتطلّب تسجيل الدخول.", 401);

  let body: { thread_id?: unknown; text?: unknown; reply_id?: unknown };
  try { body = await req.json(); } catch { return refuse("bad_request", "طلب غير مفهوم", 400); }
  if (typeof body.thread_id !== "string" || typeof body.text !== "string" || (body.reply_id != null && typeof body.reply_id !== "string")) {
    return refuse("bad_request", "طلب غير مفهوم", 400);
  }

  const url = Deno.env.get("SUPABASE_URL")!;
  const options = { auth: { persistSession: false } };
  const asEmployee = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { ...options, global: { headers: { Authorization: authorization } } });
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, options);

  // 1) The database decides; after this the reply is reserved and must be finished
  const { data: claimed, error } = await asEmployee.rpc("ai_reply_claim", {
    p_thread: body.thread_id, p_text: body.text, p_reply: body.reply_id ?? null,
  });
  if (error) return refuse(error.code ?? "", error.message);
  const replyId = String(claimed);

  let state: State = "refused";
  let mid: string | null = null;
  let reason: string | null = null;
  try {
    const { data: reply } = await admin.from("ai_replies").select("thread_id, sent_body").eq("id", replyId).single();
    const r = reply as { thread_id: string; sent_body: string };
    const { data: thread } = await admin.from("social_agent_threads").select("page_id, user_ref").eq("id", r.thread_id).single();
    const t = thread as { page_id: string; user_ref: string };
    const { data: page } = await admin.from("social_agent_pages").select("integration_id").eq("page_id", t.page_id).single();
    const { data: token } = await admin.rpc("mkt_integration_secret", { p_integration: (page as { integration_id: string }).integration_id });
    if (!token) throw new Error("لا رمز محفوظ لهذه الصفحة.");

    // 2) From here a lost connection means «unknown», not «refused»
    const request = JSON.stringify({ recipient: { id: t.user_ref }, messaging_type: "RESPONSE", message: { text: r.sent_body } });
    state = "unknown";
    const res = await fetch(`${GRAPH}/${t.page_id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: request,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    const out = await res.json().catch(() => ({})) as { message_id?: string; error?: { message?: string } };
    if (res.ok) {
      state = "sent";
      mid = out.message_id ?? null;
    } else {
      // 5xx: Meta may have accepted it before failing
      state = res.status >= 500 ? "unknown" : "refused";
      reason = `Meta ${res.status}: ${out.error?.message ?? ""}`.trim();
    }
  } catch (e) {
    reason = e instanceof Error ? e.message : String(e);
  }

  // 3)
  const { error: finishError } = await admin.rpc("ai_reply_finish", { p_reply: replyId, p_state: state, p_mid: mid, p_error: reason });
  if (finishError || state !== "sent") {
    await admin.from("mkt_event_errors").insert({
      source: "social-agent",
      message: (state === "sent" ? `حفظ ردّ مُرسَل: ${finishError?.message}` : `Meta إرسال: ${reason ?? state}`).slice(0, 1000),
      context: { stage: "staff_reply", reply_id: replyId, state },
    });
  }
  // Sent but not recorded: the customer has it, so it must not look like a failure that invites a resend
  return state === "sent" ? answer({ ok: true, state }) : refuse(state === "refused" ? "meta_refused" : "meta_unknown", reason ?? state);
});

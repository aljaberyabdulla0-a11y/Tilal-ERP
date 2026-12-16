// ============================================================
// social-agent — an AI agent that replies to Messenger and Instagram messages on Tilal's pages (Tilal, Lamac, ...)
//
// The path:
//   Meta (Webhook: messages) ──► this function ──► social_agent_threads / social_agent_messages
//                                      │
//                                      ├─► Claude (the page's identity + its knowledge base + the conversation) ──► reply to the customer
//                                      │
//                                      └─► tool save_lead ──► crm_lead_intake (provider 'social_agent') ──► intake_lead()
//                                                               normalisation + duplicates + distribution (social media ← Malak) + notification
//
// No new path to clients: the same gateway as meta-leads.
//
// Rules:
//   • A page not registered in social_agent_pages (or inactive) gets no reply.
//   • status = 'human' on the conversation ⇒ the Agent goes quiet. It switches automatically when an employee replies from the page inbox
//     (an echo message without app_id), or when the Agent itself hands over (handoff_to_human).
//   • Instagram echoes of the Agent's own replies arrive without app_id too: an echo whose text matches a recent
//     Agent reply in the same thread is ignored (it is not an employee taking over).
//   • The Agent answers only from the project knowledge bank (agent_project_knowledge, sql/247; social_agent_kb
//     until 247 is applied). What isn't there ⇒ it says the team will clarify and asks for the number.
//   • Approval mode (sql/252, settings.review): the reply is saved as a draft (ai_draft_save) and social-agent-reply
//     sends it after an employee approves. save_lead and handoff_to_human still run at once.
//   • Claude takes seconds. The stop switch, the mode, the page and the conversation are read again right before
//     sending or saving a draft (replyGate): stopped meanwhile ⇒ nothing; switched to approval ⇒ a draft.
//   • Messenger and Instagram show Markdown marks as they are, so plainText removes them from every reply.
//   • The customer sends several messages in a row: we wait a few seconds; if a newer message arrives, its call is the one that replies.
//   • Meta resends events: external_mid is unique so the message isn't processed twice.
//   • Errors don't stop the response (200 always after the signature) — they're logged in mkt_event_errors source 'social-agent'.
//
// Variables: META_APP_SECRET, META_VERIFY_TOKEN, ANTHROPIC_API_KEY + the automatic ones.
// Deploy:    verify_jwt = false (Meta doesn't send a JWT; the signature is X-Hub-Signature-256).
// Meta link: https://edgblrqkushnznhmuxln.supabase.co/functions/v1/social-agent
//            Messenger fields: messages, messaging_postbacks · Instagram: messages
// ============================================================
//
// Lead Ads (this branch): the same callback also receives entry[].changes[field=leadgen]. Those are
// written to crm_lead_intake («بانتظار الجلب», provider 'meta') before the 200 — 503 if that write fails
// — and forwarded to meta-leads, which fetches and converts them (and retries them every 15 minutes).
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { extractLeadgen, queuedLeadRow, type LeadChange } from "../_shared/leadgen.ts";

const GRAPH = "https://graph.facebook.com/v21.0";
const ANTHROPIC = "https://api.anthropic.com/v1/messages";
const ROUTE_TIMEOUT_MS = 25_000;
const DEBOUNCE_MS = 4000;
const ECHO_WAIT_MS = 5000;
const MAX_TOOL_ROUNDS = 4;

type Platform = "messenger" | "instagram";
type Page = {
  page_id: string; ig_account_id: string | null; brand_name: string; persona: string | null;
  project_ids: string[] | null; default_project_id: string | null; integration_id: string | null;
  assign_to: string | null; is_active: boolean;
};
type Thread = {
  id: string; platform: Platform; page_id: string; user_ref: string; user_name: string | null;
  status: "bot" | "human" | "closed"; project_id: string | null; lead_intake_id: string | null; client_id: string | null;
};
type MetaMessaging = {
  sender?: { id?: string }; recipient?: { id?: string }; timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; app_id?: number; attachments?: { type?: string }[]; quick_reply?: { payload?: string } };
  postback?: { mid?: string; title?: string; payload?: string };
};
type ContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
type Msg = { role: "user" | "assistant"; content: string | ContentBlock[] };

// deno-lint-ignore no-explicit-any
declare const EdgeRuntime: { waitUntil(p: Promise<any>): void } | undefined;

// ============================================================ entry
Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe"
      && Deno.env.get("META_VERIFY_TOKEN")
      && url.searchParams.get("hub.verify_token") === Deno.env.get("META_VERIFY_TOKEN");
    return ok ? new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 }) : new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("POST only", { status: 405 });

  const raw = await req.text();
  const secret = Deno.env.get("META_APP_SECRET");
  if (!secret || !(await validSignature(raw, req.headers.get("x-hub-signature-256"), secret))) {
    return new Response("invalid signature", { status: 401 });
  }

  let body: {
    object?: string;
    entry?: { id?: string; messaging?: MetaMessaging[]; changes?: { field?: string; value?: LeadChange }[] }[];
  };
  try { body = JSON.parse(raw); } catch { return new Response("ok", { status: 200 }); }

  const platform: Platform | null = body.object === "page" ? "messenger" : body.object === "instagram" ? "instagram" : null;
  if (!platform) return new Response("ok", { status: 200 });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  // Lead Ads (entry[].changes[field=leadgen]) — this URL is the Page callback, so form leads arrive here
  // too. Each one is written to the durable queue (crm_lead_intake «بانتظار الجلب») BEFORE Meta gets its
  // answer; if that write fails Meta gets 503 and redelivers. A lead is never treated as a message.
  const leads = extractLeadgen(body);
  let leadsStored = true;
  if (leads.length) {
    try {
      await queueLeads(admin, leads);
    } catch (e) {
      leadsStored = false;
      await logError(admin, `حفظ ليد النموذج: ${e instanceof Error ? e.message : String(e)}`, {
        stage: "leadgen_store", leadgen_ids: leads.map((l) => l.leadgen_id),
      }).catch(() => {});
    }
  }

  // Meta wants a fast response; Claude's work goes on after the response
  const work = (async () => {
    for (const entry of body.entry ?? []) {
      for (const ev of entry.messaging ?? []) {
        try {
          await handleEvent(admin, platform, String(entry.id ?? ""), ev);
        } catch (e) {
          await logError(admin, e instanceof Error ? e.message : String(e), { platform, entry: entry.id, mid: ev.message?.mid });
        }
      }
    }
  })();
  // The stored leads are handed to meta-leads now (fetch from Graph + convert). Independent of the
  // message work above so neither waits for the other; a failure only delays the lead to the next
  // meta-leads-retry run, which picks up every queued row.
  const route = leads.length && leadsStored
    ? routeLeads(admin, raw, req.headers.get("x-hub-signature-256") ?? "", leads)
    : Promise.resolve();
  if (typeof EdgeRuntime !== "undefined") {
    EdgeRuntime.waitUntil(work);
    EdgeRuntime.waitUntil(route);
  } else {
    await Promise.all([work, route]);
  }

  // 503 ⇒ Meta redelivers the whole batch. Messages in it are not handled twice (external_mid is unique).
  return leadsStored ? new Response("ok", { status: 200 }) : new Response("lead not stored", { status: 503 });
});

// ============================================================ Lead Ads (leadgen)
async function queueLeads(admin: SupabaseClient, leads: LeadChange[]) {
  for (const v of leads) {
    // ignoreDuplicates: a redelivered event, or one meta-leads / the sweep already wrote, is a no-op
    const { error } = await admin.from("crm_lead_intake")
      .upsert(queuedLeadRow(v, "social-agent"), { onConflict: "provider,external_id", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
}

// Forward the original body with Meta's own signature: meta-leads verifies it with the same
// META_APP_SECRET, so no new secret is needed. meta-leads finds the queued row and processes it.
async function routeLeads(admin: SupabaseClient, raw: string, signature: string, leads: LeadChange[]) {
  const context = { stage: "leadgen_route", leadgen_ids: leads.map((l) => l.leadgen_id) };
  try {
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/meta-leads`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-signature-256": signature },
      body: raw,
      signal: AbortSignal.timeout(ROUTE_TIMEOUT_MS),
    });
    if (!res.ok) {
      await logError(admin, `توجيه ليد النموذج إلى meta-leads: ${res.status} — يبقى في الطابور لإعادة المحاولة`, context);
    }
  } catch (e) {
    await logError(admin, `توجيه ليد النموذج إلى meta-leads: ${e instanceof Error ? e.message : String(e)} — يبقى في الطابور لإعادة المحاولة`, context);
  }
}

// ============================================================ one event
async function handleEvent(admin: SupabaseClient, platform: Platform, entryId: string, ev: MetaMessaging) {
  const page = await findPage(admin, platform, entryId);
  if (!page || !page.is_active) return;

  const msg = ev.message;
  const isEcho = !!msg?.is_echo;
  // In an echo the sender is the page and the recipient is the customer
  const userRef = String((isEcho ? ev.recipient?.id : ev.sender?.id) ?? "");
  if (!userRef) return;

  // An employee replied by hand from the page inbox (an echo without app_id) ⇒ the conversation becomes theirs and the Agent goes quiet
  if (isEcho) {
    if (!msg?.app_id) {
      const thread = await upsertThread(admin, platform, page.page_id, userRef);
      // Instagram echoes of the Agent's own replies carry no app_id either — don't treat them as an employee
      if (await isOwnReply(admin, thread.id, msg?.text ?? "")) return;
      if (thread.status === "bot") {
        await admin.from("social_agent_threads").update({ status: "human" }).eq("id", thread.id);
      }
      if (msg?.mid) {
        await admin.from("social_agent_messages")
          .upsert({ thread_id: thread.id, direction: "out", external_mid: msg.mid, body: msg.text ?? "[رد موظف]", model: "human" },
                  { onConflict: "external_mid", ignoreDuplicates: true });
      }
    }
    return;
  }

  const mid = msg?.mid ?? ev.postback?.mid ?? null;
  const text = msg?.text ?? msg?.quick_reply?.payload ?? ev.postback?.title ?? describeAttachments(msg?.attachments);
  if (!text) return;

  const thread = await upsertThread(admin, platform, page.page_id, userRef);

  // The message once only (Meta resends)
  const { data: inserted, error } = await admin.from("social_agent_messages")
    .insert({ thread_id: thread.id, direction: "in", external_mid: mid, body: text })
    .select("id").maybeSingle();
  if (error) {
    if (error.code === "23505") return;
    throw new Error(`حفظ الرسالة: ${error.message}`);
  }
  await admin.from("social_agent_threads").update({ last_user_msg_at: new Date().toISOString() }).eq("id", thread.id);

  if (thread.status !== "bot") return;
  const settings = await loadSettings(admin);
  // sql/252: review = write a draft for an employee to approve, send nothing. enabled is kept false with it, so an
  // older version of this function (which does not know review) stays silent instead of sending unapproved replies.
  const review = settings.enabled === false && settings.review === true;
  if (settings.enabled === false && !review) return;

  // Debounce: if a newer message arrives in the meantime, its call replies to everything
  await sleep(DEBOUNCE_MS);
  const { data: latest } = await admin.from("social_agent_messages")
    .select("id").eq("thread_id", thread.id).eq("direction", "in")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if ((latest as { id: string } | null)?.id !== (inserted as { id: string } | null)?.id) return;

  // The thread may have become human during the wait
  const { data: fresh } = await admin.from("social_agent_threads").select("*").eq("id", thread.id).single();
  if ((fresh as Thread).status !== "bot") return;

  if (!thread.user_name) {
    const name = await fetchProfileName(admin, page, platform, userRef);
    if (name) {
      await admin.from("social_agent_threads").update({ user_name: name }).eq("id", thread.id);
      (fresh as Thread).user_name = name;
    }
  }

  await respond(admin, page, fresh as Thread, settings, review);
}

// An echo is ours if its text is part of an Agent reply saved in this thread in the last few minutes.
// The echo can arrive before the reply row is saved, so wait a little first.
async function isOwnReply(admin: SupabaseClient, threadId: string, text: string): Promise<boolean> {
  const t = text.trim();
  if (!t) return false;
  await sleep(ECHO_WAIT_MS);
  const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const { data } = await admin.from("social_agent_messages").select("body, model")
    .eq("thread_id", threadId).eq("direction", "out").gte("created_at", since)
    .order("created_at", { ascending: false }).limit(10);
  return ((data ?? []) as { body: string; model: string | null }[])
    .some((r) => r.model !== "human" && (r.body ?? "").includes(t));
}

// ============================================================ Claude
async function respond(admin: SupabaseClient, page: Page, thread: Thread, settings: Record<string, unknown>, review = false) {
  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY غير مضبوط");

  const projects = await loadProjects(admin, page);
  const system = await buildSystemPrompt(admin, page, thread, projects);
  const history = await loadHistory(admin, thread.id, Number(settings.max_history ?? 20));
  const model = String(settings.model ?? "claude-sonnet-5-5");

  const messages: Msg[] = history.messages;
  const toolLog: unknown[] = [];
  let tokensIn = 0, tokensOut = 0;
  let reply = "";

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const res = await fetch(ANTHROPIC, {
      method: "POST",
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 800, system, tools: TOOLS(projects), messages }),
    });
    const out = await res.json() as {
      content?: ContentBlock[]; stop_reason?: string; usage?: { input_tokens?: number; output_tokens?: number };
      error?: { message?: string };
    };
    if (!res.ok) throw new Error(`Claude ${res.status}: ${out.error?.message ?? "خطأ"}`);
    tokensIn += out.usage?.input_tokens ?? 0;
    tokensOut += out.usage?.output_tokens ?? 0;

    const content = out.content ?? [];
    reply = content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n").trim();
    const calls = content.filter((b) => b.type === "tool_use") as Extract<ContentBlock, { type: "tool_use" }>[];
    if (out.stop_reason !== "tool_use" || calls.length === 0) break;

    messages.push({ role: "assistant", content });
    const results: ContentBlock[] = [];
    for (const call of calls) {
      const r = await runTool(admin, page, thread, projects, call.name, call.input, settings);
      toolLog.push({ name: call.name, input: call.input, result: r.content, error: r.is_error ?? false });
      results.push({ type: "tool_result", tool_use_id: call.id, content: r.content, ...(r.is_error ? { is_error: true } : {}) });
    }
    messages.push({ role: "user", content: results });
  }

  // NO_REPLY, empty, or the same text the page sent last (re-read now: a reply may have been saved while
  // Claude was working) ⇒ nothing is sent and nothing is stored. Tool effects (save_lead…) are kept.
  const { data: latestOut } = await admin.from("social_agent_messages").select("body")
    .eq("thread_id", thread.id).eq("direction", "out").order("created_at", { ascending: false }).limit(1).maybeSingle();
  const text = finalReply(reply, (latestOut as { body: string } | null)?.body ?? history.lastOut);
  if (!text) return;
  reply = text;
  // The slow steps come first (the page token is cached by this call), so the check is the last thing before Meta
  if (!review) await pageToken(admin, page);
  const gate = await replyGate(admin, page, thread, review);
  if (gate === "none") return;
  if (gate === "draft") {
    const { error } = await admin.rpc("ai_draft_save", {
      p_thread: thread.id, p_body: reply, p_model: model,
      p_tools: toolLog.length ? toolLog : null, p_tokens_in: tokensIn, p_tokens_out: tokensOut,
    });
    if (error) throw new Error(`حفظ المسودّة: ${error.message}`);
    return;
  }
  await sendText(admin, page, thread, reply);
  await admin.from("social_agent_messages").insert({
    thread_id: thread.id, direction: "out", body: reply, model,
    tool_calls: toolLog.length ? toolLog : null, tokens_in: tokensIn, tokens_out: tokensOut,
  });
  await admin.from("social_agent_threads").update({ last_bot_msg_at: new Date().toISOString() }).eq("id", thread.id);
}

/**
 * What may happen to a finished reply NOW; `review` is the mode when the customer wrote. A reply that began as a
 * draft stays a draft even if the Agent was switched to automatic meanwhile. A failed read throws: the caller logs
 * it and nothing is sent — an unknown state is never read as «running».
 */
async function replyGate(admin: SupabaseClient, page: Page, thread: Thread, review: boolean): Promise<"send" | "draft" | "none"> {
  const [settings, current, pageNow] = await Promise.all([
    admin.from("social_agent_settings").select("key, value").in("key", ["enabled", "review"]),
    admin.from("social_agent_threads").select("status, taken_over_by").eq("id", thread.id).single(),
    admin.from("social_agent_pages").select("is_active").eq("page_id", page.page_id).single(),
  ]);
  const error = settings.error ?? current.error ?? pageNow.error;
  if (error) throw new Error(`الفحص قبل الإرسال: ${error.message} — لم يُرسَل الردّ`);
  if (!(pageNow.data as { is_active: boolean }).is_active) return "none";

  // «human» is fine only when this very reply handed the conversation over: it carries the handoff sentence
  const t = current.data as { status: Thread["status"]; taken_over_by: string | null };
  const handedOver = thread.status === "human" && t.status === "human" && !t.taken_over_by;
  if (t.status !== "bot" && !handedOver) return "none";

  const value = new Map((settings.data as { key: string; value: unknown }[]).map((r) => [r.key, r.value]));
  if (value.get("enabled") === false) return value.get("review") === true ? "draft" : "none";
  return review ? "draft" : "send";
}

type ProjectRef = { id: string; name: string };

type KbRow = { project_id: string | null; topic: string; content: string };

// The page's knowledge (sql/247): the project knowledge bank — entries written for the agent (not the internal
// ones), plus approved payment plans and a unit summary read live from the ERP. Same scope as before: a page
// restricted to projects gets those projects only; an unrestricted page also gets the general company entries.
// The function does not exist until 247 is applied, and any error falls back to social_agent_kb (the v6 source),
// so this version can be deployed before or after the migration.
export async function loadKnowledge(admin: SupabaseClient, page: Page): Promise<{ rows: KbRow[]; source: "247" | "kb" }> {
  const { data, error } = await admin.rpc("agent_project_knowledge", {
    p_project_ids: page.project_ids?.length ? page.project_ids : null,
  });
  if (!error && Array.isArray(data)) return { rows: data as KbRow[], source: "247" };

  // General entries (project_id null) are for a page not restricted to projects (Tilal)
  let q = admin.from("social_agent_kb").select("project_id, topic, content").eq("is_active", true);
  q = page.project_ids?.length ? q.in("project_id", page.project_ids) : q;
  const { data: kb } = await q.order("topic");
  return { rows: (kb ?? []) as KbRow[], source: "kb" };
}

async function buildSystemPrompt(admin: SupabaseClient, page: Page, thread: Thread, projects: ProjectRef[]): Promise<string> {
  const { rows: kb, source } = await loadKnowledge(admin, page);
  const name = new Map(projects.map((p) => [p.id, p.name]));
  const groups = new Map<string, string[]>();
  for (const row of kb) {
    const key = row.project_id ? (name.get(row.project_id) ?? "مشروع") : "عن الشركة";
    if (row.project_id && !name.has(row.project_id)) continue;   // a project outside the page's scope
    groups.set(key, [...(groups.get(key) ?? []), `• ${row.topic}: ${row.content}`]);
  }
  const knowledge = [...groups].map(([k, v]) => `## ${k}\n${v.join("\n")}`).join("\n\n") || "(لا توجد معلومات مسجّلة بعد)";

  const leadState = thread.lead_intake_id
    ? "رقم هذا الزبون محفوظ مسبقاً وتم تحويله لفريق المبيعات. لا تطلب الرقم مرة ثانية؛ جاوب أسئلته وطمّنه أن الفريق راح يتواصل."
    : "لم نأخذ رقم هذا الزبون بعد.";

  return `أنت موظف خدمة عملاء على صفحة «${page.brand_name}» في ${thread.platform === "instagram" ? "إنستغرام" : "فيسبوك ماسنجر"}.
${thread.user_name ? `اسم الزبون في حسابه: ${thread.user_name}.` : ""}

# الهدف
1. ترحّب بالزبون وتجاوب على أسئلته عن ${projects.length === 1 ? `مشروع ${projects[0].name}` : "المشاريع"} من المعلومات أدناه فقط.
2. تفهم شنو يدوّر عليه: نوع الوحدة، المساحة، الميزانية، كاش أو أقساط، ومتى ناوي يشتري.
3. تاخذ اسمه ورقم موبايله (عراقي) بطريقة طبيعية — مثلاً «حتى المختص يتصل بيك ويفصّلك كل شي» — وتحفظه بأداة save_lead.

# الأسلوب
- لهجة عراقية بغدادية مهذبة وقريبة. رسائل قصيرة (سطرين إلى أربعة). سؤال واحد بكل رسالة.
- إذا كتب الزبون بالإنكليزي أو بلهجة ثانية، جاوبه بنفس لغته.
- بلا مبالغة وبلا وعود. إيموجي قليل جداً.

# حدود لا تتجاوزها
- لا تذكر أي سعر أو مساحة أو خطة دفع أو موعد تسليم غير مكتوب حرفياً بالمعلومات أدناه. إذا ما موجود: «هذي التفاصيل يوضحها لك المختص» واطلب الرقم.
- لا تثبّت حجز، ولا تعطي خصم، ولا تتفاوض على السعر.
${source === "247" ? "- ما عنوانه «(من النظام)» محدّث تلقائياً من بيانات الشركة: إذا تعارض مع معلومة مكتوبة فاعتمد «(من النظام)».\n" : ""}- تكلم فقط عن ${projects.length ? projects.map((p) => p.name).join("، ") : "مشاريع الشركة"}. أي موضوع خارج العقار والصفحة اعتذر عنه بلطف.
- إذا الزبون طلب يحچي ويه موظف، أو عنده شكوى، أو زعلان، أو سؤاله يحتاج إنسان: استخدم handoff_to_human.
- لا تقول إنك ذكاء اصطناعي إلا إذا سألك مباشرة؛ إذا سأل جاوب بصدق إنك مساعد آلي للصفحة وإن الموظفين يتابعون.
- لا تطلب أي معلومات حساسة غير الاسم والرقم.

# حالة الزبون
${leadState}

${page.persona ? `# تعليمات خاصة بهذه الصفحة\n${page.persona}\n` : ""}
# المعلومات المعتمدة
${knowledge}`;
}

function TOOLS(projects: ProjectRef[]) {
  return [
    {
      name: "save_lead",
      description: "يحفظ الزبون ويحوّله لفريق المبيعات. استخدمه حالما يعطيك الزبون رقم موبايله. بعد النجاح أخبر الزبون أن المختص راح يتواصل وياه.",
      input_schema: {
        type: "object",
        properties: {
          name: { type: "string", description: "اسم الزبون كما ذكره، أو اسم حسابه إن لم يذكر" },
          phone: { type: "string", description: "رقم الموبايل كما كتبه الزبون" },
          project: projects.length
            ? { type: "string", enum: projects.map((p) => p.name), description: "المشروع الذي يسأل عنه" }
            : { type: "string", description: "المشروع الذي يسأل عنه" },
          summary: { type: "string", description: "ملخص قصير لما يريده: نوع الوحدة، المساحة، الميزانية، طريقة الدفع، التوقيت، أفضل وقت للاتصال" },
        },
        required: ["phone", "summary"],
      },
    },
    {
      name: "handoff_to_human",
      description: "يحوّل المحادثة لموظف ويوقف ردودك الآلية فيها. لطلب موظف صراحة، أو شكوى، أو موضوع يحتاج إنسان.",
      input_schema: {
        type: "object",
        properties: { reason: { type: "string", description: "سبب التحويل بجملة" } },
        required: ["reason"],
      },
    },
  ];
}

async function runTool(
  admin: SupabaseClient, page: Page, thread: Thread, projects: ProjectRef[],
  name: string, input: Record<string, unknown>, settings: Record<string, unknown>,
): Promise<{ content: string; is_error?: boolean }> {
  if (name === "save_lead") {
    const phoneRaw = toLatinDigits(String(input.phone ?? ""));
    const { data: key } = await admin.rpc("normalize_iraqi_phone", { p: phoneRaw });
    if (!key) return { content: "الرقم غير صالح كرقم موبايل عراقي. اطلب من الزبون يتأكد منه (مثال: 07701234567).", is_error: true };

    const project = projects.find((p) => p.name === input.project)
      ?? projects.find((p) => p.id === page.default_project_id)
      ?? (projects.length === 1 ? projects[0] : null);
    const summary = String(input.summary ?? "").slice(0, 1500);
    const transcript = await recentTranscript(admin, thread.id);

    const { data: intake, error } = await admin.from("crm_lead_intake").insert({
      provider: "social_agent",
      external_id: `${thread.id}:${key}`,      // one lead per (conversation, number)
      name: String(input.name ?? thread.user_name ?? "").trim() || null,
      phone: phoneRaw,
      channel: thread.platform,
      source_ref: "سوشيل ميديا",
      medium: "dm",
      project_id: project?.id ?? null,
      assign_to: page.assign_to,
      message: `من ${page.brand_name} — ${thread.platform === "instagram" ? "إنستغرام" : "ماسنجر"}\n${summary}\n\n— آخر المحادثة —\n${transcript}`,
      raw: {
        utm: { utm_source: thread.platform, utm_medium: "dm" },
        agent: { thread_id: thread.id, page_id: page.page_id, user_ref: thread.user_ref, summary },
      },
    }).select("id").single();

    if (error) {
      if (error.code === "23505") return { content: "هذا الرقم محفوظ مسبقاً من هذه المحادثة وتم تحويله. طمّن الزبون أن الفريق راح يتواصل." };
      throw new Error(`حفظ الليد: ${error.message}`);
    }
    const intakeId = (intake as { id: string }).id;
    const { data: clientId, error: e2 } = await admin.rpc("intake_lead", { p_intake_id: intakeId });
    if (e2) await logError(admin, `تحويل الليد: ${e2.message}`, { intake: intakeId });

    await admin.from("social_agent_threads").update({
      lead_intake_id: intakeId, client_id: clientId ?? null, project_id: project?.id ?? thread.project_id,
      handed_off_at: new Date().toISOString(),
    }).eq("id", thread.id);
    thread.lead_intake_id = intakeId;

    return { content: "تم الحفظ والتحويل لفريق المبيعات. أخبر الزبون باختصار أن المختص راح يتواصل وياه قريباً، واسأله إذا عنده سؤال ثاني." };
  }

  if (name === "handoff_to_human") {
    await admin.from("social_agent_threads").update({ status: "human" }).eq("id", thread.id);
    thread.status = "human";
    await notifyHandoff(admin, page, thread, String(input.reason ?? ""), settings);
    return { content: "تم التحويل لموظف. قل للزبون بجملة وحدة إن زميلك راح يكمل وياه هنا بأقرب وقت. لا تكمل المحادثة بعدها." };
  }

  return { content: `أداة غير معروفة: ${name}`, is_error: true };
}

// ============================================================ Meta
async function sendText(admin: SupabaseClient, page: Page, thread: Thread, text: string) {
  const token = await pageToken(admin, page);
  const limit = thread.platform === "instagram" ? 1000 : 2000;
  for (const part of splitText(text, limit)) {
    const res = await fetch(`${GRAPH}/${page.page_id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: { id: thread.user_ref }, messaging_type: "RESPONSE", message: { text: part } }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({})) as { error?: { message?: string } };
      throw new Error(`Meta إرسال ${res.status}: ${err.error?.message ?? ""}`);
    }
  }
}

async function fetchProfileName(admin: SupabaseClient, page: Page, platform: Platform, userRef: string): Promise<string | null> {
  try {
    const token = await pageToken(admin, page);
    const fields = platform === "instagram" ? "name,username" : "first_name,last_name";
    const res = await fetch(`${GRAPH}/${userRef}?fields=${fields}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const p = await res.json() as { name?: string; username?: string; first_name?: string; last_name?: string };
    return (p.name || [p.first_name, p.last_name].filter(Boolean).join(" ") || p.username || "").trim() || null;
  } catch { return null; }
}

const tokenCache = new Map<string, string>();
async function pageToken(admin: SupabaseClient, page: Page): Promise<string> {
  if (!page.integration_id) throw new Error(`الصفحة ${page.brand_name} بلا تكامل — اربطها برمز الصفحة`);
  const cached = tokenCache.get(page.integration_id);
  if (cached) return cached;
  const { data } = await admin.rpc("mkt_integration_secret", { p_integration: page.integration_id });
  if (!data) throw new Error(`تكامل ${page.brand_name} بلا رمز صفحة`);
  tokenCache.set(page.integration_id, String(data));
  return String(data);
}

// ============================================================ data
async function findPage(admin: SupabaseClient, platform: Platform, entryId: string): Promise<Page | null> {
  const col = platform === "instagram" ? "ig_account_id" : "page_id";
  const { data } = await admin.from("social_agent_pages").select("*").eq(col, entryId).maybeSingle();
  return (data as Page | null) ?? null;
}

async function upsertThread(admin: SupabaseClient, platform: Platform, pageId: string, userRef: string): Promise<Thread> {
  await admin.from("social_agent_threads")
    .upsert({ platform, page_id: pageId, user_ref: userRef }, { onConflict: "platform,page_id,user_ref", ignoreDuplicates: true });
  const { data, error } = await admin.from("social_agent_threads").select("*")
    .eq("platform", platform).eq("page_id", pageId).eq("user_ref", userRef).single();
  if (error) throw new Error(`المحادثة: ${error.message}`);
  return data as Thread;
}

async function loadSettings(admin: SupabaseClient): Promise<Record<string, unknown>> {
  const { data } = await admin.from("social_agent_settings").select("key, value");
  return Object.fromEntries(((data ?? []) as { key: string; value: unknown }[]).map((r) => [r.key, r.value]));
}

async function loadProjects(admin: SupabaseClient, page: Page): Promise<ProjectRef[]> {
  let q = admin.from("projects").select("id, name").eq("status", "نشط");
  if (page.project_ids?.length) q = q.in("id", page.project_ids);
  const { data } = await q.order("name");
  return (data ?? []) as ProjectRef[];
}

// ------------------------------------------------------------ conversation history
// Every message of the window, in its real order (created_at) — nothing moved, nothing dropped.
// The model refuses a conversation that ends with an assistant turn ("does not support assistant
// message prefill"). That happens when page replies are saved after the customer's last message: the
// Agent's answer to an earlier message landing after a newer one (seen on production 2026-12-06), or an
// employee's reply. Those replies stay where they are, and a final user-role NOTE — marked as coming
// from the system, not the customer — asks the model to answer what is still open or write NO_REPLY.
// Window starting with page replies (older messages cut off) ⇒ a leading note instead of dropping them.
// Employee replies (model = 'human') are labelled so the model never takes them for its own words.
export const NO_REPLY = "NO_REPLY";
export const STAFF_LABEL = "[ردّ موظف من الصفحة] ";
export const HISTORY_START_NOTE = "[ملاحظة من النظام — ليست رسالة من الزبون] هذا جزء من المحادثة؛ الرسائل الأقدم غير معروضة.";
export const PENDING_NOTE =
  "[ملاحظة من النظام — ليست رسالة من الزبون] الرسائل أعلاه بترتيبها الزمني الحقيقي. آخرها ردود من الصفحة " +
  "(منك أو من موظف) جاءت بعد آخر رسالة للزبون. إذا بقي في رسائل الزبون سؤال أو طلب لم يُجَب عنه، فاكتب الآن ردّك عليه " +
  `فقط دون تكرار ما قيل. وإذا لم يبقَ شيء يحتاج رداً، فاكتب ${NO_REPLY} وحدها.`;

type HistoryRow = { direction: "in" | "out"; body: string; model: string | null };

export function buildHistory(rows: HistoryRow[]): Msg[] {
  const msgs: Msg[] = [];
  const push = (role: Msg["role"], text: string) => {
    const last = msgs[msgs.length - 1];
    // Consecutive messages of one side are joined (order kept) — the API wants user/assistant turns
    if (last && last.role === role) last.content = `${last.content}\n${text}`;
    else msgs.push({ role, content: text });
  };
  if (rows.length && rows[0].direction === "out") push("user", HISTORY_START_NOTE);
  for (const r of rows) {
    if (r.direction === "in") push("user", r.body);
    else push("assistant", r.model === "human" ? `${STAFF_LABEL}${r.body}` : r.body);
  }
  if (msgs.length && msgs[msgs.length - 1].role === "assistant") push("user", PENDING_NOTE);
  return msgs;
}

async function loadHistory(admin: SupabaseClient, threadId: string, max: number): Promise<{ messages: Msg[]; lastOut: string | null }> {
  const { data } = await admin.from("social_agent_messages").select("direction, body, model")
    .eq("thread_id", threadId).order("created_at", { ascending: false }).limit(max);
  const rows = ((data ?? []) as HistoryRow[]).reverse();
  const lastOut = [...rows].reverse().find((r) => r.direction === "out")?.body ?? null;
  return { messages: buildHistory(rows), lastOut };
}

/** What may be sent to the customer: null for NO_REPLY, an empty reply, or a repeat of the page's last message. */
export function finalReply(reply: string, lastOut: string | null): string | null {
  if (reply.includes(NO_REPLY)) return null;
  const text = plainText(reply.startsWith(STAFF_LABEL) ? reply.slice(STAFF_LABEL.length) : reply);
  if (!text) return null;
  if (lastOut && text === plainText(lastOut)) return null;
  return text;
}

/**
 * Markdown as plain text. Only marks that are clearly formatting are removed: a hashtag, a multiplication (2*3),
 * a masked number (0770***123), a footnote star and an underscore inside a name or a link stay as written.
 */
export function plainText(markdown: string): string {
  return markdown.replace(/\r\n?/g, "\n")
    .replace(/^[ \t]*```.*$/gm, "").replace(/`([^`\n]+)`/g, "$1")
    .replace(/!?\[([^\]\n]*)\]\((https?:[^\s)]+)\)/g, (_, label: string, url: string) => !label.trim() || label.trim() === url ? url : `${label.trim()}: ${url}`)
    .replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, "")        // a horizontal rule
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replace(/^[ \t]*>[ \t]+(?!\d)/gm, "")
    .replace(/^([ \t]*)[*+][ \t]+/gm, "$1- ")
    .replace(/(?<![\d*])\*{2,}|\*{2,}(?![\d*])/g, "")             // bold, also when its pair is missing
    .replace(/(?<![\p{L}\p{N}*=/?&])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\p{L}\p{N}*])/gu, "$1")
    .replace(/(?<![\p{L}\p{N}_/@])__(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])/gu, "$1")
    .replace(/~~(?=\S)([^\n]*?\S)~~/g, "$1")
    .replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

async function recentTranscript(admin: SupabaseClient, threadId: string): Promise<string> {
  const { data } = await admin.from("social_agent_messages").select("direction, body")
    .eq("thread_id", threadId).order("created_at", { ascending: false }).limit(10);
  return ((data ?? []) as { direction: string; body: string }[]).reverse()
    .map((m) => `${m.direction === "in" ? "الزبون" : "الصفحة"}: ${m.body}`).join("\n").slice(0, 2500);
}

async function notifyHandoff(admin: SupabaseClient, page: Page, thread: Thread, reason: string, settings: Record<string, unknown>) {
  const empId = page.assign_to ?? (settings.handoff_employee_id ? String(settings.handoff_employee_id) : null);
  if (!empId) return;
  const { data: emp } = await admin.from("employees").select("user_id").eq("id", empId).maybeSingle();
  const userId = (emp as { user_id: string | null } | null)?.user_id;
  if (!userId) return;
  await admin.from("notifications").insert({
    user_id: userId,
    title: `محادثة تحتاج موظف — ${page.brand_name}`,
    body: `${thread.user_name ?? "زبون"} على ${thread.platform === "instagram" ? "إنستغرام" : "ماسنجر"}: ${reason}`.slice(0, 500),
    kind: "عام", priority: "عالية", category: "social_agent",
    entity_type: "social_agent_thread", entity_id: thread.id,
  });
}

// ============================================================ helpers
function describeAttachments(att?: { type?: string }[]): string | null {
  if (!att?.length) return null;
  const kinds: Record<string, string> = { image: "صورة", audio: "رسالة صوتية", video: "فيديو", file: "ملف", sticker: "ملصق" };
  return `[أرسل الزبون ${att.map((a) => kinds[a.type ?? ""] ?? "مرفق").join(" و")} — لا تستطيع فتحها؛ اطلب منه يكتب سؤاله]`;
}

function toLatinDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function splitText(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = rest.lastIndexOf("\n", limit);
    if (cut < limit / 2) cut = rest.lastIndexOf(" ", limit);
    if (cut < limit / 2) cut = limit;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)); }

async function validSignature(body: string, header: string | null, secret: string): Promise<boolean> {
  if (!header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  const hex = Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7);
  if (given.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

async function logError(admin: SupabaseClient, message: string, context: Record<string, unknown>) {
  await admin.from("mkt_event_errors").insert({ source: "social-agent", message: message.slice(0, 1000), context });
}

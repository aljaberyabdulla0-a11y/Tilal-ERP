import { describe, expect, it } from "vitest";
import {
  agentStateByPage, attachmentKinds, awaitingReply, buildActivity, inboxHref, lastActivityAt, lastAgentReplyAt, likePattern, messagePreview, pageIssues, pageReplying,
  parseActivityKind, parseInboxFilters, parseSettings, speakerOf, summarizeThreads, threadsPerPage, toChatMessages, toolUses,
  type LastMessage, type MessageRow, type PageRow, type ThreadRow,
} from "./ai-center";

const NOW = new Date("2026-12-16T12:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const ID = "00000000-0000-4000-8000-000000000001";

const thread = (p: Partial<ThreadRow> = {}): ThreadRow => ({
  id: ID, platform: "messenger", page_id: "100", user_name: null, status: "bot", project_id: null, lead_intake_id: null,
  client_id: null, last_user_msg_at: null, last_bot_msg_at: null, handed_off_at: null, created_at: ago(1000), ...p,
});
const last = (p: Partial<LastMessage> = {}): LastMessage => ({ direction: "in", model: null, body: "x", created_at: ago(60), ...p });
const message = (p: Partial<MessageRow> = {}): MessageRow => ({
  id: "m1", thread_id: ID, direction: "in", body: "hi", tool_calls: null, model: null, tokens_in: null, tokens_out: null,
  created_at: ago(10), ...p,
});
const page = (p: Partial<PageRow> = {}): PageRow => ({
  page_id: "100", ig_account_id: "200", brand_name: "P", persona: null, project_ids: null, default_project_id: null,
  integration_id: "i", assign_to: null, is_active: true, created_at: ago(1), ...p,
});

describe("parseInboxFilters", () => {
  it("يقبل القيم المعروفة ويُسقط غيرها", () => {
    expect(parseInboxFilters({ status: "human", platform: "instagram", source: "616", q: "  علي ", page: "3", thread: ID }))
      .toEqual({ status: "human", platform: "instagram", pageId: "616", q: "علي", page: 3, threadId: ID });
    expect(parseInboxFilters({ status: "x", platform: "tiktok", source: "1 or 1", page: "-2", thread: "abc" }))
      .toEqual({ status: null, platform: null, pageId: null, q: "", page: 1, threadId: null });
  });
  it("يأخذ الأولى من قيمة مكرّرة ويحدّ طول البحث", () => {
    const f = parseInboxFilters({ status: ["bot", "human"], q: "a".repeat(200), page: "1.5" });
    expect(f.status).toBe("bot");
    expect(f.q).toHaveLength(60);
    expect(f.page).toBe(1);
  });
});

describe("inboxHref", () => {
  const f = parseInboxFilters({ status: "bot", q: "علي", page: "4", thread: ID });
  it("تغيير المرشّح يعيد إلى الصفحة الأولى ويغلق المحادثة ويُبقي غيره", () => {
    const u = new URL(inboxHref(f, { status: "human" }), "http://x");
    expect(u.searchParams.get("status")).toBe("human");
    expect(u.searchParams.get("q")).toBe("علي");
    expect(u.searchParams.has("page")).toBe(false);
    expect(u.searchParams.has("thread")).toBe(false);
  });
  it("فتح محادثة يُبقي الصفحة والمرشّحات", () => {
    const u = new URL(inboxHref({ ...f, threadId: null }, { threadId: ID }), "http://x");
    expect(u.searchParams.get("page")).toBe("4");
    expect(u.searchParams.get("thread")).toBe(ID);
  });
  it("يعود كما كان بعد القراءة", () => {
    const u = new URL(inboxHref(f), "http://x");
    expect(parseInboxFilters(Object.fromEntries(u.searchParams))).toEqual(f);
  });
  it("فتح محادثة ثم العودة: العنوان نفسه بكل المرشّحات ورقم الصفحة", () => {
    const before = parseInboxFilters({ status: "human", platform: "instagram", source: "616", q: "علي", page: "3" });
    const opened = parseInboxFilters(Object.fromEntries(new URL(inboxHref(before, { threadId: ID }), "http://x").searchParams));
    expect(opened).toEqual({ ...before, threadId: ID });
    expect(inboxHref(opened, { threadId: null })).toBe(inboxHref(before));
  });
  it("بلا مرشّح: عنوان نظيف", () => {
    expect(inboxHref(parseInboxFilters({}))).toBe("/dashboard/ai/inbox");
  });
});

it("likePattern يهرّب رموز البدل", () => {
  expect(likePattern("50%_a\\b*")).toBe("%50\\%\\_a\\\\b%");
});

describe("awaitingReply", () => {
  it("آخر رسالة من الزبون ومضت المهلة", () => {
    expect(awaitingReply(thread({ last_user_msg_at: ago(6) }), NOW)).toBe(true);
    expect(awaitingReply(thread({ last_user_msg_at: ago(6), last_bot_msg_at: ago(20) }), NOW)).toBe(true);
  });
  it("ليست منتظرة: ضمن المهلة، أو رُدّ عليها، أو بلا رسالة", () => {
    expect(awaitingReply(thread({ last_user_msg_at: ago(2) }), NOW)).toBe(false);
    expect(awaitingReply(thread({ last_user_msg_at: ago(30), last_bot_msg_at: ago(29) }), NOW)).toBe(false);
    expect(awaitingReply(thread(), NOW)).toBe(false);
  });
  it("لا حكم على محادثة الموظف: ردّه قد لا يصلنا", () => {
    expect(awaitingReply(thread({ status: "human", last_user_msg_at: ago(600) }), NOW)).toBe(false);
    expect(awaitingReply(thread({ status: "closed", last_user_msg_at: ago(600), last: last({ created_at: ago(600) }) }), NOW)).toBe(false);
  });
  it("المنتهية: تنتظر فقط إن كتب الزبون بعد إنهائها", () => {
    const closed = (p: Partial<ThreadRow>) => thread({ status: "closed", closed_at: ago(60), ...p });
    expect(awaitingReply(closed({ last_user_msg_at: ago(30) }), NOW)).toBe(true);
    expect(awaitingReply(closed({ last_user_msg_at: ago(2) }), NOW)).toBe(false);
    expect(awaitingReply(closed({ last_user_msg_at: ago(90) }), NOW)).toBe(false);
    expect(awaitingReply(closed({ closed_at: null, last_user_msg_at: ago(30) }), NOW)).toBe(false);
  });
  it("محادثة موظف: تنتظر حين تكون آخر رسالة محفوظة من الزبون", () => {
    const human = (p: Partial<LastMessage>) => thread({ status: "human", last_user_msg_at: ago(600), last: last(p) });
    expect(awaitingReply(human({ created_at: ago(600) }), NOW)).toBe(true);
    expect(awaitingReply(human({ created_at: ago(1) }), NOW)).toBe(false);
    expect(awaitingReply(human({ direction: "out", model: "human", created_at: ago(590) }), NOW)).toBe(false);
  });
});

it("lastActivityAt يأخذ الأحدث ويسقط على النشأة", () => {
  expect(lastActivityAt(thread({ last_user_msg_at: ago(5), last_bot_msg_at: ago(3) }))).toBe(ago(3));
  expect(lastActivityAt(thread())).toBe(ago(1000));
  // ردّ الموظف لا يغيّر last_bot_msg_at، فيُؤخذ من الرسالة الأخيرة
  expect(lastActivityAt(thread({ last_user_msg_at: ago(5), last: last({ created_at: ago(2) }) }))).toBe(ago(2));
});

it("lastAgentReplyAt: أحدث ردّ للوكيل، أو لا شيء", () => {
  expect(lastAgentReplyAt([thread({ last_bot_msg_at: ago(90) }), thread({ last_bot_msg_at: ago(10) }), thread()])).toBe(ago(10));
  expect(lastAgentReplyAt([thread()])).toBeNull();
});

it("messagePreview: سطرٌ واحد، والمرفق مرفقٌ لا تعليمة", () => {
  expect(messagePreview(last({ body: " قسط\n\nشهري  شكد " }))).toEqual({ speaker: "customer", text: "قسط شهري شكد", attachments: null });
  expect(messagePreview(last({ body: "[أرسل الزبون صورة — لا تستطيع فتحها؛ اطلب منه يكتب سؤاله]" })).attachments).toEqual(["image"]);
  expect(messagePreview(last({ direction: "out", model: "human", body: "س".repeat(500) }))).toMatchObject({ speaker: "staff", text: "س".repeat(120) });
});

it("agentStateByPage: المفتاح العام ثم الصفحة، وصفحة غير مقروءة تتبع العام", () => {
  const of = agentStateByPage([page(), page({ page_id: "2", is_active: false })], "on");
  expect([of(page().page_id), of("2"), of("unknown-page")]).toEqual(["on", "off", "on"]);
  expect(agentStateByPage([page()], "off")(page().page_id)).toBe("off");
});

it("summarizeThreads وthreadsPerPage", () => {
  const rows = [
    thread({ last_user_msg_at: ago(60) }),
    thread({ status: "human", lead_intake_id: "l", last_user_msg_at: ago(60 * 30) }),
    thread({ status: "closed", page_id: "101" }),
    thread({ status: "غريبة", page_id: "101" }),
  ];
  expect(summarizeThreads(rows, NOW)).toEqual({ total: 4, bot: 1, human: 1, closed: 1, withLead: 1, awaiting: 1, active24h: 1 });
  expect(threadsPerPage(rows).get("100")).toEqual({ total: 2, human: 1, withLead: 1 });
  expect(summarizeThreads([], NOW).total).toBe(0);
});

describe("الرسائل", () => {
  it("speakerOf يفرّق الموظف عن الوكيل", () => {
    expect(speakerOf({ direction: "in", model: null })).toBe("customer");
    expect(speakerOf({ direction: "out", model: "human" })).toBe("staff");
    expect(speakerOf({ direction: "out", model: "claude-sonnet-5-5" })).toBe("agent");
  });
  it("toolUses لا يُخرج رقم الزبون ولا أي مدخل", () => {
    const raw = [
      { name: "save_lead", input: { phone: "07700000000", name: "x" }, result: "07700000000", error: false },
      { name: "save_lead", input: {}, result: "", error: true }, null, "x", { name: 3 },
    ];
    expect(toolUses(raw)).toEqual([{ name: "save_lead", ok: true }, { name: "save_lead", ok: false }]);
    expect(JSON.stringify(toolUses(raw))).not.toContain("0770");
    expect(toolUses(null)).toEqual([]);
    expect(toolUses({ name: "x" })).toEqual([]);
  });
  it("toChatMessages بالترتيب الزمني", () => {
    expect(toChatMessages([message({ id: "b" }), message({ id: "a" })]).map((m) => m.id)).toEqual(["a", "b"]);
  });
  it("المرفق يُقرأ مرفقاً لا تعليمةً للنموذج", () => {
    const tail = " — لا تستطيع فتحها؛ اطلب منه يكتب سؤاله]";
    expect(attachmentKinds(`[أرسل الزبون صورة${tail}`)).toEqual(["image"]);
    expect(attachmentKinds(`[أرسل الزبون رسالة صوتية وفيديو${tail}`)).toEqual(["audio", "video"]);
    expect(attachmentKinds(`[أرسل الزبون مرفق${tail}`)).toEqual(["other"]);
    expect(attachmentKinds("أرسل الزبون صورة")).toBeNull();
  });
});

describe("buildActivity", () => {
  it("يدمج المصدرين من الأحدث، ولا يكرّر حفظ الليد، ولا يحمل نصّاً", () => {
    const t = thread({ created_at: ago(30), handed_off_at: ago(8), lead_intake_id: "l" });
    const ev = buildActivity([
      message({ id: "r", direction: "out", model: "claude-sonnet-5-5", body: "نصّ سرّي", tokens_in: 100, tokens_out: 20, created_at: ago(7),
        tool_calls: [{ name: "save_lead", error: false }] }),
      message({ id: "c", created_at: ago(20) }),
    ], [t], 50);
    expect(ev.map((e) => e.kind)).toEqual(["agent_reply", "lead_saved", "customer_message", "started"]);
    expect(ev[0]).toMatchObject({ tokens: 120, chars: 8, model: "claude-sonnet-5-5" });
    expect(JSON.stringify(ev)).not.toContain("سرّي");
  });
  it("التحويل لموظف وفشل الأداة حدثان، وmodel = human لا يُعرض نموذجاً", () => {
    const ev = buildActivity([
      message({ id: "a", direction: "out", model: "m", tool_calls: [{ name: "handoff_to_human", error: false }, { name: "save_lead", error: true }] }),
      message({ id: "b", direction: "out", model: "human", created_at: ago(1) }),
    ], [], 50);
    expect(ev.map((e) => e.kind).sort()).toEqual(["agent_reply", "handoff", "staff_reply", "tool_failed"]);
    expect(ev.find((e) => e.kind === "staff_reply")?.model).toBeNull();
    expect(ev.find((e) => e.kind === "tool_failed")?.tool).toBe("save_lead");
  });
  it("رسائل مقتطعة ⇒ لا أحداث أقدم من أقدم رسالة محمَّلة", () => {
    const old = thread({ created_at: ago(5000) });
    expect(buildActivity([message()], [old], 50, true).map((e) => e.kind)).toEqual(["customer_message"]);
    expect(buildActivity([message()], [old], 50, false)).toHaveLength(2);
  });
  it("الحدّ والفراغ", () => {
    expect(buildActivity([message({ id: "a" }), message({ id: "b" })], [], 1)).toHaveLength(1);
    expect(buildActivity([], [], 10)).toEqual([]);
  });
  it("parseActivityKind", () => {
    expect(parseActivityKind("handoff")).toBe("handoff");
    expect(parseActivityKind("drop table")).toBeNull();
  });
});

describe("الإعدادات والصفحات", () => {
  const row = (key: string, value: unknown) => ({ key, value });
  it("كما تقرؤها الدالّة: false وحدها توقف الوكيل", () => {
    expect(parseSettings([row("enabled", true)]).state).toBe("on");
    expect(parseSettings([row("enabled", false)]).state).toBe("off");
    expect(parseSettings([row("model", "x")]).state).toBe("on");
    expect(parseSettings([]).state).toBe("unknown");
  });
  it("القيم والتاريخ الأحدث، ومفتاح غير معروف لا يخرج", () => {
    const c = parseSettings([row("model", "claude-sonnet-5-5"), row("max_history", 20), row("handoff_employee_id", ID), row("api_key", "sk-secret")]);
    expect(c).toEqual({ state: "on", review: false, model: "claude-sonnet-5-5", maxHistory: 20, handoffEmployeeId: ID });
    expect(JSON.stringify(c)).not.toContain("secret");
  });
  it("الصفحة تردّ إن كانت فعّالة ولها رمز والوكيل يعمل", () => {
    expect(pageReplying(page(), "on")).toBe("on");
    expect(pageReplying(page(), "off")).toBe("off");
    expect(pageReplying(page(), "unknown")).toBe("unknown");
    expect(pageReplying(page({ is_active: false }), "on")).toBe("off");
    expect(pageReplying(page({ integration_id: null }), "on")).toBe("off");
    expect(pageIssues(page({ integration_id: null, ig_account_id: null }))).toEqual(["no_integration", "no_instagram"]);
    expect(pageIssues(page())).toEqual([]);
  });
});

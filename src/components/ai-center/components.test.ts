import { createElement as h } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ActivityList from "./activity-list";
import { AddPage } from "./add-page";
import { AgentSwitch, ConfirmDialog, PageSwitch, ThreadControls } from "./controls";
import Conversation from "./conversation";
import { PageInstructions } from "./page-instructions";
import { PendingArea, PendingBar, PendingContext, PendingForm, PendingLink, type PendingKind } from "./pending-nav";
import { ActivitySkeleton, ThreadListSkeleton, ThreadPaneSkeleton } from "./skeletons";
import ThreadList from "./thread-list";
import { ReplyBox } from "./reply-box";
import { AgentStateTag, ThreadStatusTag } from "./ui";
import { aiText } from "@/lib/ai-center-i18n";
import { buildActivity, toChatMessages, type MessageRow, type ThreadRow } from "@/lib/ai-center";

vi.mock("next/link", () => ({
  default: ({ href, children, prefetch, ...p }: { href: string; prefetch?: boolean; children: React.ReactNode }) =>
    h("a", { href, "data-prefetch": String(prefetch), ...p }, children),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }) }));
// الأزرار هنا تُرسم فقط. نداء أي إجراء من هذا الملفّ خطأ.
const server = vi.hoisted(() => { const fail = () => { throw new Error("نداء إجراء أثناء الرسم"); }; return { setAgentState: fail, setPageInstructions: fail, setAgentMode: fail, setPageActive: fail, addPage: fail, sendReply: fail, rejectDraft: fail, takeOverThread: fail, releaseThread: fail, assignThread: fail, closeThread: fail }; });
vi.mock("@/app/dashboard/ai/actions", () => server);

const NOW = new Date("2026-12-16T12:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const t: ThreadRow = {
  id: "t1", platform: "instagram", page_id: "100", user_name: null, status: "bot", project_id: null, lead_intake_id: null,
  client_id: null, last_user_msg_at: ago(30), last_bot_msg_at: null, handed_off_at: null, created_at: ago(40),
};
const m = (p: Partial<MessageRow>): MessageRow => ({
  id: "m", thread_id: "t1", direction: "in", body: "x", tool_calls: null, model: null, tokens_in: null, tokens_out: null, created_at: ago(30), ...p,
});
const brands = new Map([["100", "صفحة اختبار"]]);

describe("أزرار التحكّم", () => {
  const controls = (p: Partial<Parameters<typeof ThreadControls>[0]> = {}, locale: "ar" | "en" = "ar") =>
    render(h(ThreadControls, { threadId: "t1", status: "bot", mine: false, assignedId: null, agentStopped: false, people: [], locale, ...p }));
  const buttons = (html: string) => Array.from(html.matchAll(/<button[^>]*>.*?<\/span>([^<]*)<\/button>/g)).map((x) => x[1]);
  const act = aiText("ar").act;

  it("الأزرار حسب حالة المحادثة", () => {
    expect(buttons(controls())).toEqual([act.take.label, act.assign.label, act.close.label]);
    expect(buttons(controls({ status: "human", mine: true }))).toEqual([act.giveBack.label, act.assign.label, act.close.label]);
    expect(buttons(controls({ status: "human" }))[0]).toBe(act.takeFromHuman.label);
    expect(buttons(controls({ status: "closed" }))).toEqual([act.reopen.label]);
    expect(buttons(controls({ status: "new_state" }))).toEqual([]);
  });
  it("زرٌّ واحد: إيقاف حين يعمل، وتشغيل حين يتوقّف", () => {
    const sw = (running: boolean) => buttons(render(h(AgentSwitch, { agentId: "a", running, mode: "autonomous", canMode: false, locale: "ar" })));
    expect(sw(true)).toEqual([act.stop.label]);
    expect(sw(false)).toEqual([act.start.label]);
  });
  it("زرّ الوضع لمن يملكه وحده، ويعرض الوضع الآخر", () => {
    const sw = (mode: string) => buttons(render(h(AgentSwitch, { agentId: "a", running: true, mode, canMode: true, locale: "ar" })));
    expect(sw("autonomous")).toEqual([act.stop.label, act.modeReview.label]);
    expect(sw("manual")).toEqual([act.stop.label, act.modeReview.label]);
    expect(sw("supervised")).toEqual([act.stop.label, act.modeAuto.label]);
  });
  it("ما يجعل الوكيل يرسل بلا مراجعة يطلب إقراراً، وما لا يرسل لا يطلبه", () => {
    for (const k of ["start", "modeAuto", "pageOn"] as const) expect(act[k].ack, k).toBeTruthy();
    for (const k of ["startReview", "modeReview", "pageOff"] as const) expect(act[k].ack, k).toBeUndefined();
  });
  it("الصفحة: تفعيل أو تعطيل", () => {
    const sw = (active: boolean) => buttons(render(h(PageSwitch, { pageId: "100000000000001", active, agent: "off", locale: "ar" })));
    expect(sw(true)).toEqual([act.pageOff.label]);
    expect(sw(false)).toEqual([act.pageOn.label]);
  });
  it("إضافة صفحة: زرّ واحد يفتح النموذج", () => {
    expect(buttons(render(h(AddPage, { integrations: [], projects: [], people: [], locale: "ar" })))).toEqual([aiText("ar").addPage.action.label]);
  });
  it("قبل النقر: لا نافذة ولا نموذج، وكل زرّ يُعلن أنه يفتح تأكيداً", () => {
    const html = controls();
    expect(html).not.toMatch(/<dialog|<form|<a /);
    expect(html.match(/<button type="button"/g)).toHaveLength(3);
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(3);
  });
  it("بالإنجليزية بلا نصّ عربي", () => {
    for (const status of ["bot", "human", "closed"]) expect(controls({ status }, "en")).not.toMatch(/[\u0600-\u06FF]/);
  });

  const dialog = (key: "start" | "stop" | "take" | "assign", o: object = {}, locale: "ar" | "en" = "ar") =>
    render(h(ConfirmDialog, { item: { key, icon: "x", text: aiText(locale).act[key], run: server.closeThread, ...o }, busy: false, locale, onCancel: () => {}, onConfirm: () => {} }));
  const confirmTag = (html: string) => (html.match(/<button[^>]*>/g) ?? []).at(-1);

  it("التشغيل: زرّ التأكيد معطّل حتى يُؤشَّر الإقرار", () => {
    const html = dialog("start");
    expect(html).toContain(act.start.lines[0]);
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain("checked=");
    expect(confirmTag(html)).toContain('disabled=""');
  });
  it("الإيقاف والاستلام: تأكيدٌ بشرحه، بلا إقرارٍ إضافي", () => {
    for (const key of ["stop", "take"] as const) {
      const html = dialog(key);
      for (const l of act[key].lines) expect(html).toContain(l);
      expect(html).not.toContain("checkbox");
      expect(confirmTag(html)).not.toContain("disabled=");
    }
  });
  it("الإسناد بلا تغيير: التأكيد معطّل", () => {
    expect(confirmTag(dialog("assign", { blocked: true }))).toContain('disabled=""');
  });
  it("لكل رمز خطأٍ نصٌّ باللغتين", () => {
    for (const k of Object.keys(act.errors) as (keyof typeof act.errors)[]) {
      expect(act.errors[k], k).toMatch(/[\u0600-\u06FF]/);
      expect(aiText("en").act.errors[k], k).toMatch(/^[^\u0600-\u06FF]+$/);
    }
  });
});

describe("تعليمات الصفحة", () => {
  const view = (saved: string | null, locale: "ar" | "en" = "ar") => render(h(PageInstructions, { pageId: "100000000000001", saved, replying: false, locale }));
  it("قبل التعديل: النصّ المحفوظ وزرّ التعديل، بلا محرّر ولا نافذة", () => {
    const html = view("# أسلوب\n- سطر");
    for (const s of ["تعليمات الصفحة", "# أسلوب\n- سطر", "تعديل التعليمات"]) expect(html).toContain(s);
    expect(html).not.toMatch(/<textarea|<dialog|<form/);
  });
  it("بلا تعليمات: يقول ذلك ويعرض الإضافة", () => {
    const html = view(null);
    expect(html).toContain(aiText("ar").instructions.none);
    expect(html).toContain(aiText("ar").instructions.add);
    expect(html).not.toContain("<details");
  });
  it("بالإنجليزية بلا نصّ عربي", () => {
    for (const s of ["Friendly", null]) expect(view(s, "en")).not.toMatch(/[\u0600-\u06FF]/);
  });
});

describe("الردّ على الزبون", () => {
  const draft = { id: "d1", body: "أهلاً بك", error: null };
  const box = (p: Partial<Parameters<typeof ReplyBox>[0]> = {}) =>
    render(h(ReplyBox, { threadId: "t1", status: "bot", draft: null, stale: false, windowOpen: true, limit: 2000, locale: "ar", ...p }));
  const r = aiText("ar").reply;
  it("مسودّة: نصّها قابل للتعديل، مع الموافقة والرفض", () => {
    const html = box({ draft });
    for (const s of ["أهلاً بك</textarea>", r.draftTitle, r.approve, r.reject]) expect(html).toContain(s);
    expect(html).not.toContain(r.stale);
    expect(box({ draft, stale: true })).toContain(r.stale);
    expect(box({ draft: { ...draft, error: "Meta 400: x" } })).toContain("Meta 400: x");
  });
  it("محادثة بيد موظف: يكتب ويرسل، والزرّ معطّل والنصّ فارغ", () => {
    const html = box({ status: "human" });
    expect(html).toContain("<textarea");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*أرسل/);
    expect(html).not.toContain(r.reject);
  });
  it("بيد الوكيل بلا مسودّة: استلم أولاً، بلا محرّر ولا زرّ", () => {
    const html = box();
    expect(html).toContain(r.takeFirst);
    expect(html).not.toMatch(/<textarea|<button/);
  });
  it("بعد 24 ساعة: لا إرسال، والمسودّة تُرفض فقط", () => {
    const html = box({ draft, windowOpen: false });
    expect(html).toContain(r.windowClosed);
    expect(html).toContain(r.reject);
    expect(html).not.toContain(r.approve);
    expect(html).not.toContain(r.draftHint);
    expect(box({ status: "human", windowOpen: false })).not.toMatch(/<textarea|<button/);
  });
  it("أطول من حدّ القناة: الإرسال معطّل", () => {
    expect(box({ draft: { ...draft, body: "ا".repeat(1001) }, limit: 1000 })).toMatch(/<button[^>]*disabled=""[^>]*>.*وافق وأرسل/);
  });
  it("منتهية: لا شيء", () => expect(box({ status: "closed", draft })).toBe(""));
  it("بالإنجليزية بلا نصّ عربي", () => {
    for (const p of [{}, { status: "human" }, { draft: { ...draft, body: "Hi" } }, { windowOpen: false }]) expect(box({ ...p, locale: "en" })).not.toMatch(/[\u0600-\u06FF]/);
  });
});

describe("ThreadList", () => {
  it("الاسم البديل والقناة والصفحة وبلا ردّ والرابط والتحديد", () => {
    const html = render(h(ThreadList, { threads: [t], brands, agentOf: () => "on" as const, hrefOf: (x) => `/go/${x.id}`, selectedId: "t1", locale: "ar", now: NOW, label: "L" }));
    for (const s of ["زبون بلا اسم", "إنستغرام", "صفحة اختبار", "بلا ردّ مسجَّل", "بيد الوكيل", 'href="/go/t1"', 'aria-current="true"']) expect(html).toContain(s);
  });
  it("بالإنجليزية بلا نصّ عربي من الواجهة", () => {
    const html = render(h(ThreadList, { threads: [{ ...t, user_name: "Test" }], brands: new Map([["100", "Page"]]), agentOf: () => "off" as const, hrefOf: () => "/", locale: "en", now: NOW, label: "L" }));
    expect(html).toContain("No reply on record");
    expect(html).toContain("Agent stopped");
    expect(html).not.toMatch(/[\u0600-\u06FF]/);
  });
});

describe("الوكيل متوقّف", () => {
  const list = (agent: "on" | "off", p: Partial<ThreadRow> = {}) =>
    render(h(ThreadList, { threads: [{ ...t, ...p }], brands, agentOf: () => agent, hrefOf: () => "/", locale: "ar", now: NOW, label: "L" }));
  it("لا يُقال «بيد الوكيل»، والانتظار أصفر لا أحمر", () => {
    const html = list("off");
    expect(html).toContain("الوكيل متوقّف");
    expect(html).not.toContain("بيد الوكيل");
    expect(html).toContain("bg-warning-50");
    expect(html).not.toContain("bg-danger-50");
    expect(list("on")).toContain("bg-danger-50");
  });
  it("محادثة الموظف تبقى بيد موظف", () => {
    expect(list("off", { status: "human" })).toContain("بيد موظف");
  });
  it("مقطع آخر رسالة يظهر، والمرفق بنوعه", () => {
    const last = { direction: "in", model: null, created_at: ago(30) };
    expect(list("off", { last: { ...last, body: "قسط شهري شكد" } })).toContain("قسط شهري شكد");
    const img = list("off", { last: { ...last, body: "[أرسل الزبون صورة — لا تستطيع فتحها؛ اطلب منه يكتب سؤاله]" } });
    expect(img).toContain("صورة");
    expect(img).not.toContain("لا تستطيع");
  });
});

describe("Conversation", () => {
  const html = (locale: "ar" | "en", rows: MessageRow[]) => render(h(Conversation, { locale, messages: toChatMessages(rows) }));
  it("يميّز المتحدّثين ويعرض نتيجة الأداة بلا مدخلاتها", () => {
    const out = html("ar", [
      m({ id: "3", direction: "out", model: "human", body: "ردّ موظف ما" }),
      m({ id: "2", direction: "out", model: "claude", body: "ردّ", tool_calls: [{ name: "save_lead", input: { phone: "07700000000" }, error: true }] }),
      m({ id: "1", body: "سؤال" }),
    ]);
    expect(out).toContain("حفظ الليد: لم ينجح");
    expect(out).not.toContain("0770");
    expect(out.indexOf("سؤال")).toBeLessThan(out.indexOf("ردّ موظف ما"));
    expect(out).toContain("موظف");
  });
  it("نصّ الزبون يُهرَّب", () => {
    expect(html("ar", [m({ body: "<img src=x onerror=alert(1)>" })])).not.toContain("<img");
  });
  it("المرفق بلغة الواجهة بلا تعليمة النموذج", () => {
    const body = "[أرسل الزبون صورة — لا تستطيع فتحها؛ اطلب منه يكتب سؤاله]";
    expect(html("en", [m({ body })])).toContain("The customer sent an attachment: image");
    expect(html("ar", [m({ body })])).not.toContain("اطلب منه");
  });
});

describe("التنقّل المرئي", () => {
  const during = (kind: PendingKind | null, href: string | null, el: React.ReactElement) =>
    render(h(PendingContext.Provider, { value: { kind, href, go: () => {} } }, el));
  const area = h(PendingArea, { className: "base", classes: { thread: "hidden lg:block" }, fallbacks: { filter: "SKELETON" } }, "CONTENT");

  it("PendingArea: الهيكل لنوعه وحده، والمحتوى يبقى لغيره", () => {
    expect(during(null, null, area)).toBe('<div class="base">CONTENT</div>');
    expect(during("filter", "/x", area)).toBe('<div class="base">SKELETON</div>');
    expect(during("thread", "/x", area)).toBe('<div class="hidden lg:block">CONTENT</div>');
    expect(render(area)).toBe('<div class="base">CONTENT</div>');
  });

  it("PendingLink: المنقور يصير المحدَّد فوراً، وتنقّلٌ من نوعٍ آخر لا يمسّ التحديد", () => {
    const link = (href: string, active: boolean) => h(PendingLink, { href, kind: "filter", active, activeClassName: "ON", idleClassName: "OFF" }, "x");
    expect(during("filter", "/b", link("/b", false))).toContain("ON");
    expect(during("filter", "/b", link("/a", true))).toContain("OFF");
    expect(during("query", "/c", link("/a", true))).toContain("ON");
    expect(during(null, null, link("/a", true))).toContain('aria-current="true"');
  });

  it("بلا JavaScript: رابطٌ ونموذج GET عاديّان، وبلا جلب مسبق", () => {
    const a = render(h(PendingLink, { href: "/a", kind: "thread" }, "x"));
    expect(a).toContain('href="/a"');
    expect(a).toContain('data-prefetch="false"');
    expect(render(h(PendingForm, { action: "/a" }, "x"))).toBe('<form method="get" action="/a">x</form>');
  });

  it("PendingBar يُعلن التحميل أثناءه فقط", () => {
    expect(during("back", "/x", h(PendingBar, { label: "جارٍ التحميل" }))).toContain("جارٍ التحميل");
    expect(during(null, null, h(PendingBar, { label: "جارٍ التحميل" }))).not.toContain("جارٍ التحميل");
  });

  it("الهياكل تُعلن aria-busy ونصّاً لقارئ الشاشة", () => {
    for (const S of [ThreadListSkeleton, ThreadPaneSkeleton, ActivitySkeleton]) {
      const html = render(h(S, { label: "Loading" }));
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain('<span class="sr-only">Loading</span>');
    }
  });
});

it("ActivityList يربط بالمحادثة ولا يعرض نصّ الرسالة", () => {
  const events = buildActivity([m({ body: "كلام خاص", direction: "out", model: "claude-sonnet-5-5", tokens_in: 5, tokens_out: 5 })], [t], 10);
  const html = render(h(ActivityList, { events, threads: new Map([["t1", t]]), brands, locale: "ar", now: NOW }));
  expect(html).toContain("/dashboard/ai/inbox?thread=t1");
  expect(html).toContain("ردّ الوكيل");
  expect(html).not.toContain("كلام خاص");
});

it("الحالة نصٌّ لا لونٌ وحده، والقيمة غير المعروفة تظهر كما هي", () => {
  expect(render(h(ThreadStatusTag, { status: "human", agent: "on", locale: "en" }))).toContain("With an employee");
  expect(render(h(ThreadStatusTag, { status: "new_state", agent: "on", locale: "ar" }))).toContain("new_state");
  expect(render(h(AgentStateTag, { state: "off", labels: aiText("ar").agent }))).toContain("متوقّف");
});

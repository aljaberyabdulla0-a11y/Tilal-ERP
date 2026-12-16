import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DB_MESSAGES, MAX_INSTRUCTIONS, cleanInstructions, describeDbError, isPageId, isUuid, replyLimit, replyWindowOpen, threadActions, type ActionError } from "./ai-center-actions";
import { aiText } from "./ai-center-i18n";

const sql = ["237_ai_foundation", "250_ai_page_instructions", "251_ai_pages", "252_ai_replies"].map((f) => readFileSync(join(__dirname, `../../sql/${f}.sql`), "utf8").replace(/\r/g, "")).join("\n");

describe("describeDbError", () => {
  it("كل نصّ رفضٍ معروف مكتوبٌ فعلاً في 237 أو 250–252", () => {
    for (const [text] of DB_MESSAGES) expect(sql, text).toContain(`raise exception '${text}`);
  });
  it("كل رفضٍ تكتبه الدوالّ المنادَاة له رمزٌ يخصّه، لا «لم يتمّ» عامّة", () => {
    const bodies = ["ai_thread_takeover", "ai_thread_release", "ai_thread_assign", "ai_thread_close", "ai_agent_set_state", "ai_page_set_instructions", "ai_pages_guard", "ai_page_add", "ai_page_set_active", "ai_reply_claim", "ai_draft_reject", "ai_agent_set_mode"]
      .map((f) => new RegExp(`function public\\.${f}\\([\\s\\S]*?\\nend \\$\\$;`).exec(sql)?.[0] ?? "");
    const messages = bodies.flatMap((b) => Array.from(b.matchAll(/raise exception '([^']+)'/g)).map((m) => m[1])).filter((m) => !/^(حالة غير معروفة|وضع غير معروف|الوضع المُراقَب)/.test(m));
    expect(messages.length).toBeGreaterThan(15);
    for (const m of messages) expect(describeDbError({ code: "P0001", message: m }), m).not.toBe("failed");
  });
  it("249: الدوالّ الأربع تفحص الحساب قبل الصلاحية، ورفضها يظهر «لا تملك هذا الإجراء»", () => {
    const fix = readFileSync(join(__dirname, "../../sql/249_ai_thread_active_account.sql"), "utf8").replace(/\r/g, "");
    for (const fn of ["ai_thread_takeover", "ai_thread_release", "ai_thread_assign", "ai_thread_close"]) {
      const body = new RegExp(`function public\\.${fn}\\([\\s\\S]*?\\nend \\$\\$;`).exec(fix)?.[0] ?? "";
      expect(body.indexOf("my_account_active()"), fn).toBeGreaterThan(body.indexOf("auth.uid() is null"));
      expect(body.indexOf("my_account_active()"), fn).toBeLessThan(body.indexOf("ai_conv_can('update')"));
      const message = /my_account_active\(\)[\s\S]*?raise exception '([^']+)' using errcode = '42501'/.exec(body)?.[1] ?? "";
      expect(describeDbError({ code: "42501", message }), fn).toBe("forbidden");
    }
  });
  it.each([
    [{ code: "55P03", message: "lock timeout" }, "busy"], [{ code: "57014", message: "x" }, "busy"], [{ code: "PGRST003", message: "x" }, "busy"],
    [{ code: "PGRST202", message: "x" }, "not_installed"], [{ code: "PGRST301", message: "JWT expired" }, "signed_out"], [{ code: "0A000", message: "x" }, "not_installed"],
    [{ code: "meta_refused", message: "Meta 400" }, "meta_refused"], [{ code: "meta_unknown", message: "x" }, "send_unknown"],
    [{ code: "42501", message: "permission denied" }, "forbidden"], [{ code: "XX000", message: "x" }, "failed"],
    [{ code: "", message: "TypeError: fetch failed" }, "unknown"], [{ message: "x" }, "unknown"],
  ] as [{ code?: string; message: string }, ActionError][])("%j ⇒ %s", (e, want) => expect(describeDbError(e)).toBe(want));
});

it("isUuid", () => {
  expect(isUuid("00000000-0000-4000-8000-000000000001")).toBe(true);
  for (const v of ["", "1", null, undefined, {}, "00000000-0000-4000-8000-000000000001'"]) expect(isUuid(v)).toBe(false);
});

it("isPageId: أرقام فقط", () => {
  expect(isPageId("100000000000001")).toBe(true);
  for (const v of ["", "123", "10000000000000x", " 100000000000001", "100000000000001\n", "1".repeat(31), 100000000000001, null, {}]) expect(isPageId(v), String(v)).toBe(false);
});

it("تعليمات الصفحة: الحدّ والتنظيف كما في القاعدة", () => {
  expect(sql).toContain(`length(v_new) > ${MAX_INSTRUCTIONS} `);
  expect(sql).toContain(`أطول من ${MAX_INSTRUCTIONS} حرف`);
  expect(cleanInstructions("  \r\n# أ\r\n\r\n- ب \n")).toBe("# أ\n\n- ب");
  expect(cleanInstructions(null)).toBe("");
});

it("الردّ: حدّ القناة والنافذة كما في ai_reply_claim", () => {
  expect(sql).toContain(`case t.platform when 'instagram' then ${replyLimit("instagram")} else ${replyLimit("messenger")} end`);
  expect(sql).toContain("interval '24 hours'");
  const now = new Date("2026-12-16T12:00:00Z");
  expect(replyWindowOpen("2026-12-15T12:00:01Z", now)).toBe(true);
  expect(replyWindowOpen("2026-12-15T12:00:00Z", now)).toBe(false);
  expect(replyWindowOpen(null, now)).toBe(false);
});

it("الإجراءات حسب الحالة", () => {
  expect(threadActions("bot", false)).toEqual(["take", "assign", "close"]);
  expect(threadActions("human", false)).toEqual(["take", "giveBack", "assign", "close"]);
  expect(threadActions("human", true)).toEqual(["giveBack", "assign", "close"]);
  expect(threadActions("closed", false)).toEqual(["reopen"]);
  expect(threadActions("new_state", false)).toEqual([]);
});

describe("التأكيد يقول ما طُلب أن يقوله", () => {
  const says = (locale: "ar" | "en", key: "start" | "stop" | "take" | "giveBack" | "reopen" | "assign") => aiText(locale).act[key].lines.join(" ");
  it("بالعربية", () => {
    expect(says("ar", "start")).toContain("سيبدأ الوكيل الردّ تلقائياً على الرسائل الجديدة");
    expect(says("ar", "stop")).toContain("محفوظة هنا بلا ردّ آلي");
    expect(says("ar", "take")).toContain("ردّ واحد من الوكيل كان قيد المعالجة");
    expect(says("ar", "giveBack")).toContain("الرسائل القادمة فقط");
    expect(says("ar", "reopen")).toContain("الرسائل القادمة فقط");
    expect(says("ar", "assign")).toContain("الإسناد وحده لا يوقف الوكيل");
  });
  it("بالإنجليزية", () => {
    expect(says("en", "start")).toContain("start replying automatically to new messages");
    expect(says("en", "stop")).toContain("no automatic reply");
    expect(says("en", "take")).toContain("already being prepared");
    expect(says("en", "giveBack")).toContain("upcoming messages only");
    expect(says("en", "assign")).toContain("does not stop the agent");
  });
  it("التشغيل وحده يطلب إقراراً يُؤشَّر", () => {
    const act = aiText("ar").act;
    expect(act.start.ack).toBeTruthy();
    for (const k of ["stop", "take", "takeFromHuman", "giveBack", "reopen", "assign", "close"] as const) expect(act[k].ack, k).toBeUndefined();
  });
});

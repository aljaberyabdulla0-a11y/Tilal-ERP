import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AGENT_STATES from "../../../../sql/isolated/agent_state_252.json";

// ============================================================
// إجراءات مركز الذكاء بقاعدةٍ وهمية في الذاكرة: لا شبكة ولا Supabase.
// الحارس (auth.ts) وcanSwitchAgent حقيقيّان، وتحتهما جلسةٌ مصطنعة لكل دور.
// ============================================================

type Session = { role: string; role_code: string; mkt?: string; active?: boolean; perms?: Record<string, string[]> } | null;
const ROLES = {
  admin: { role: "admin", role_code: "admin" },
  followup: { role: "followup_manager", role_code: "followup_manager" },
  mktManager: { role: "employee", role_code: "employee", mkt: "مدير التسويق" },
  mktManagerWithRole: { role: "marketing", role_code: "marketing_manager", mkt: "مدير التسويق", perms: { ai_agents: ["manage", "read", "update"] } },
  supervisor: { role: "supervisor", role_code: "supervisor" },
  employee: { role: "employee", role_code: "employee" },
  marketing: { role: "marketing", role_code: "marketing", mkt: "محلل" },
  viewer: { role: "viewer", role_code: "viewer" },
  broker: { role: "broker", role_code: "broker" },
  suspendedAdmin: { role: "admin", role_code: "admin", active: false },
} satisfies Record<string, Session>;

const world = vi.hoisted(() => ({
  session: null as unknown, writes: [] as string[], tables: [] as string[],
  calls: [] as { fn: string; args: unknown; extra: unknown[] }[],
  reply: { data: null, error: null } as { data: unknown; error: unknown },
  revalidated: [] as unknown[][],
  edge: { data: null, error: null } as { data: unknown; error: unknown }, edgeCalls: [] as unknown[][],
}));

vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), cache: <T,>(f: T) => f }));
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => { world.revalidated.push(a); } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const me = world.session as Session;
    const from = (table: string) => {
      world.tables.push(table);
      const eq: Record<string, unknown> = {};
      const one = async () => {
        if (table === "profiles") return { data: me && { role: me.role, role_code: me.role_code }, error: null };
        if (table === "role_permissions") {
          const actions = eq.role_code === me?.role_code ? me?.perms?.[String(eq.module)] : undefined;
          return { data: actions ? { actions } : null, error: null };
        }
        throw new Error(`قراءة غير متوقّعة: ${table}`);
      };
      const q = { select: () => q, eq: (k: string, v: unknown) => { eq[k] = v; return q; }, single: one, maybeSingle: one } as Record<string, unknown>;
      for (const w of ["insert", "update", "upsert", "delete"]) q[w] = () => { world.writes.push(`${table}.${w}`); return q; };
      return q;
    };
    return {
      auth: { getUser: async () => ({ data: { user: me ? { id: "u1" } : null } }) },
      from,
      functions: { invoke: async (...a: unknown[]) => { world.edgeCalls.push(a); return world.edge; } },
      rpc: async (fn: string, args: unknown, ...extra: unknown[]) => {
        if (fn === "my_account_active") return { data: me?.active !== false, error: null };
        if (fn === "my_mkt_role") return { data: me?.mkt ?? null, error: null };
        world.calls.push({ fn, args, extra });
        return world.reply;
      },
    };
  },
}));

import {
  addPage, assignThread, closeThread, rejectDraft, releaseThread, sendReply, setAgentMode, setAgentState, setPageActive, setPageInstructions, takeOverThread,
} from "./actions";

const T = "00000000-0000-4000-8000-000000000001";
const E = "00000000-0000-4000-8000-000000000002";
const A = "00000000-0000-4000-8000-000000000003";
const P = "100000000000001";
const network = vi.fn(() => { throw new Error("نداء خارجي ممنوع"); });

// كل إجراء: نداؤه، والدالّة والمعلمات المتوقّعة حرفياً، وصفّ النجاح كما تعيده القاعدة
const ACTIONS = [
  { name: "تشغيل", run: () => setAgentState(A, "running"), fn: "ai_agent_set_state", args: { p_agent: A, p_status: "running" }, row: { status: "running", mode: "autonomous", runtime_enabled: true } },
  { name: "إيقاف", run: () => setAgentState(A, "stopped"), fn: "ai_agent_set_state", args: { p_agent: A, p_status: "stopped" }, row: { status: "stopped", mode: "autonomous", runtime_enabled: false } },
  { name: "استلام", run: () => takeOverThread(T), fn: "ai_thread_takeover", args: { p_thread: T }, row: { status: "human", user_ref: "SECRET-PSID" } },
  { name: "إرجاع", run: () => releaseThread(T), fn: "ai_thread_release", args: { p_thread: T }, row: { status: "bot", user_ref: "SECRET-PSID" } },
  { name: "إسناد", run: () => assignThread(T, E), fn: "ai_thread_assign", args: { p_thread: T, p_employee: E }, row: { status: "bot", assigned_employee_id: E, user_ref: "SECRET-PSID" } },
  { name: "إلغاء الإسناد", run: () => assignThread(T, null), fn: "ai_thread_assign", args: { p_thread: T, p_employee: null }, row: { status: "bot", assigned_employee_id: null } },
  { name: "إنهاء", run: () => closeThread(T), fn: "ai_thread_close", args: { p_thread: T }, row: { status: "closed", user_ref: "SECRET-PSID" } },
  { name: "تعليمات الصفحة", run: () => setPageInstructions(P, " جديد\r\n- سطر\n", "قديم"), fn: "ai_page_set_instructions", args: { p_page: P, p_instructions: "جديد\n- سطر", p_expected: "قديم" }, row: { page_id: P, persona: "جديد\n- سطر" } },
  { name: "إزالة التعليمات", run: () => setPageInstructions(P, " \n", "قديم"), fn: "ai_page_set_instructions", args: { p_page: P, p_instructions: "", p_expected: "قديم" }, row: { page_id: P, persona: null } },
];
const SWITCH = ACTIONS.slice(0, 2);
const THREAD = ACTIONS.slice(2);
const NEW_PAGE = { integrationId: A, brand: " أبراج لماك ", instagramId: "", projectIds: [T], defaultProjectId: T, assignTo: null };
const NEW_PAGE_ARGS = { p_integration: A, p_brand: "أبراج لماك", p_ig: null, p_projects: [T], p_default_project: T, p_assign_to: null };
// تحتاج ai_agents:update أو manage، كالتشغيل
const MANAGE = [
  { name: "وضع الموافقة", run: () => setAgentMode(A, "supervised"), fn: "ai_agent_set_mode", args: { p_agent: A, p_mode: "supervised" }, row: { mode: "supervised" } },
  { name: "إضافة صفحة", run: () => addPage(NEW_PAGE), fn: "ai_page_add", args: NEW_PAGE_ARGS, row: { page_id: P, is_active: false } },
  { name: "تفعيل صفحة", run: () => setPageActive(P, true), fn: "ai_page_set_active", args: { p_page: P, p_active: true }, row: { page_id: P, is_active: true } },
];
const REJECT = { name: "رفض مسودّة", run: () => rejectDraft(E), fn: "ai_draft_reject", args: { p_reply: E }, row: { id: E, status: "rejected" } };

beforeEach(() => {
  Object.assign(world, { session: ROLES.admin, writes: [], tables: [], calls: [], revalidated: [], reply: { data: null, error: null }, edge: { data: { ok: true, state: "sent" }, error: null }, edgeCalls: [] });
  network.mockClear();
  vi.stubGlobal("fetch", network);
});
const untouched = () => { expect(world.calls).toEqual([]); expect(world.edgeCalls).toEqual([]); expect(world.revalidated).toEqual([]); };

describe("الطلب الصحيح", () => {
  it.each([...ACTIONS, ...MANAGE, REJECT])("$name: دالّتها وحدها بالمعلمات المتوقّعة فقط، والنتيجة بلا بيانات", async (a) => {
    world.reply = { data: a.row, error: null };
    expect(await a.run()).toEqual({ ok: true });
    expect(world.calls).toEqual([{ fn: a.fn, args: a.args, extra: [] }]);
    expect(world.revalidated).toEqual([["/dashboard/ai", "layout"]]);
    expect(world.writes).toEqual([]);
    expect(network).not.toHaveBeenCalled();
  });

  it("أسماء المعلمات تطابق توقيعات 237 و250–252", () => {
    const sql = ["237_ai_foundation", "250_ai_page_instructions", "251_ai_pages", "252_ai_replies"].map((f) => readFileSync(join(__dirname, `../../../../sql/${f}.sql`), "utf8")).join("\n");
    for (const a of [...ACTIONS, ...MANAGE, REJECT]) {
      const signature = new RegExp(`function public\\.${a.fn}\\(([^)]*)\\)`).exec(sql)?.[1] ?? "";
      const params = signature.split(",").map((p) => p.trim().split(/\s+/)[0]);
      for (const k of Object.keys(a.args)) expect(params, a.fn).toContain(k);
      // ما لا يُرسَل له قيمة افتراضية في القاعدة
      for (const p of signature.split(",").filter((x) => !Object.keys(a.args).includes(x.trim().split(/\s+/)[0]))) expect(p, a.fn).toContain("default null");
    }
  });
});

describe("غير المخوّل يُرفض قبل القاعدة", () => {
  it.each(["supervisor", "employee", "marketing", "viewer", "broker", "suspendedAdmin"] as const)("%s: كل الإجراءات", async (who) => {
    world.session = ROLES[who];
    for (const a of ACTIONS) expect(await a.run(), a.name).toEqual({ ok: false, error: "forbidden" });
    untouched();
  });
  it("بلا جلسة", async () => {
    world.session = null;
    for (const a of ACTIONS) expect(await a.run(), a.name).toEqual({ ok: false, error: "signed_out" });
    untouched();
  });
  it.each(["mktManager", "followup"] as const)("%s: إجراءات المحادثات وتعليمات الصفحة نعم، والتشغيل والإيقاف لا", async (who) => {
    world.session = ROLES[who];
    for (const a of SWITCH) expect(await a.run(), a.name).toEqual({ ok: false, error: "forbidden" });
    untouched();
    for (const a of THREAD) { world.reply = { data: a.row, error: null }; expect(await a.run(), a.name).toEqual({ ok: true }); }
  });
  it("مدير تسويق برمز دور يملك ai_agents:update يشغّل ويوقف", async () => {
    world.session = ROLES.mktManagerWithRole;
    for (const a of SWITCH) { world.reply = { data: a.row, error: null }; expect(await a.run(), a.name).toEqual({ ok: true }); }
  });
  it("القاعدة ترفض ولو مرّ الحارس", async () => {
    world.reply = { data: null, error: { code: "42501", message: "لا صلاحية لاستلام المحادثات." } };
    expect(await takeOverThread(T)).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("الوضع والصفحات والردّ", () => {
  it.each(["supervisor", "employee", "marketing", "viewer", "broker", "suspendedAdmin"] as const)("%s: كلّها مرفوضة", async (who) => {
    world.session = ROLES[who];
    for (const run of [...MANAGE.map((a) => a.run), REJECT.run, () => sendReply(T, "x", null), () => sendReply(T, "x", E)]) expect(await run()).toEqual({ ok: false, error: "forbidden" });
    untouched();
  });
  it("بلا جلسة", async () => {
    world.session = null;
    for (const run of [...MANAGE.map((a) => a.run), REJECT.run, () => sendReply(T, "x", null)]) expect(await run()).toEqual({ ok: false, error: "signed_out" });
    untouched();
  });
  it.each(["mktManager", "followup"] as const)("%s: يردّ ويراجع المسودّات، ولا يغيّر الوضع ولا الصفحات", async (who) => {
    world.session = ROLES[who];
    for (const a of MANAGE) expect(await a.run(), a.name).toEqual({ ok: false, error: "forbidden" });
    untouched();
    world.reply = { data: REJECT.row, error: null };
    expect(await REJECT.run()).toEqual({ ok: true });
    expect(await sendReply(T, "x", null)).toEqual({ ok: true });
  });
  it("ai_agents:update بلا manage: الصفحات نعم والوضع لا", async () => {
    world.session = { role: "employee", role_code: "x", mkt: "مدير التسويق", perms: { ai_agents: ["update"] } };
    expect(await MANAGE[0].run()).toEqual({ ok: false, error: "forbidden" });
    world.reply = { data: MANAGE[2].row, error: null };
    expect(await MANAGE[2].run()).toEqual({ ok: true });
  });
  it("مدخلات غير صالحة لا تصل القاعدة", async () => {
    for (const m of ["manual", "", null, true] as never[]) expect(await setAgentMode(A, m)).toEqual({ ok: false, error: "bad_input" });
    for (const v of ["yes", null, 1] as never[]) expect(await setPageActive(P, v)).toEqual({ ok: false, error: "bad_input" });
    for (const p of [{ brand: 5 }, { integrationId: "1" }, { instagramId: "@tilal" }, { projectIds: ["x"] }, { projectIds: null }, { defaultProjectId: "x" }, { assignTo: "" }]) {
      expect(await addPage({ ...NEW_PAGE, ...p } as never), JSON.stringify(p)).toEqual({ ok: false, error: "bad_input" });
    }
    for (const v of [undefined, null] as never[]) expect(await addPage(v)).toEqual({ ok: false, error: "bad_input" });
    for (const t of ["", "  ", null, 5, {}] as never[]) expect(await sendReply(T, t, null)).toEqual({ ok: false, error: "bad_input" });
    expect(await sendReply("x", "نصّ", null)).toEqual({ ok: false, error: "bad_input" });
    expect(await sendReply(T, "نصّ", "x")).toEqual({ ok: false, error: "bad_input" });
    untouched();
  });
  it("كل المشاريع = null", async () => {
    await addPage({ ...NEW_PAGE, projectIds: [] });
    expect(world.calls[0].args).toMatchObject({ p_projects: null });
  });

  it("الإرسال: دالّة الحافة وحدها، بالنصّ والمسودّة، مرّة واحدة", async () => {
    expect(await sendReply(T, " نصّ ", E)).toEqual({ ok: true });
    expect(world.edgeCalls).toEqual([["social-agent-reply", { body: { thread_id: T, text: "نصّ", reply_id: E } }]]);
    expect(world.calls).toEqual([]);
    expect(world.revalidated).toHaveLength(1);
  });
  it.each([
    ["القاعدة رفضت", { data: { ok: false, error: { code: "P0001", message: "انتهت نافذة الردّ: مضت 24 ساعة" } }, error: null }, "window_closed"],
    ["Meta رفضت", { data: { ok: false, error: { code: "meta_refused", message: "Meta 400" } }, error: null }, "meta_refused"],
    ["Meta انقطعت", { data: { ok: false, error: { code: "meta_unknown", message: "x" } }, error: null }, "send_unknown"],
    ["ردّ غير مفهوم", { data: null, error: null }, "send_unknown"],
    ["الدالّة غير منشورة", { data: null, error: { context: { status: 404 } } }, "not_installed"],
    ["الجلسة منتهية", { data: null, error: { context: { status: 401 } } }, "signed_out"],
    ["عطل في الدالّة", { data: null, error: { context: { status: 500 } } }, "send_unknown"],
    ["لا شبكة", { data: null, error: new Error("fetch failed") }, "send_unknown"],
  ])("%s ⇒ لا يُدّعى النجاح", async (_n, edge, want) => {
    world.edge = edge;
    expect(await sendReply(T, "نصّ", null)).toEqual({ ok: false, error: want });
    expect(world.revalidated).toHaveLength(1);
  });
});

describe("مدخلات لا تأتي من الواجهة", () => {
  const bad = [undefined, null, "", "1", "x' or 1=1", { id: T }, [T], `${T} `] as never[];
  it("معرّف غير صالح لا يصل القاعدة", async () => {
    for (const v of bad) {
      for (const run of [() => takeOverThread(v), () => releaseThread(v), () => closeThread(v), () => assignThread(v, E), () => setAgentState(v, "stopped")]) {
        expect(await run()).toEqual({ ok: false, error: "bad_input" });
      }
      if (v !== null) expect(await assignThread(T, v)).toEqual({ ok: false, error: "bad_input" });
    }
    untouched();
  });
  it("تعليمات الصفحة: معرّف أو نصّ غير صالح، أو نصّ أطول من الحدّ", async () => {
    for (const v of [...bad, "12", "10000000000000x"] as never[]) expect(await setPageInstructions(v, "x", null)).toEqual({ ok: false, error: "bad_input" });
    for (const v of [undefined, null, 1, {}, ["x"]] as never[]) expect(await setPageInstructions(P, v, null)).toEqual({ ok: false, error: "bad_input" });
    for (const v of [undefined, 1, {}] as never[]) expect(await setPageInstructions(P, "x", v)).toEqual({ ok: false, error: "bad_input" });
    expect(await setPageInstructions(P, "x".repeat(6001), null)).toEqual({ ok: false, error: "too_long" });
    untouched();
  });
  it("حالة غير التشغيل والإيقاف مرفوضة", async () => {
    for (const s of ["paused", "autonomous", "", null, true] as never[]) expect(await setAgentState(A, s)).toEqual({ ok: false, error: "bad_input" });
    untouched();
  });
});

describe("النتيجة لا تُدّعى", () => {
  // الصفوف مأخوذة من الدالّة نفسها: npm run test:sql252 يفشل إن اختلف ما تعيده عن هذا الملفّ
  it.each(AGENT_STATES)("ما تعيده القاعدة فعلاً: $asked والوضع $mode", async ({ asked, ...row }) => {
    world.reply = { data: row, error: null };
    const works = asked === "stopped" || row.mode !== "manual";
    expect(await setAgentState(A, asked as "running" | "stopped")).toEqual(works ? { ok: true } : { ok: false, error: "not_applied" });
  });
  it("التشغيل بموافقة موظف نجاحٌ ومفتاح الإرسال التلقائي مطفأ", async () => {
    expect(AGENT_STATES).toContainEqual({ asked: "running", status: "running", mode: "supervised", runtime_enabled: false });
    world.reply = { data: { status: "running", mode: "supervised", runtime_enabled: false }, error: null };
    expect(await setAgentState(A, "running")).toEqual({ ok: true });
  });
  it("التشغيل لم يصل المفتاح الفعلي، أو وصل ما لا يوافق الوضع", async () => {
    for (const [mode, runtime_enabled] of [["autonomous", false], ["supervised", true], ["manual", true], [undefined, true], [undefined, false]]) {
      world.reply = { data: { status: "running", mode, runtime_enabled }, error: null };
      expect(await setAgentState(A, "running"), `${mode}/${runtime_enabled}`).toEqual({ ok: false, error: "not_applied" });
    }
  });
  it("الإيقاف والمفتاح ما زال يعمل", async () => {
    world.reply = { data: { status: "stopped", mode: "autonomous", runtime_enabled: true }, error: null };
    expect(await setAgentState(A, "stopped")).toEqual({ ok: false, error: "not_applied" });
  });
  it("تعليماتٌ عدّلها غيرك: تُرفض، والصفحة تُحدَّث ليظهر نصّه", async () => {
    world.reply = { data: null, error: { code: "P0001", message: "تغيّرت التعليمات بعد فتحها للتعديل." } };
    expect(await setPageInstructions(P, "نصّي", "قديم")).toEqual({ ok: false, error: "instructions_changed" });
    expect(world.revalidated).toHaveLength(1);
  });
  it("ردٌّ فارغ ليس نجاحاً", async () => {
    for (const a of ACTIONS.filter((x) => x.name !== "إلغاء الإسناد")) expect(await a.run(), a.name).toEqual({ ok: false, error: "not_applied" });
  });
  it("الخطأ رمزٌ بلا نصّ القاعدة، والصفحة تُحدَّث لتظهر الحالة الفعلية", async () => {
    world.reply = { data: null, error: { code: "P0001", message: "internal detail SECRET" } };
    const r = await closeThread(T);
    expect(r).toEqual({ ok: false, error: "failed" });
    expect(world.revalidated).toHaveLength(1);
  });
});

it("لا قراءة من الإجراءات إلا للصلاحية", async () => {
  for (const s of Object.values(ROLES)) { world.session = s; for (const a of ACTIONS) await a.run(); }
  expect(Array.from(new Set(world.tables)).sort()).toEqual(["profiles", "role_permissions"]);
  expect(world.writes).toEqual([]);
  expect(network).not.toHaveBeenCalled();
});

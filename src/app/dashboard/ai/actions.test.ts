import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
      rpc: async (fn: string, args: unknown, ...extra: unknown[]) => {
        if (fn === "my_account_active") return { data: me?.active !== false, error: null };
        if (fn === "my_mkt_role") return { data: me?.mkt ?? null, error: null };
        world.calls.push({ fn, args, extra });
        return world.reply;
      },
    };
  },
}));

import { assignThread, closeThread, releaseThread, setAgentState, takeOverThread } from "./actions";

const T = "00000000-0000-4000-8000-000000000001";
const E = "00000000-0000-4000-8000-000000000002";
const A = "00000000-0000-4000-8000-000000000003";
const network = vi.fn(() => { throw new Error("نداء خارجي ممنوع"); });

// كل إجراء: نداؤه، والدالّة والمعلمات المتوقّعة حرفياً، وصفّ النجاح كما تعيده القاعدة
const ACTIONS = [
  { name: "تشغيل", run: () => setAgentState(A, "running"), fn: "ai_agent_set_state", args: { p_agent: A, p_status: "running" }, row: { status: "running", runtime_enabled: true } },
  { name: "إيقاف", run: () => setAgentState(A, "stopped"), fn: "ai_agent_set_state", args: { p_agent: A, p_status: "stopped" }, row: { status: "stopped", runtime_enabled: false } },
  { name: "استلام", run: () => takeOverThread(T), fn: "ai_thread_takeover", args: { p_thread: T }, row: { status: "human", user_ref: "SECRET-PSID" } },
  { name: "إرجاع", run: () => releaseThread(T), fn: "ai_thread_release", args: { p_thread: T }, row: { status: "bot", user_ref: "SECRET-PSID" } },
  { name: "إسناد", run: () => assignThread(T, E), fn: "ai_thread_assign", args: { p_thread: T, p_employee: E }, row: { status: "bot", assigned_employee_id: E, user_ref: "SECRET-PSID" } },
  { name: "إلغاء الإسناد", run: () => assignThread(T, null), fn: "ai_thread_assign", args: { p_thread: T, p_employee: null }, row: { status: "bot", assigned_employee_id: null } },
  { name: "إنهاء", run: () => closeThread(T), fn: "ai_thread_close", args: { p_thread: T }, row: { status: "closed", user_ref: "SECRET-PSID" } },
];
const SWITCH = ACTIONS.slice(0, 2);
const THREAD = ACTIONS.slice(2);

beforeEach(() => {
  Object.assign(world, { session: ROLES.admin, writes: [], tables: [], calls: [], revalidated: [], reply: { data: null, error: null } });
  network.mockClear();
  vi.stubGlobal("fetch", network);
});
const untouched = () => { expect(world.calls).toEqual([]); expect(world.revalidated).toEqual([]); };

describe("الطلب الصحيح", () => {
  it.each(ACTIONS)("$name: دالّتها وحدها بالمعلمات المتوقّعة فقط، والنتيجة بلا بيانات", async (a) => {
    world.reply = { data: a.row, error: null };
    expect(await a.run()).toEqual({ ok: true });
    expect(world.calls).toEqual([{ fn: a.fn, args: a.args, extra: [] }]);
    expect(world.revalidated).toEqual([["/dashboard/ai", "layout"]]);
    expect(world.writes).toEqual([]);
    expect(network).not.toHaveBeenCalled();
  });

  it("أسماء المعلمات تطابق توقيعات 237", () => {
    const sql = readFileSync(join(__dirname, "../../../../sql/237_ai_foundation.sql"), "utf8");
    for (const a of ACTIONS) {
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
  it.each(["mktManager", "followup"] as const)("%s: إجراءات المحادثات نعم، والتشغيل والإيقاف لا", async (who) => {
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
  it("حالة غير التشغيل والإيقاف مرفوضة", async () => {
    for (const s of ["paused", "autonomous", "", null, true] as never[]) expect(await setAgentState(A, s)).toEqual({ ok: false, error: "bad_input" });
    untouched();
  });
});

describe("النتيجة لا تُدّعى", () => {
  it("التشغيل لم يصل المفتاح الفعلي (الوضع يدوي)", async () => {
    world.reply = { data: { status: "running", runtime_enabled: false }, error: null };
    expect(await setAgentState(A, "running")).toEqual({ ok: false, error: "not_applied" });
  });
  it("الإيقاف والمفتاح ما زال يعمل", async () => {
    world.reply = { data: { status: "stopped", runtime_enabled: true }, error: null };
    expect(await setAgentState(A, "stopped")).toEqual({ ok: false, error: "not_applied" });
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

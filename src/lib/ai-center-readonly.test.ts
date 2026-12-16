import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PLATFORMS, THREAD_STATUSES } from "./ai-center";

// ============================================================
// عقد مركز الذكاء: كل ملفّ يقرأ ولا يكتب، إلا ملفّ إجراءات واحداً لا ينادي
// إلا الدوالّ المسمّاة في ALLOWED. لا استثناء من بقيّة القواعد، حتى له.
// الاختبار يقرأ ملفّات القسم نفسها، فأي إضافةٍ تكتب أو تتّصل بالخارج
// تُسقطه قبل أن تصل إلى الإنتاج. رفع القيد قرارٌ يُعدَّل هنا صراحةً.
// ============================================================
const ROOT = resolve(__dirname, "../..");
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

const files = [
  ...walk(join(ROOT, "src/app/dashboard/ai")),
  ...walk(join(ROOT, "src/components/ai-center")),
  ...["ai-center.ts", "ai-center-i18n.ts", "ai-center-server.ts", "ai-center-actions.ts"].map((f) => join(ROOT, "src/lib", f)),
].filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."));

// التعليقات تذكر ما لا نفعله — تُحذف قبل الفحص
const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
const rel = (f: string) => relative(ROOT, f).replace(/\\/g, "/");

// الاستثناء الوحيد: هذا الملفّ، وهذه الأسماء. كل إجراءٍ ودالّته في قاعدة البيانات.
const ACTIONS_FILE = "src/app/dashboard/ai/actions.ts";
const ALLOWED = {
  setAgentState: "ai_agent_set_state",
  setPageInstructions: "ai_page_set_instructions",
  setAgentMode: "ai_agent_set_mode",
  addPage: "ai_page_add",
  setPageActive: "ai_page_set_active",
  rejectDraft: "ai_draft_reject",
  takeOverThread: "ai_thread_takeover",
  releaseThread: "ai_thread_release",
  assignThread: "ai_thread_assign",
  closeThread: "ai_thread_close",
};
// الإجراء الوحيد الذي يصل زبوناً، ودالّة الحافة الوحيدة التي ترسل. هي تنادي ai_reply_claim بجلسة الموظف.
const SENDER = { action: "sendReply", fn: "social-agent-reply" };
const ACTIONS = [...Object.keys(ALLOWED), SENDER.action];
const EXEMPT = new Set(["rpc", "إجراء خادم", "دالّة حافة أو تخزين أو اشتراك"]);

const FORBIDDEN: [string, RegExp][] = [
  ["كتابة في القاعدة", /\.(insert|update|upsert|delete)\s*\(/],
  ["rpc", /\brpc\b/],
  ["دالّة حافة أو تخزين أو اشتراك", /\.functions\b|\.storage\b|\.channel\s*\(/],
  ["طلب شبكة مباشر", /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/],
  ["إجراء خادم", /["']use server["']/],
  ["مفتاح الخدمة أو متغيّر بيئة", /service_role|SERVICE_ROLE|process\.env/],
  ["Meta أو نموذج ذكاء", /graph\.facebook|api\.anthropic|@anthropic-ai/],
  ["نموذج يرسل", /method=["']post["']|formAction/i],
  ["عميل Supabase في المتصفح", /supabase\/client/],
];

describe("مركز الذكاء: قراءة فقط", () => {
  it("الملفّات موجودة", () => expect(files.length).toBeGreaterThanOrEqual(16));

  it.each(files.map((f) => [rel(f), f]))("%s", (_name, f) => {
    const src = code(f);
    for (const [what, re] of FORBIDDEN) {
      if (rel(f) === ACTIONS_FILE && EXEMPT.has(what)) continue;
      expect(re.test(src), what).toBe(false);
    }
  });

  it("الجداول المقروءة: جداول الوكيل والـCRM المرتبط وأسماء الموظفين وصلاحية صاحب الجلسة والمسودّات وتكاملات Meta وحدها", () => {
    const used = new Set(files.flatMap((f) => Array.from(code(f).matchAll(/\.from\(\s*["'](\w+)["']/g)).map((m) => m[1])));
    expect(Array.from(used).sort()).toEqual([
      "ai_agents", "ai_replies", "clients", "crm_lead_intake", "employees", "mkt_integrations", "profiles", "projects", "role_permissions",
      "social_agent_messages", "social_agent_pages", "social_agent_settings", "social_agent_threads",
    ]);
  });

  it("من employees الاسم وحده", () => {
    const server = code(join(ROOT, "src/lib/ai-center-server.ts"));
    expect(Array.from(server.matchAll(/\.from\("employees"\)\.select\("([^"]*)"\)/g)).map((m) => m[1])).toEqual(["id, full_name", "id, full_name"]);
  });

  it("لا «آخر تعديل» من updated_at: القاعدة لا تحدّثه عند الإيقاف", () => {
    for (const f of files) expect(code(f), rel(f)).not.toContain("updated_at");
  });

  it("معرّف الزبون عند Meta لا يُطلب", () => {
    for (const f of files) expect(code(f)).not.toContain("user_ref");
  });

  it("المتصفح يستلم التنقّل وأزرار التحكّم والمحرّرات وحدها: لا قراءات", () => {
    expect(files.filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8"))).map(rel).sort())
      .toEqual(["src/app/dashboard/ai/ai-nav.tsx", "src/components/ai-center/add-page.tsx", "src/components/ai-center/controls.tsx", "src/components/ai-center/page-instructions.tsx", "src/components/ai-center/pending-nav.tsx", "src/components/ai-center/reply-box.tsx", "src/components/ai-center/scroll-to-latest.tsx"]);
  });

  it("لا جلب مسبق لروابط القوائم: كل رابطٍ ظاهر كان يشغّل استعلامات الصفحة كاملة", () => {
    for (const f of files.filter((x) => !x.includes("ai-nav"))) {
      for (const tag of code(f).match(/<Link\b[^>]*>/g) ?? []) {
        if (/dashboard\/ai|href=\{href\}/.test(tag)) expect(tag, rel(f)).toContain("prefetch={false}");
      }
    }
  });

  it("لكل شاشة ملفّ تحميلها، فلا يظهر هيكل شاشةٍ في أخرى", () => {
    for (const d of ["(overview)", "inbox", "agents", "activity"]) expect(existsSync(join(ROOT, "src/app/dashboard/ai", d, "loading.tsx")), d).toBe(true);
    expect(existsSync(join(ROOT, "src/app/dashboard/ai/loading.tsx"))).toBe(false);
  });

  it("لا مسار API للقسم", () => {
    expect(existsSync(join(ROOT, "src/app/api/ai"))).toBe(false);
    expect(files.filter((f) => /route\.tsx?$/.test(f))).toEqual([]);
  });
});

describe("الإجراءات المسموحة", () => {
  const src = code(join(ROOT, ACTIONS_FILE));
  // جسم كل دالّة مصدَّرة حتى التي بعدها
  const bodies = new Map(src.split(/^export /m).slice(1).map((b) => [/^async function (\w+)/.exec(b)?.[1] ?? b.slice(0, 40), b]));

  it("المصدَّر هو الإجراءات المسمّاة لا غير", () => {
    expect(Array.from(bodies.keys()).sort()).toEqual([...ACTIONS].sort());
    expect(/^\s*["']use server["'];/.test(src)).toBe(true);
    expect(src.match(/["']use server["']/g)).toHaveLength(1);
  });

  it("كل إجراء ينادي دالّته وحدها، باسمٍ مكتوبٍ نصّاً، مرّة واحدة", () => {
    for (const [action, fn] of Object.entries(ALLOWED)) {
      expect(Array.from(bodies.get(action)!.matchAll(/\brpc\b\W*(\w*)/g)).map((m) => m[1]), action).toEqual([fn]);
    }
    // ولا نداء خارجها، ولا باسمٍ محسوب
    expect(src.match(/\brpc\b/g)).toHaveLength(Object.keys(ALLOWED).length);
    expect(src.match(/\.rpc\("ai_[a-z_]+", \{\s*p_/g)).toHaveLength(Object.keys(ALLOWED).length);
  });

  it("الإرسال لزبون من sendReply وحده، بدالّة الحافة المسمّاة وحدها", () => {
    expect(src.match(/\.functions\b/g)).toHaveLength(1);
    expect(src).not.toMatch(/\.storage\b|\.channel\s*\(/);
    expect(bodies.get(SENDER.action)).toContain(`.functions.invoke("${SENDER.fn}", {`);
    expect(bodies.get(SENDER.action)).not.toMatch(/\brpc\b/);
    const edge = readFileSync(join(ROOT, `supabase/functions/${SENDER.fn}/index.ts`), "utf8");
    expect(edge.indexOf('asEmployee.rpc("ai_reply_claim"')).toBeGreaterThan(-1);
    expect(edge.indexOf('asEmployee.rpc("ai_reply_claim"')).toBeLessThan(edge.indexOf("fetch(`${GRAPH}"));
  });

  it("كل إجراء يفحص الصلاحية قبل النداء", () => {
    for (const [action, body] of Array.from(bodies)) {
      expect(body.indexOf("refusal("), action).toBeGreaterThan(-1);
      expect(body.indexOf("refusal("), action).toBeLessThan(body.search(/\.rpc\(|\.functions\./));
    }
    for (const [action, check] of [["setAgentState", "canSwitchAgent()"], ["addPage", "canSwitchAgent()"], ["setPageActive", "canSwitchAgent()"], ["setAgentMode", "canManageAgent()"]]) {
      const body = bodies.get(action)!;
      expect(body.indexOf(check), action).toBeGreaterThan(-1);
      expect(body.indexOf(check), action).toBeLessThan(body.indexOf(".rpc("));
    }
  });

  it("لا قراءة ولا كتابة مباشرة على جدول في ملفّ الإجراءات", () => {
    expect(src).not.toMatch(/\.from\s*\(|\.schema\s*\(/);
  });

  it("لا يستورد الإجراءات إلا ملفّات الأزرار والمحرّرات", () => {
    expect(files.filter((f) => /from ["'][^"']*\/actions["']/.test(code(f))).map(rel).sort()).toEqual(["add-page", "controls", "page-instructions", "reply-box"].map((n) => `src/components/ai-center/${n}.tsx`));
    const outside = walk(join(ROOT, "src")).filter((f) => /\.tsx?$/.test(f) && !files.includes(f) && !f.includes(".test.") && readFileSync(f, "utf8").includes("dashboard/ai/actions"));
    expect(outside.map(rel)).toEqual([]);
  });

  it("الدوالّ معرَّفة في 237 و250–252 وممنوحة للمستخدم المسجَّل", () => {
    const sql = ["237_ai_foundation", "250_ai_page_instructions", "251_ai_pages", "252_ai_replies"].map((f) => readFileSync(join(ROOT, `sql/${f}.sql`), "utf8")).join("\n");
    for (const fn of Object.values(ALLOWED)) {
      expect(sql).toContain(`create or replace function public.${fn}(`);
      expect(sql).toMatch(new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\)\\s+to authenticated;`));
    }
  });
});

describe("المرايا مع القاعدة", () => {
  const foundation = readFileSync(join(ROOT, "sql/237_ai_foundation.sql"), "utf8").replace(/\r/g, "");
  it("canSwitchAgent يطابق ما تفحصه ai_agent_set_state", () => {
    const body = /function public\.ai_agent_set_state\([\s\S]*?\nend \$\$;/.exec(foundation)?.[0] ?? "";
    expect(body).toContain("has_permission('ai_agents'");
    expect(body).toMatch(/has_permission\('ai_agents',\s*'update'\)/);
  });

  it("تعليمات الصفحة: الدالّة تفحص حارس الشاشة نفسه، وما تكتبه هو ما يقرؤه الوكيل", () => {
    const sql = readFileSync(join(ROOT, "sql/250_ai_page_instructions.sql"), "utf8");
    expect(sql).toContain("my_account_active()");
    expect(sql).toContain("public.can_manage_lead_intake()");
    expect(Array.from(sql.matchAll(/^\s*update public\.(\w+) set (\w+) =/gm)).map((m) => [m[1], m[2]])).toEqual([["social_agent_pages", "persona"]]);
    expect(readFileSync(join(ROOT, "supabase/functions/social-agent/index.ts"), "utf8")).toContain("${page.persona}");
  });

  const core = readFileSync(join(ROOT, "sql/235s_social_agent_core.sql"), "utf8");
  const list = (col: string) => Array.from((new RegExp(`${col} in \\(([^)]*)\\)`).exec(core)?.[1] ?? "").matchAll(/'(\w+)'/g)).map((m) => m[1]);

  it("الحالات والقنوات تطابق CHECK", () => {
    expect(list("status")).toEqual([...THREAD_STATUSES]);
    expect(list("platform")).toEqual([...PLATFORMS]);
  });

  it("حارس الشاشة يطابق can_manage_lead_intake()", () => {
    const sql = readFileSync(join(ROOT, "sql/218_lead_intake_hub.sql"), "utf8").replace(/\r/g, "");
    const body = /function public\.can_manage_lead_intake\(\)[\s\S]*?\$\$\s*([\s\S]*?)\$\$/.exec(sql)?.[1].trim();
    expect(body).toBe("select public.is_admin() or public.is_followup_manager() or public.is_marketing_manager();");
    const auth = readFileSync(join(ROOT, "src/lib/auth.ts"), "utf8");
    // isMarketingManager يشمل المدير
    expect(auth).toMatch(/canManageLeadIntake[\s\S]{0,120}isFollowupManager\(\)\) \|\| \(await isMarketingManager\(\)\)/);
  });
});

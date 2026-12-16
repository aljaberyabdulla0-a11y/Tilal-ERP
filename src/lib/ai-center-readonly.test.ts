import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PLATFORMS, THREAD_STATUSES } from "./ai-center";

// ============================================================
// عقد النسخة الأولى: مركز الذكاء يقرأ ولا يكتب.
// الاختبار يقرأ ملفّات القسم نفسها، فأي إضافةٍ تكتب أو تتّصل بالخارج
// تُسقطه قبل أن تصل إلى الإنتاج. رفع القيد قرارٌ يُعدَّل هنا صراحةً.
// ============================================================
const ROOT = resolve(__dirname, "../..");
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

const files = [
  ...walk(join(ROOT, "src/app/dashboard/ai")),
  ...walk(join(ROOT, "src/components/ai-center")),
  ...["ai-center.ts", "ai-center-i18n.ts", "ai-center-server.ts"].map((f) => join(ROOT, "src/lib", f)),
].filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."));

// التعليقات تذكر ما لا نفعله — تُحذف قبل الفحص
const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "");
const rel = (f: string) => relative(ROOT, f).replace(/\\/g, "/");

const FORBIDDEN: [string, RegExp][] = [
  ["كتابة في القاعدة", /\.(insert|update|upsert|delete)\s*\(/],
  ["rpc", /\.rpc\s*\(/],
  ["دالّة حافة أو تخزين أو اشتراك", /\.functions\b|\.storage\b|\.channel\s*\(/],
  ["طلب شبكة مباشر", /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/],
  ["إجراء خادم", /["']use server["']/],
  ["مفتاح الخدمة أو متغيّر بيئة", /service_role|SERVICE_ROLE|process\.env/],
  ["Meta أو نموذج ذكاء", /graph\.facebook|api\.anthropic|@anthropic-ai/],
  ["نموذج يرسل", /method=["']post["']|formAction/i],
  ["عميل Supabase في المتصفح", /supabase\/client/],
];

describe("مركز الذكاء: قراءة فقط", () => {
  it("الملفّات موجودة", () => expect(files.length).toBeGreaterThanOrEqual(13));

  it.each(files.map((f) => [rel(f), f]))("%s", (_name, f) => {
    const src = code(f);
    for (const [what, re] of FORBIDDEN) expect(re.test(src), what).toBe(false);
  });

  it("الجداول المقروءة: جداول الوكيل الأربعة والـCRM المرتبط وأسماء الموظفين وحدها", () => {
    const used = new Set(files.flatMap((f) => Array.from(code(f).matchAll(/\.from\(\s*["'](\w+)["']/g)).map((m) => m[1])));
    expect(Array.from(used).sort()).toEqual([
      "clients", "crm_lead_intake", "employees", "projects",
      "social_agent_messages", "social_agent_pages", "social_agent_settings", "social_agent_threads",
    ]);
  });

  it("من employees الاسم وحده", () => {
    const server = code(join(ROOT, "src/lib/ai-center-server.ts"));
    expect(Array.from(server.matchAll(/\.from\("employees"\)\.select\("([^"]*)"\)/g)).map((m) => m[1])).toEqual(["id, full_name"]);
  });

  it("لا «آخر تعديل» من updated_at: القاعدة لا تحدّثه عند الإيقاف", () => {
    for (const f of files) expect(code(f), rel(f)).not.toContain("updated_at");
  });

  it("معرّف الزبون عند Meta لا يُطلب", () => {
    for (const f of files) expect(code(f)).not.toContain("user_ref");
  });

  it("المتصفح يستلم التنقّل وحده: لا بيانات ولا قراءات", () => {
    expect(files.filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8"))).map(rel).sort())
      .toEqual(["src/app/dashboard/ai/ai-nav.tsx", "src/components/ai-center/pending-nav.tsx", "src/components/ai-center/scroll-to-latest.tsx"]);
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

describe("المرايا مع القاعدة", () => {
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

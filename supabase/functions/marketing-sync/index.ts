// ============================================================
// marketing-sync — مزامنة منصّات الإعلان (sql/126)
//
// لماذا دالّة حافّة؟ مفتاح المنصّة في Vault، ولا يقرؤه إلا service_role
// (mkt_integration_secret). فالدالّة تقرؤه هنا ولا يصل متصفّحاً ولا Vercel.
//
// الأنماط:
//   { mode: "manual", integration_id }  — «زامن الآن»، بجلسة مستخدم
//                                          يملك الكتابة في التسويق
//   { mode: "scheduled" }               — كل تكامل فعّال حان دوره، بترويسة
//                                          x-cron-secret (السرّ في Vault، sql/200)
//   { mode: "subscribe_page", integration_id } — اشتراك صفحة التكامل بليدات
//                                          النماذج (leadgen)، لمدير التسويق
//
// 246: the integration must be active and not a candidate, in every mode (refusal()). This is checked HERE,
// on the row read with service_role, before mkt_sync_begin, Vault (mkt_integration_secret) or any request to Meta.
// Hiding the buttons in the UI is not the protection. A direct API request with a candidate's or a disabled
// integration's id gets 403 with nothing read or sent. Before 246 is applied (no is_candidate column) the
// field is undefined and only is_active applies, as before.
//
// الموصّل الجاهز: Meta (رؤى الإعلانات اليومية لآخر ٧ أيام على مستوى
// الإعلان). يُنشئ الحملات الإعلانية ومجموعاتها وإعلاناتها في
// mkt_ad_objects، ويربط الحملة الإعلانية بحملة تلال حين يكون رمز حملة
// تلال رقمَها عند ميتا، أو يحمل اسمها رمزها (cmp-0001)، أو يُضبط ربطها
// في mapping.campaigns. والمصروف بالدينار بسعر mapping.usd_rate (أو 1520).
// ثم المقاييس عبر mkt_import_metrics — المسار نفسه لاستيراد CSV.
//
// كل محاولة صفٌّ في mkt_sync_logs (بدأ/اكتمل/فشل/إعادة محاولة)، وثلاث
// محاولات بمهلة متزايدة. ولا يُكتب في السجلّ رمزٌ ولا حمولة.
//
// المتغيّرات: SUPABASE_URL، SUPABASE_SERVICE_ROLE_KEY، SUPABASE_ANON_KEY
// (تلقائية). MKT_CRON_SECRET اختياري — المجدول يتحقّق بسرّ Vault.
// النشر: supabase functions deploy marketing-sync --no-verify-jwt
//   (المجدول بلا JWT؛ الدالّة تتحقّق بنفسها: السرّ، أو can_write_marketing
//    بجلسة المستخدم — والجلسة الفارغة لا تملكها)
// ============================================================
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const GRAPH = "https://graph.facebook.com/v21.0";
const DEFAULT_USD_RATE = 1520; // السعر الرسمي في العراق — يُبدَّل لكل تكامل من شاشته
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Integration = {
  id: string; provider: string; name: string; account_ref: string | null; account_id: string | null; page_ref: string | null;
  sync_frequency: string; mapping: { usd_rate?: number; campaigns?: Record<string, string> } | null; is_active: boolean;
  last_sync_at: string | null;
  is_candidate?: boolean | null;   // 246
};

const MODES = new Set(["manual", "scheduled", "subscribe_page"]);

/** Why this integration may not be synced or subscribed (null = allowed). The single guard for every mode. */
function refusal(it: Pick<Integration, "is_active" | "is_candidate">): string | null {
  if (it.is_candidate === true) return "تكامل مرشّح — لا مزامنة ولا اشتراك ولا قراءة رمز. ترقيته خطوة منفصلة معتمدة";
  if (it.is_active !== true) return "التكامل معطّل — لا مزامنة ولا اشتراك";
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "POST فقط" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let body: { mode?: string; integration_id?: string };
  try { body = await req.json(); } catch { return reply({ error: "طلب تالف" }, 400); }
  // A missing mode = manual, as before (compatibility). An unknown mode is refused instead of falling into manual sync
  if (body?.mode !== undefined && !MODES.has(String(body.mode))) return reply({ error: "نمط غير معروف" }, 400);

  let targets: Integration[] = [];
  let trigger = "يدوي";

  if (body.mode === "scheduled") {
    // السرّ في Vault (200) — أو MKT_CRON_SECRET إن ضُبط في أسرار الدوالّ
    const given = req.headers.get("x-cron-secret") ?? "";
    const env = Deno.env.get("MKT_CRON_SECRET");
    const ok = (env && given === env) || (given && (await admin.rpc("mkt_cron_secret_ok", { p_secret: given })).data === true);
    if (!ok) return reply({ error: "غير مسموح" }, 401);
    trigger = "مجدول";
    // المهمة كل ساعة (200): «كل ساعة» كل مرة، و«يومي» إن مضى ٢٠ ساعة على آخر محاولة
    // (لا آخر نجاح: تكاملٌ معطّل لا يُعاد كل ساعة)
    const { data } = await admin.from("mkt_integrations").select("*").eq("is_active", true).neq("sync_frequency", "يدوي");
    const dayAgo = Date.now() - 20 * 3600_000;
    targets = ((data ?? []) as Integration[]).filter((i) => !refusal(i) &&
      (i.sync_frequency === "كل ساعة" || !i.last_sync_at || Date.parse(i.last_sync_at) < dayAgo));
  } else {
    // جلسة المستخدم: الصلاحية تقرّرها القاعدة (can_write_marketing) لا هذه الدالّة
    const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const asUser = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
      auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${jwt}` } },
    });
    const { data: ok } = await asUser.rpc(body.mode === "subscribe_page" ? "is_marketing_manager" : "can_write_marketing");
    if (ok !== true) return reply({ error: body.mode === "subscribe_page" ? "الاشتراك لمدير التسويق" : "المزامنة لفريق التسويق" }, 403);
    const { data } = await admin.from("mkt_integrations").select("*").eq("id", body.integration_id ?? "").maybeSingle();
    if (!data) return reply({ error: "التكامل غير موجود" }, 404);
    // 246: before mkt_sync_begin, Vault and Meta, whatever the UI shows
    const why = refusal(data as Integration);
    if (why) return reply({ error: why }, 403);
    if (body.mode === "subscribe_page") {
      try { return reply({ message: await subscribePage(admin, data as Integration) }); }
      catch (e) { return reply({ error: e instanceof Error ? e.message : String(e) }, 502); }
    }
    targets = [data as Integration];
  }

  const results: { name: string; ok: boolean; rows?: number; error?: string }[] = [];
  for (const it of targets) results.push(await syncWithRetry(admin, it, trigger));

  const failed = results.filter((r) => !r.ok);
  return reply({
    results,
    message: failed.length
      ? `فشل: ${failed.map((f) => `${f.name} — ${f.error}`).join(" · ")}`
      : `تمّ: ${results.map((r) => `${r.name} (${r.rows ?? 0} صفّاً)`).join(" · ") || "لا تكاملات"}`,
  }, failed.length && results.length === 1 ? 502 : 200);
});

async function syncWithRetry(admin: SupabaseClient, it: Integration, trigger: string) {
  let last = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const { data: logId } = await admin.rpc("mkt_sync_begin", { p_integration: it.id, p_trigger: trigger, p_attempt: attempt });
    try {
      const out = await syncOne(admin, it);
      await admin.rpc("mkt_sync_finish", { p_log: logId, p_ok: true, p_rows: out.rows, p_error: null, p_meta: out.meta });
      return { name: it.name, ok: true, rows: out.rows };
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
      const permanent = e instanceof PermanentError;
      await admin.rpc("mkt_sync_finish", { p_log: logId, p_ok: false, p_rows: null, p_error: last, p_meta: { attempt } });
      if (permanent) break;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  return { name: it.name, ok: false, error: last };
}

class PermanentError extends Error {}

async function syncOne(admin: SupabaseClient, it: Integration): Promise<{ rows: number; meta: Record<string, unknown> }> {
  const why = refusal(it);   // defence in depth: the token is never read for a candidate or a disabled integration
  if (why) throw new PermanentError(why);
  if (it.provider !== "meta") {
    throw new PermanentError(`موصّل ${it.provider} غير مبني بعد — استورد المقاييس بملف CSV من صفحة الإعلانات`);
  }
  if (!it.account_ref || !/^act_\d+$/.test(it.account_ref)) throw new PermanentError("معرّف الحساب يجب أن يكون act_ ثم أرقام");
  if (!it.account_id) throw new PermanentError("اربط التكامل بحساب إعلانات في تلال (الحسابات ← حساب إعلانات)");

  const { data: token } = await admin.rpc("mkt_integration_secret", { p_integration: it.id });
  if (!token) throw new PermanentError("لا مفتاح محفوظ — اضبطه من شاشة التكاملات");

  const acct = await graph(`${GRAPH}/${it.account_ref}?fields=currency,name`, token as string);
  const currency = String(acct.currency ?? "USD");
  // سعر الدولار من التكامل (شاشة التكاملات)، وإلا الرسمي — ولا يُفترض لعملة أخرى
  const rate = currency === "IQD" ? 1 : Number(it.mapping?.usd_rate ?? (currency === "USD" ? DEFAULT_USD_RATE : 0));
  if (currency !== "IQD" && !(rate > 0)) {
    throw new PermanentError(`عملة الحساب ${currency}: اضبط سعر الصرف (كم ديناراً للوحدة) في التكامل`);
  }

  // ===== الرؤى اليومية على مستوى الإعلان، بالترقيم =====
  type Row = Record<string, unknown> & { actions?: { action_type: string; value: string }[]; video_play_actions?: { value: string }[] };
  const rows: Row[] = [];
  let next: string | null =
    `${GRAPH}/${it.account_ref}/insights?level=ad&time_increment=1&date_preset=last_7d&limit=500` +
    `&fields=campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,reach,clicks,inline_link_clicks,actions,video_play_actions,date_start`;
  while (next) {
    const page = await graph(next, token as string);
    rows.push(...((page.data ?? []) as Row[]));
    next = (page.paging as { next?: string } | undefined)?.next ?? null;
    if (rows.length > 50000) throw new Error("أكثر من ٥٠ ألف صفّ — ضيّق المدة");
  }

  // ===== الكيانات: حملة إعلانية ← مجموعة ← إعلان =====
  const { data: tilal } = await admin.from("crm_campaigns").select("id, code");
  const byCode = new Map((tilal ?? []).map((c: { id: string; code: string }) => [c.code, c.id]));
  // الربط: يدويٌّ في mapping، ثم رمز حملة تلال = رقم حملة ميتا، ثم رمزها (cmp-0001) في الاسم
  const resolve = (metaId: string, name: string) =>
    it.mapping?.campaigns?.[metaId] ?? byCode.get(metaId)
      ?? byCode.get((name.toLowerCase().match(/cmp-\d{4}/) ?? [""])[0]) ?? null;

  const uniq = <T,>(arr: T[], key: (t: T) => string) => Array.from(new Map(arr.map((x) => [key(x), x])).values());
  const camps = uniq(rows, (r) => String(r.campaign_id));
  for (const r of camps) {
    const tilalId = resolve(String(r.campaign_id), String(r.campaign_name ?? ""));
    await upsertObject(admin, {
      account_id: it.account_id, level: "حملة إعلانية", external_id: String(r.campaign_id), name: String(r.campaign_name ?? r.campaign_id),
      status: "نشط", ...(tilalId ? { campaign_id: tilalId } : {}),
    });
  }
  const ids = await objectIds(admin, it.account_id, "حملة إعلانية");
  for (const r of uniq(rows, (r) => String(r.adset_id))) {
    await upsertObject(admin, {
      account_id: it.account_id, level: "مجموعة إعلانية", external_id: String(r.adset_id), name: String(r.adset_name ?? r.adset_id),
      parent_id: ids.get(String(r.campaign_id)), status: "نشط",
    });
  }
  const setIds = await objectIds(admin, it.account_id, "مجموعة إعلانية");
  for (const r of uniq(rows, (r) => String(r.ad_id))) {
    await upsertObject(admin, {
      account_id: it.account_id, level: "إعلان", external_id: String(r.ad_id), name: String(r.ad_name ?? r.ad_id),
      parent_id: setIds.get(String(r.adset_id)), status: "نشط",
    });
  }
  const adIds = await objectIds(admin, it.account_id, "إعلان");

  // ===== المقاييس — عبر mkt_import_metrics كما في استيراد CSV =====
  const LEAD = new Set(["lead", "leadgen_grouped", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead"]);
  const metricRows = rows.map((r) => ({
    date: String(r.date_start), entity_type: "إعلان", entity_id: adIds.get(String(r.ad_id)),
    spend: Math.round(Number(r.spend ?? 0) * rate),
    impressions: Number(r.impressions ?? 0), reach: Number(r.reach ?? 0), clicks: Number(r.clicks ?? 0),
    link_clicks: Number(r.inline_link_clicks ?? 0),
    leads: (r.actions ?? []).filter((a) => LEAD.has(a.action_type)).reduce((s, a) => s + Number(a.value), 0),
    video_views: (r.video_play_actions ?? []).reduce((s, a) => s + Number(a.value), 0),
  })).filter((m) => m.entity_id);

  const { data: imp, error } = await admin.rpc("mkt_import_metrics", { p_rows: metricRows, p_source: "مزامنة" });
  if (error) throw new Error(`حفظ المقاييس: ${error.message}`);
  const res = imp as { ok: number; failed: number };
  return { rows: res.ok, meta: { currency, rate, fetched: rows.length, failed: res.failed, ad_campaigns: camps.length } };
}

// اشتراك صفحة فيسبوك بالتطبيق في حقل leadgen — بدونه لا يرسل Meta ليدات النماذج.
// يحتاج رمز الصفحة: يُشتقّ من رمز System User له صلاحيات الصفحة، وإلا فالرمز المحفوظ رمز صفحة أصلاً.
//
// ⚠️ POST /{page}/subscribed_apps «يستبدل» قائمة حقول التطبيق على الصفحة، لا يضيف إليها. النسخة
// السابقة كانت ترسل subscribed_fields=leadgen وحدها ⇒ تُسقط messages وmessaging_postbacks فيتوقّف
// social-agent (الـAgent) عن استقبال رسائل ماسنجر. الآن:
//   1) يُقرأ التطبيق صاحب الرمز (GET /app) واشتراكاته الحالية على الصفحة (GET subscribed_apps بكل صفحاته).
//      فشل أيّ قراءة، ولو لصفحة لاحقة من القائمة ⇒ توقّف بلا POST.
//   2) leadgen موجود ⇒ لا POST (العملية متكرّرة بلا أثر — idempotent).
//   3) غير ذلك ⇒ POST بكل الحقول الحالية + leadgen، ثم قراءة ثانية تتحقّق أن كل حقل ما زال موجوداً.
// POST يمسّ اشتراك التطبيق صاحب الرمز وحده؛ اشتراكات التطبيقات الأخرى على الصفحة لا تُقرأ للكتابة ولا تُلمس.
// لا يُكتب رمزٌ في أي رسالة أو سجلّ (الرمز في ترويسة Authorization فقط).
async function subscribePage(admin: SupabaseClient, it: Integration): Promise<string> {
  const why = refusal(it);   // defence in depth: no Vault and no POST to Meta
  if (why) throw new Error(why);
  if (it.provider !== "meta") throw new Error("الاشتراك لتكامل Meta");
  if (!it.page_ref || !/^\d+$/.test(it.page_ref)) throw new Error("أضِف للتكامل معرّف صفحة فيسبوك (أرقام) — «عدّل»");
  const { data: token } = await admin.rpc("mkt_integration_secret", { p_integration: it.id });
  if (!token) throw new Error("لا مفتاح محفوظ — اضبطه أولاً");

  let pageToken = token as string;
  let pageName = it.page_ref;
  try {
    const p = await graph(`${GRAPH}/${it.page_ref}?fields=name,access_token`, token as string);
    if (typeof p.access_token === "string") pageToken = p.access_token;
    if (typeof p.name === "string") pageName = p.name;
  } catch { /* رمز صفحة أصلاً — يُجرَّب كما هو */ }

  // (1) قراءة فقط — أي فشل هنا يوقف العملية قبل أي كتابة
  let appId: string;
  let current: string[] | null;
  try {
    const app = await graph(`${GRAPH}/app?fields=id,name`, pageToken);
    appId = String(app.id ?? "");
    if (!appId) throw new Error("لم يُعرف التطبيق صاحب الرمز");
    current = await appFields(it.page_ref, appId, pageToken);
  } catch (e) {
    throw new Error(`تعذّرت قراءة الاشتراكات الحالية — لم يُرسل أي تعديل إلى Meta. ${e instanceof Error ? e.message : String(e)}`);
  }
  const kept = current ?? [];

  // (2) موجود ⇒ لا شيء يُرسل
  if (kept.includes("leadgen")) {
    return `صفحة «${pageName}» مشتركة بالليدات مسبقاً — لم يُرسل أي تعديل (الحقول: ${kept.join("، ")})`;
  }

  // (3) الاتحاد: كل ما هو موجود + leadgen
  const wanted = [...new Set([...kept, "leadgen"])];
  const res = await fetch(`${GRAPH}/${it.page_ref}/subscribed_apps`, {
    method: "POST",
    headers: { Authorization: `Bearer ${pageToken}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ subscribed_fields: wanted.join(",") }).toString(),
  });
  const json = await res.json().catch(() => ({})) as { success?: boolean; error?: { message?: string } };
  if (!res.ok || json.success !== true) {
    throw new Error(`Meta: ${json.error?.message ?? res.status} — الرمز يحتاج pages_manage_metadata و leads_retrieval على الصفحة`);
  }

  // التحقّق: قراءة ثانية — لا حقل ناقص
  let after: string[];
  try {
    after = (await appFields(it.page_ref, appId, pageToken)) ?? [];
  } catch (e) {
    throw new Error(`أُرسل الاشتراك لكن تعذّرت قراءة النتيجة للتحقّق — راجِع اشتراكات الصفحة: ${e instanceof Error ? e.message : String(e)}`);
  }
  const missing = wanted.filter((f) => !after.includes(f));
  if (missing.length) {
    throw new Error(`تحقّق فاشل بعد الاشتراك: حقول غير موجودة الآن: ${missing.join("، ")} — الحالية: ${after.join("، ") || "لا شيء"}`);
  }
  return `اشتُركت صفحة «${pageName}» بالليدات مع الإبقاء على: ${kept.join("، ") || "لا حقول سابقة"} — جرّبها بأداة اختبار ليدات ميتا`;
}

const SUBSCRIBED_APPS_MAX_PAGES = 50;

/**
 * حقول اشتراك تطبيق واحد على الصفحة (null = التطبيق غير مشترك بعد قراءة القائمة كلها). يرمي عند أي فشل.
 *
 * GET /{page}/subscribed_apps مُرقَّم: لو قُرئت الصفحة الأولى وحدها ولم يظهر تطبيقنا فيها لظُنّ غير مشترك،
 * فيُرسَل leadgen وحده ويسقط messages. لذلك تُتبَع paging.next حتى آخر صفحة (آلية الترقيم نفسها في syncOne)،
 * والقراءة كلّها أو لا شيء — أي خلل ⇒ استثناء ⇒ subscribePage يتوقّف بلا POST، ولا قائمة افتراضية أبداً:
 *   • فشل قراءة أي صفحة (بما فيها اللاحقة) • ردّ بلا مصفوفة data • تطبيقنا بلا subscribed_fields مصفوفة
 *   • رابط تالٍ ليس https://graph.facebook.com/…/{page}/subscribed_apps • رابط تالٍ مكرَّر (دوران)
 *   • أكثر من SUBSCRIBED_APPS_MAX_PAGES صفحة
 * روابط paging.next من Meta تحمل access_token في الاستعلام: يُحذف، والرمز في ترويسة Authorization وحدها.
 * المطابقة برقم التطبيق (appId من GET /app بالرمز نفسه = التطبيق الذي يغيّره POST)، لا بالاسم.
 * إن ظهر تطبيقنا أكثر من مرة تُجمع حقوله بلا تكرار.
 */
async function appFields(pageId: string, appId: string, pageToken: string): Promise<string[] | null> {
  let url: string | null = `${GRAPH}/${pageId}/subscribed_apps`;
  const seen = new Set<string>();
  let found: string[] | null = null;
  for (let page = 1; url; page++) {
    if (page > SUBSCRIBED_APPS_MAX_PAGES) {
      throw new Error(`قائمة التطبيقات المشتركة أطول من ${SUBSCRIBED_APPS_MAX_PAGES} صفحة — توقّف`);
    }
    if (seen.has(url)) throw new Error("ترقيم Meta أعاد صفحة سبق قراءتها — توقّف");
    seen.add(url);

    let list: Record<string, unknown>;
    try {
      list = await graph(url, pageToken);
    } catch (e) {
      throw new Error(`فشلت قراءة الصفحة ${page} من التطبيقات المشتركة: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!Array.isArray(list.data)) throw new Error(`الصفحة ${page} من التطبيقات المشتركة بلا قائمة data`);
    for (const a of list.data as { id?: unknown; subscribed_fields?: unknown }[]) {
      if (String(a?.id ?? "") !== appId) continue;
      if (!Array.isArray(a.subscribed_fields)) {
        throw new Error("Meta لم يُرجع subscribed_fields لتطبيقنا — لا تُفترض قائمة");
      }
      found = [...new Set([...(found ?? []), ...a.subscribed_fields.map(String)])];
    }
    url = nextSubscribedAppsUrl(list.paging, pageId, page);
  }
  return found;
}

/** paging.next ⇒ رابط آمن للصفحة التالية بلا access_token، أو null عند آخر صفحة. يرمي إن كان مريباً. */
function nextSubscribedAppsUrl(paging: unknown, pageId: string, page: number): string | null {
  const next = (paging as { next?: unknown } | null | undefined)?.next;
  if (next === undefined || next === null || next === "") return null;
  let u: URL;
  try {
    if (typeof next !== "string") throw new Error();
    u = new URL(next);
  } catch {
    throw new Error(`رابط الصفحة التالية بعد الصفحة ${page} غير صالح — توقّف`);
  }
  if (u.protocol !== "https:" || u.hostname !== "graph.facebook.com" || !u.pathname.endsWith(`/${pageId}/subscribed_apps`)) {
    throw new Error(`رابط الصفحة التالية بعد الصفحة ${page} لا يشير إلى اشتراكات هذه الصفحة في Graph — توقّف`);
  }
  u.searchParams.delete("access_token");
  return u.toString();
}

async function graph(u: string, token: string): Promise<Record<string, unknown>> {
  const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = (json as { error?: { message?: string; code?: number } }).error;
    // رمزٌ منتهٍ أو صلاحية ناقصة: لا فائدة من الإعادة
    if (res.status === 400 || res.status === 401 || res.status === 403 || err?.code === 190) {
      throw new PermanentError(`Meta: ${err?.message ?? res.status}`);
    }
    throw new Error(`Meta ${res.status}: ${err?.message ?? "خطأ"}`);
  }
  return json as Record<string, unknown>;
}

async function upsertObject(admin: SupabaseClient, row: Record<string, unknown>) {
  const { error } = await admin.from("mkt_ad_objects").upsert(row, { onConflict: "account_id,level,external_id" });
  if (error) throw new Error(`حفظ ${row.level}: ${error.message}`);
}

async function objectIds(admin: SupabaseClient, accountId: string, level: string): Promise<Map<string, string>> {
  const { data } = await admin.from("mkt_ad_objects").select("id, external_id").eq("account_id", accountId).eq("level", level);
  return new Map((data ?? []).map((o: { id: string; external_id: string }) => [o.external_id, o.id]));
}

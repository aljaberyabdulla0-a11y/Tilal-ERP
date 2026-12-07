// ============================================================
// محاكٍ لـMeta Graph (نماذج الليدات) ومُعِدّ قاعدة وهمية لاختبارات meta-leads — بلا شبكة.
// الأخطاء بنصوص Graph الحقيقية كما ردّت على الإنتاج في ٢٠٢٦-١٢-٠٧ (رمز الصفحة بلا pages_manage_ads / leads_retrieval).
// ============================================================
import { createHmac } from "node:crypto";
import { FakeDb, type Row } from "./fake-supabase";

export const GRAPH = "https://graph.facebook.com/v21.0";
export const ENV: Record<string, string> = {
  META_APP_SECRET: "test-app-secret",
  META_VERIFY_TOKEN: "test-verify-token",
  SUPABASE_URL: "http://fake.supabase",
  SUPABASE_SERVICE_ROLE_KEY: "fake-service-role",
};
export const PAGE = "1000000001";
export const INTEG = "11111111-1111-4111-8111-111111111111";
export const CRON_OK = "cron-secret-ok";

export const FORBIDDEN_FORMS = { error: { message: "(#200) Requires pages_manage_ads permission to manage the object", type: "OAuthException", code: 200 } };
export const FORBIDDEN_LEAD = { error: { message: "(#200) Requires leads_retrieval permission", type: "OAuthException", code: 200 } };

export type GraphLead = {
  id: string; created_time: string; field_data: { name: string; values: string[] }[];
  ad_id?: string; ad_name?: string; campaign_id?: string; campaign_name?: string; form_id?: string; platform?: string; is_organic?: boolean;
};

export const lead = (id: string, phone: string, extra: Partial<GraphLead> = {}): GraphLead => ({
  id, created_time: new Date().toISOString(), form_id: "F1", platform: "fb", is_organic: false,
  field_data: [{ name: "full_name", values: [`زبون ${id}`] }, { name: "phone_number", values: [phone] }, { name: "city", values: ["بغداد"] }],
  ...extra,
});

/** حالة Meta المحاكاة — يعدّلها كل اختبار */
export class MetaState {
  leads = new Map<string, GraphLead>();
  forms: string[] = ["F1"];
  formsForbidden = false;
  leadForbidden = false;
  /** Graph does not answer the forms call: the request fails only through its AbortSignal (as AbortSignal.timeout would) */
  formsHang = false;
  calls: string[] = [];
  /** Was each call made with an AbortSignal? (index-aligned with calls) */
  signals: boolean[] = [];

  fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    this.calls.push(url);
    this.signals.push(!!init?.signal);
    const path = url.slice(GRAPH.length + 1).split("?")[0];
    if (path === `${PAGE}/leadgen_forms` && this.formsHang) {
      // Without a signal this never settles — the test would time out, which is the bug being guarded
      return new Promise<Response>((_, reject) => {
        if (!init?.signal) return;
        // Simulate the timeout firing at once instead of waiting GRAPH_TIMEOUT_MS
        reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
      });
    }
    if (path === `${PAGE}/leadgen_forms`) {
      return this.formsForbidden
        ? new Response(JSON.stringify(FORBIDDEN_FORMS), { status: 403 })
        : new Response(JSON.stringify({ data: this.forms.map((id) => ({ id })) }), { status: 200 });
    }
    const formLeads = path.match(/^([^/]+)\/leads$/);
    if (formLeads) {
      const list = [...this.leads.values()].filter((l) => (l.form_id ?? "F1") === formLeads[1]);
      return new Response(JSON.stringify({ data: list }), { status: 200 });
    }
    const one = this.leads.get(path);
    if (this.leadForbidden) return new Response(JSON.stringify(FORBIDDEN_LEAD), { status: 403 });
    if (!one) return new Response(JSON.stringify({ error: { message: "Unsupported get request" } }), { status: 400 });
    return new Response(JSON.stringify(one), { status: 200 });
  };
}

/** قاعدة وهمية بحالة الإنتاج: تكامل Meta واحد بصفحة، سرّ مجدول في Vault، وintake_lead بسلوكه الحقيقي (لا يحوّل مرتين) */
export function freshDb(
  opts: { withIntegration?: boolean; withToken?: boolean; settings?: Record<string, number> } = {},
): { db: FakeDb; conversions: () => number } {
  const db = new FakeDb();
  // crm_settings كما على الإنتاج (قراءة ٢٠٢٦-١٢-٠٧): lead_intake_max_attempts = 6
  const settings: Record<string, number> = { lead_intake_max_attempts: 6, ...(opts.settings ?? {}) };
  let converted = 0;
  if (opts.withIntegration !== false) {
    db.seed("mkt_integrations", [{ id: INTEG, provider: "meta", is_active: true, page_ref: PAGE, mapping: {}, lead_sweep_at: null }]);
  }
  db.rpcs.mkt_cron_secret_ok = ({ p_secret }) => p_secret === CRON_OK;
  db.rpcs.crm_setting_int = ({ p_key, p_default }) => settings[String(p_key)] ?? p_default;
  db.rpcs.mkt_integration_secret = () => (opts.withToken === false ? null : "PAGE_TOKEN");
  // intake_lead (079/218): يقفل الصف؛ إن لم يكن «جديد» يعيد العميل نفسه بلا تحويل ثانٍ
  db.rpcs.intake_lead = ({ p_intake_id }) => {
    const row = db.rows("crm_lead_intake").find((r) => r.id === p_intake_id);
    if (!row) throw new Error("صفّ الاستقبال غير موجود.");
    if (row.status !== "جديد") return row.client_id ?? null;
    converted++;
    Object.assign(row, { status: "مُحوَّل", client_id: `client-${converted}`, processed_at: new Date().toISOString() });
    return row.client_id;
  };
  return { db, conversions: () => converted };
}

export function signed(body: unknown, url = "https://fake.supabase/functions/v1/meta-leads"): Request {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const sig = "sha256=" + createHmac("sha256", ENV.META_APP_SECRET).update(raw).digest("hex");
  return new Request(url, { method: "POST", body: raw, headers: { "x-hub-signature-256": sig, "content-type": "application/json" } });
}

/** الطلب كما يرسله pg_cron على الإنتاج (sql/218): ترويسة x-cron-secret وجسم {"mode":"retry"} بلا توقيع Meta */
export const cronRequest = (secret = CRON_OK) =>
  new Request("https://fake.supabase/functions/v1/meta-leads", {
    method: "POST", body: JSON.stringify({ mode: "retry" }),
    headers: { "content-type": "application/json", "x-cron-secret": secret },
  });

export const leadgenEvent = (leadgenId: string, extra: Record<string, unknown> = {}) => ({
  object: "page",
  entry: [{ id: PAGE, time: 1, changes: [{ field: "leadgen", value: { leadgen_id: leadgenId, page_id: PAGE, form_id: "F1", created_time: 1765000000, ...extra } }] }],
});

export const intake = (db: FakeDb): Row[] => db.rows("crm_lead_intake").filter((r) => r.provider === "meta");

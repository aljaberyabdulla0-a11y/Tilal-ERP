// ============================================================
// Meta candidate integration (sql/246): what the integrations page shows about it.
//
// The candidate is a second Meta integration for the same page. It is created disabled, and the database
// forbids activating it or turning it into a normal integration. Its token is saved in its own Vault secret and
// checked with debug_token. Nothing here reads the token: only the check state (names and dates) comes back
// from mkt_integration_token_status.
// ============================================================

export const CANDIDATE_DEFAULT_NAME = "Tilal Meta Candidate";

export type TokenState =
  | "لا رمز" | "غير مفحوص" | "قيد الفحص" | "صالح" | "صالح — صلاحيات ناقصة" | "غير صالح" | "فشل الفحص";

/** What mkt_integration_token_status returns. There is no token field at all */
export type TokenStatus = {
  state: TokenState;
  token_saved?: boolean;
  token_saved_at?: string;
  checked_at?: string;
  page_ref?: string;
  page_matches?: boolean;
  type?: string;
  app_id?: string;
  application?: string;
  scopes?: string[];
  missing_messaging?: string[];
  missing_leads?: string[];
  expires_at?: string;
  data_access_expires_at?: string;
  error?: string;
  error_code?: string;
};

type WithCandidate = { is_candidate?: boolean | null };

/**
 * Splits the integrations: the normal ones go to the table with activate/subscribe/sync buttons; the candidates go
 * to their own card without those buttons. Before 246 is applied the column does not exist, so everything is normal.
 */
export function splitIntegrations<T extends WithCandidate>(list: readonly T[] | null | undefined): { regular: T[]; candidates: T[] } {
  const regular: T[] = [];
  const candidates: T[] = [];
  for (const i of list ?? []) (i.is_candidate === true ? candidates : regular).push(i);
  return { regular, candidates };
}

/** Default values for the create form: the current Meta integration's page, and its Instagram from social_agent_pages */
export function candidateDefaults(
  regular: readonly { provider: string; is_active: boolean; page_ref: string | null }[],
  pages: readonly { page_id: string; ig_account_id: string | null }[],
): { p_name: string; p_page_ref: string; p_ig_ref: string } {
  const current = regular.find((i) => i.provider === "meta" && i.is_active && i.page_ref);
  const page = current?.page_ref ?? "";
  return { p_name: CANDIDATE_DEFAULT_NAME, p_page_ref: page, p_ig_ref: pages.find((p) => p.page_id === page)?.ig_account_id ?? "" };
}

/** The state label as shown, plus a colour class */
export function tokenStateView(s: TokenStatus | null | undefined): { label: string; tone: string } {
  const state = s?.state ?? "غير مفحوص";
  const tone =
    state === "صالح" ? "bg-emerald-50 text-emerald-800" :
    state === "صالح — صلاحيات ناقصة" ? "bg-amber-50 text-amber-800" :
    state === "غير صالح" || state === "فشل الفحص" ? "bg-red-50 text-red-700" :
    state === "قيد الفحص" ? "bg-sky-50 text-sky-800" : "bg-gray-100 text-gray-700";
  return { label: state, tone };
}

/** Token permissions: «غير مفحوصة» until a check has a result */
export function scopesView(s: TokenStatus | null | undefined): { checked: boolean; scopes: string[]; missingMessaging: string[]; missingLeads: string[] } {
  const checked = !!s && Array.isArray(s.scopes) && (s.state === "صالح" || s.state === "صالح — صلاحيات ناقصة" || s.state === "غير صالح");
  return {
    checked,
    scopes: checked ? [...(s!.scopes ?? [])].sort() : [],
    missingMessaging: checked ? s!.missing_messaging ?? [] : [],
    missingLeads: checked ? s!.missing_leads ?? [] : [],
  };
}

/** A Meta date in epoch seconds: 0 = does not expire */
export function metaEpoch(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "لا تنتهي";
  return new Date(n * 1000).toISOString().slice(0, 10);
}

export const isoShort = (v: string | null | undefined) => (v ? v.slice(0, 16).replace("T", " ") : "—");

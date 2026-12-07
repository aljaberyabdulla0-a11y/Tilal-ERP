// ============================================================
// Meta Lead Ads (leadgen) — what social-agent and meta-leads share.
//
// One Meta app has ONE callback URL per object (Page). Today that URL is social-agent, so a leadgen
// event can arrive at social-agent (the routed path) or at meta-leads (its own URL). Both must write
// the SAME durable row, so both build it here:
//   crm_lead_intake (provider 'meta', external_id = leadgen_id, status «بانتظار الجلب»)
// The unique (provider, external_id) makes every writer idempotent: Meta resends, the hourly sweep and
// the routed copy all collapse to one row. meta-leads then fetches the lead from Graph and converts it.
//
// No Deno API and no Supabase client here: pure functions, so the folder `_shared` (never deployed as a
// function) is bundled into whichever function imports it.
// ============================================================

export type LeadChange = {
  leadgen_id?: string; page_id?: string; form_id?: string; ad_id?: string; adgroup_id?: string; created_time?: number;
};

type Body = { object?: string; entry?: { id?: string; changes?: { field?: string; value?: LeadChange }[] }[] };

/** Every `entry[].changes[]` with field = "leadgen" and a leadgen_id, on the Page object only. page_id falls back to entry.id. */
export function extractLeadgen(body: Body): LeadChange[] {
  if (body?.object !== "page") return [];
  const out: LeadChange[] = [];
  for (const entry of body.entry ?? []) {
    for (const ch of entry.changes ?? []) {
      if (ch?.field !== "leadgen" || !ch.value?.leadgen_id) continue;
      out.push({ ...ch.value, leadgen_id: String(ch.value.leadgen_id), page_id: String(ch.value.page_id ?? entry.id ?? "") || undefined });
    }
  }
  return out;
}

/** The queued row for one event — written before any Graph call. `routedBy` records which function received it. */
export function queuedLeadRow(v: LeadChange, routedBy: "meta-leads" | "social-agent" | "sweep") {
  return {
    provider: "meta",
    external_id: String(v.leadgen_id),
    status: "بانتظار الجلب",
    received_at: v.created_time ? new Date(v.created_time * 1000).toISOString() : new Date().toISOString(),
    raw: { webhook: v, routed_by: routedBy },
    form_ref: v.form_id ?? null,
    ad_ref: v.ad_id ?? null,
  };
}

// ------------------------------------------------------------ retry policy
// Delay before the next attempt, by the number of attempts already made (1st failure ⇒ 1 min, 2nd ⇒ 5 …).
// The number of attempts is capped by crm_settings.lead_intake_max_attempts (the same setting the
// database scan uses to raise «فشل استقبال ليدات»), so the two never disagree. With the live value 6
// the steps used are 1, 5, 15, 30, 60; setting it to 9 uses all eight.
export const RETRY_SCHEDULE_MIN = [1, 5, 15, 30, 60, 120, 240, 480] as const;
export const DEFAULT_MAX_ATTEMPTS = RETRY_SCHEDULE_MIN.length + 1;

export function retryDelayMin(attemptsMade: number): number {
  const i = Math.min(Math.max(attemptsMade, 1), RETRY_SCHEDULE_MIN.length) - 1;
  return RETRY_SCHEDULE_MIN[i];
}

/**
 * A Graph error that no retry can fix: the object does not exist / bad id (code 100, or 404 without a code).
 * Everything else — network, 5xx, rate limits (4, 17, 32, 613), and also token / permission errors
 * (190, 10, 200: fixable by the owner storing a new token) — is retried on the schedule.
 */
export function isPermanentGraphError(status: number, code?: number): boolean {
  if (status >= 500 || status === 429) return false;
  if (code === 100) return true;
  return status === 404 && code === undefined;
}

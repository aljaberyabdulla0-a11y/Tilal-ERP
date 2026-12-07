// ============================================================
// 246: a candidate integration for the same page. meta-leads never chooses it.
//
// The candidate (sql/246) is a second Meta integration for the same page_ref, disabled (is_active = false, and
// the database forbids activating it), with a different token in Vault. meta-leads picks its integration with
// .eq("provider","meta").eq("is_active",true), then by page_ref. These tests run meta-leads as it is, on the
// fake database, with the candidate placed FIRST in the table so that ordering cannot hide a fallback to it.
// ============================================================
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ENV, PAGE, INTEG, MetaState, freshDb, cronRequest, signed, leadgenEvent, lead, intake } from "./meta-graph-mock";
import type { FakeDb } from "./fake-supabase";

type Handler = (req: Request) => Promise<Response>;
const g = globalThis as unknown as { Deno: unknown; __fakeSupabase?: FakeDb };
const CAND = "99999999-9999-4999-8999-999999999999";
const GOOGLE = "77777777-7777-4777-8777-777777777777";
let handler: Handler;
let db: FakeDb;
let meta: MetaState;
let asked: string[];

const authHeaders = () =>
  vi.mocked(fetch).mock.calls.map(([, init]) => String((init?.headers as Record<string, string> | undefined)?.Authorization ?? ""));

function install(opts: { currentActive?: boolean } = {}) {
  ({ db } = freshDb({ withIntegration: false }));
  db.seed("mkt_integrations", [
    { id: CAND, provider: "meta", name: "Tilal Meta Candidate", page_ref: PAGE, is_candidate: true, is_active: false, mapping: {}, lead_sweep_at: null },
    { id: INTEG, provider: "meta", name: "تلال ماسنجر", page_ref: PAGE, is_candidate: false, is_active: opts.currentActive ?? true, mapping: {}, lead_sweep_at: null },
    { id: GOOGLE, provider: "google_ads", name: "Google", page_ref: null, is_candidate: false, is_active: true, mapping: {}, lead_sweep_at: null },
  ]);
  asked = [];
  db.rpcs.mkt_integration_secret = ({ p_integration }) => {
    asked.push(String(p_integration));
    return p_integration === INTEG ? "PAGE_TOKEN" : p_integration === CAND ? "CANDIDATE_TOKEN" : null;
  };
  g.__fakeSupabase = db;
}
const integ = (id: string) => db.rows("mkt_integrations").find((r) => r.id === id)!;

beforeAll(async () => {
  g.Deno = { env: { get: (k: string) => ENV[k] }, serve: (h: Handler) => { handler = h; } };
  await import("../meta-leads/index.ts");
});
beforeEach(() => {
  install();
  meta = new MetaState();
  vi.stubGlobal("fetch", vi.fn(meta.fetch));
});
afterEach(() => vi.unstubAllGlobals());

describe("246 — meta-leads and a disabled candidate for the same page", () => {
  it("webhook: the lead is fetched with the current integration token; the candidate is not asked for", async () => {
    meta.leads.set("L1", lead("L1", "07701234567"));
    expect((await handler(signed(leadgenEvent("L1")))).status).toBe(200);
    expect(intake(db)).toEqual([expect.objectContaining({ external_id: "L1", status: "مُحوَّل" })]);
    expect(authHeaders().filter(Boolean).every((h) => h === "Bearer PAGE_TOKEN")).toBe(true);
    expect(authHeaders()).not.toContain("Bearer CANDIDATE_TOKEN");
    expect(asked).not.toContain(CAND);
  });

  it("cron (retry + hourly sweep): only the current integration is swept; the candidate's row is not touched", async () => {
    const before = { ...integ(CAND) };
    meta.leads.set("S1", lead("S1", "07701234568"));
    const res = await handler(cronRequest());
    expect(res.status).toBe(200);
    expect(authHeaders()).not.toContain("Bearer CANDIDATE_TOKEN");
    expect(asked).not.toContain(CAND);
    expect(integ(CAND)).toEqual(before);                   // lead_sweep_at and everything else unchanged
    expect(integ(INTEG).lead_sweep_at).toBeTruthy();        // the current integration was swept
  });

  it("even with the current integration disabled, meta-leads does not fall back to the candidate", async () => {
    install({ currentActive: false });
    meta.leads.set("L2", lead("L2", "07701234569"));
    await handler(signed(leadgenEvent("L2")));
    await handler(cronRequest());
    expect(asked).not.toContain(CAND);
    expect(authHeaders()).not.toContain("Bearer CANDIDATE_TOKEN");
    expect(intake(db).every((r) => r.status !== "مُحوَّل")).toBe(true);   // no integration ⇒ no fetch, the lead waits
  });

  it("no other integration is modified (Google, the candidate), and nothing is written to the candidate", async () => {
    const snap = JSON.stringify(db.rows("mkt_integrations").filter((r) => r.id !== INTEG));
    meta.leads.set("L3", lead("L3", "07701234570"));
    await handler(signed(leadgenEvent("L3")));
    await handler(cronRequest());
    expect(JSON.stringify(db.rows("mkt_integrations").filter((r) => r.id !== INTEG))).toBe(snap);
  });
});

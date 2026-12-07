// ============================================================
// The candidate integration (sql/246) on the integrations page: it is separated from the normal integrations,
// it has no activate/subscribe/sync button, the token field is a secret field, and nothing in it reads the token.
// The real guard is in the database (sql/246b, npm run test:sql246); this checks the UI side.
// ============================================================
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  CANDIDATE_DEFAULT_NAME, candidateDefaults, metaEpoch, scopesView, splitIntegrations, tokenStateView, type TokenStatus,
} from "./meta-candidate";

const dir = path.resolve(__dirname, "../app/dashboard/marketing/integrations");
const src = (f: string) => readFileSync(path.join(dir, f), "utf8");

describe("splitIntegrations", () => {
  const current = { id: "c4b062d0", provider: "meta", is_active: true, page_ref: "616439258208904", is_candidate: false };
  const cand = { id: "cand", provider: "meta", is_active: false, page_ref: "616439258208904", is_candidate: true };
  const google = { id: "g", provider: "google_ads", is_active: true, page_ref: null, is_candidate: false };

  it("the candidate never goes into the normal list (the one with activate/subscribe/sync buttons), whatever the order", () => {
    for (const list of [[cand, current, google], [current, google, cand], [google, cand, current]]) {
      const { regular, candidates } = splitIntegrations(list);
      expect(regular.map((i) => i.id).sort()).toEqual(["c4b062d0", "g"]);
      expect(candidates.map((i) => i.id)).toEqual(["cand"]);
    }
  });

  it("before 246 (no column): everything is normal, as today", () => {
    const { regular, candidates } = splitIntegrations([{ id: "a" }, { id: "b" }] as { id: string; is_candidate?: boolean }[]);
    expect(regular).toHaveLength(2);
    expect(candidates).toHaveLength(0);
    expect(splitIntegrations(null)).toEqual({ regular: [], candidates: [] });
  });

  it("the create defaults: the current integration's page and its Instagram", () => {
    expect(candidateDefaults([google, current], [{ page_id: "616439258208904", ig_account_id: "17841480524546290" }])).toEqual({
      p_name: CANDIDATE_DEFAULT_NAME, p_page_ref: "616439258208904", p_ig_ref: "17841480524546290",
    });
    expect(candidateDefaults([], [])).toEqual({ p_name: "Tilal Meta Candidate", p_page_ref: "", p_ig_ref: "" });
  });
});

describe("check state", () => {
  it("permissions read «غير مفحوصة» until there is a result", () => {
    for (const state of ["لا رمز", "غير مفحوص", "قيد الفحص", "فشل الفحص"] as const) {
      expect(scopesView({ state, scopes: ["pages_messaging"] }).checked).toBe(false);
    }
    expect(scopesView(null).checked).toBe(false);
  });

  it("a token without lead permissions: the names and what is missing (messaging separate from leads)", () => {
    const s: TokenStatus = {
      state: "صالح — صلاحيات ناقصة", scopes: ["pages_show_list", "pages_messaging"], missing_messaging: [],
      missing_leads: ["leads_retrieval", "pages_manage_ads", "pages_read_engagement"],
    };
    expect(scopesView(s)).toEqual({ checked: true, scopes: ["pages_messaging", "pages_show_list"], missingMessaging: [],
      missingLeads: ["leads_retrieval", "pages_manage_ads", "pages_read_engagement"] });
    expect(tokenStateView(s).label).toBe("صالح — صلاحيات ناقصة");
    expect(tokenStateView(null).label).toBe("غير مفحوص");
  });

  it("Meta dates: 0 = does not expire", () => {
    expect(metaEpoch(0)).toBe("لا تنتهي");
    expect(metaEpoch(String(Date.UTC(2027, 2, 3) / 1000))).toBe("2027-03-03");
    expect(metaEpoch(undefined)).toBe("—");
  });
});

describe("the candidate card: no activation, no switch, no request to Meta except the check", () => {
  const card = src("candidate-card.tsx");
  const check = src("token-check.tsx");
  const page = src("page.tsx");

  it("has no activate/subscribe/sync button and does not call marketing-sync", () => {
    for (const s of [card, check]) {
      expect(s).not.toMatch(/ToggleField|SyncNow|subscribe_page|marketing-sync|functions\.invoke/);
      expect(s).not.toMatch(/is_active\s*:\s*true|column="is_active"/);
    }
    // The edit form: non-secret fields only
    expect(card).toMatch(/editFields: FieldSpec\[\] = \[\s*\{ name: "name"[^\]]*"page_ref"[^\]]*"ig_ref"[^\]]*\]/);
    expect(card).not.toMatch(/name: "(is_active|is_candidate|provider|account_ref)"/);
  });

  it("the token field is secret (password) and goes straight to mkt_set_integration_secret", () => {
    expect(card).toMatch(/fn="mkt_set_integration_secret"[\s\S]*name: "p_secret"[^}]*secret: true/);
    const rpc = readFileSync(path.resolve(__dirname, "../components/marketing/rpc-form.tsx"), "utf8");
    expect(rpc).toMatch(/type=\{f\.secret \? "password"/);
    expect(rpc).toMatch(/autoComplete=\{f\.secret \? "new-password"/);
  });

  it("the check reads the state only (no token) and writes nothing to the console", () => {
    expect(check).toMatch(/rpc\("mkt_check_integration_token"/);
    expect(check).toMatch(/rpc\("mkt_integration_token_status"/);
    for (const s of [card, check]) expect(s).not.toMatch(/console\.|mkt_integration_secret"|decrypted_secret/);
  });

  it("the page: the table with the activate/subscribe/sync buttons shows the normal integrations only", () => {
    expect(page).toMatch(/const \{ regular, candidates \} = splitIntegrations\(integrations\)/);
    expect(page).toMatch(/rows=\{regular\.map\(/);
    expect(page).not.toMatch(/\(integrations \?\? \[\]\)\.map\(\(i\) => \{/);
    expect(page).toMatch(/\{regular\.map\(\(i\) => \(\s*<RecordForm/);
    expect(page).toMatch(/candidateReady && \(\s*<CandidateCard/);
  });
});

// ============================================================
// نموذجٌ أمين لـ crm_report_query بلا group_by (sql/097) — لاختبار F2 محلياً.
//
// يعيد بناء ما يفعله المحرّك حرفياً على مجموعة صفوفٍ صناعية:
//   needed = المطلوب + بسط النسب ومقامها؛ لكل مصدرٍ (events | state) فيه مقياس:
//   `select jsonb_build_object(...) group by 1 having bool_or(OR شروط مقاييسه)`
//   ← بلا صفوف أو بلا صفٍّ يطابق شرطاً: لا صفّ من هذا المصدر.
//   ثم full join بين المصدرين (a.m || b.m)، ثم النسب: den > 0 ? round(num*100/den, 1) : null.
//   count → count(*) filter؛ sum → round(coalesce(sum filter, 0), 2)؛ avg → round(avg filter, 2).
// الشروط والتجميعات منسوخة من crm_metrics على الإنتاج (2026-12-15) — مستقلّة عن
// ENGINE_SHAPE في data.ts عمداً (الاختبار لا يعيد استخدام ما يختبره).
// ============================================================

export type Ev = {
  type: "stage_change" | "reservation" | "sale_completed" | "lead_created" | "activity";
  to?: "won" | "lost" | "open";
  value?: number | null;
  cycle?: number | null;
  contact?: boolean;
  loss?: "commercial" | "other";
};
export type St = {
  primary?: boolean; leadOpen?: boolean; overdue?: boolean; sla?: boolean;
  stage?: "open" | "won" | "lost"; weighted?: number | null;
};
export type Dataset = { events: Ev[]; state: St[] };

type Def =
  | { src: "events"; agg: "count" | "sum" | "avg"; col?: "value" | "cycle"; pred: (r: Ev) => boolean }
  | { src: "state"; agg: "count" | "sum"; col?: "weighted"; pred: (r: St) => boolean }
  | { ratio: [string, string] };

const won = (r: Ev) => r.type === "stage_change" && r.to === "won";
const commLost = (r: Ev) => r.type === "stage_change" && r.to === "lost" && r.loss === "commercial";

export const DEFS: Record<string, Def> = {
  AVG_DEAL_VALUE:        { src: "events", agg: "avg", col: "value", pred: (r) => won(r) && r.value != null },
  AVG_SALES_CYCLE:       { src: "events", agg: "avg", col: "cycle", pred: won },
  CLOSED_COMMERCIAL:     { src: "events", agg: "count", pred: (r) => won(r) || commLost(r) },
  COMMERCIAL_LOST_DEALS: { src: "events", agg: "count", pred: commLost },
  NEW_LEADS:             { src: "events", agg: "count", pred: (r) => r.type === "lead_created" },
  RESERVATIONS:          { src: "events", agg: "count", pred: (r) => r.type === "reservation" },
  REVENUE:               { src: "events", agg: "sum", col: "value", pred: won },
  SALES_COMPLETED:       { src: "events", agg: "count", pred: (r) => r.type === "sale_completed" },
  TOTAL_ACTIVITIES:      { src: "events", agg: "count", pred: (r) => r.type === "activity" && !!r.contact },
  WIN_RATE_COMMERCIAL:   { ratio: ["WON_DEALS", "CLOSED_COMMERCIAL"] },
  WON_DEALS:             { src: "events", agg: "count", pred: won },
  OPEN_LEADS:            { src: "state", agg: "count", pred: (r) => !!r.primary && !!r.leadOpen },
  OVERDUE:               { src: "state", agg: "count", pred: (r) => !!r.overdue },
  SLA_BREACH_OPEN:       { src: "state", agg: "count", pred: (r) => !!r.primary && !!r.sla },
  WEIGHTED_PIPELINE:     { src: "state", agg: "sum", col: "weighted", pred: (r) => r.stage === "open" },
};

const r2 = (x: number) => Math.round(x * 100) / 100;
const r1 = (x: number) => Math.round(x * 10) / 10;

export type EngineRow = { dims: Record<string, never>; metrics: Record<string, number | null> };

/** crm_report_query(metrics, '{}', …) على مجموعة صفوف — نفس الصفوف، نفس الشكل */
export function reportQueryModel(metrics: string[], ds: Dataset): EngineRow[] {
  for (const m of metrics) if (!DEFS[m]) throw new Error(`مقياس غير معروف في: ${metrics}`);
  const needed = new Set<string>();
  for (const m of metrics) {
    const d = DEFS[m];
    needed.add(m);
    if ("ratio" in d) d.ratio.forEach((x) => needed.add(x));
  }
  const parts: Record<string, number | null>[] = [];
  for (const src of ["events", "state"] as const) {
    const codes = Array.from(needed).filter((c) => { const d = DEFS[c]; return !("ratio" in d) && d.src === src; });
    if (!codes.length) continue;
    const rows: (Ev | St)[] = src === "events" ? ds.events : ds.state;
    const pred = (c: string) => (DEFS[c] as { pred: (r: Ev | St) => boolean }).pred;
    if (!rows.some((r) => codes.some((c) => pred(c)(r)))) continue; // having bool_or(...) — أو لا صفوف
    const m: Record<string, number | null> = {};
    for (const c of codes) {
      const d = DEFS[c] as { agg: string; col?: string };
      const hit = rows.filter(pred(c));
      if (d.agg === "count") m[c] = hit.length;
      else {
        const vals = hit.map((r) => (r as Record<string, unknown>)[d.col!]).filter((v): v is number => v != null);
        if (d.agg === "sum") m[c] = r2(vals.reduce((a, b) => a + b, 0));
        else m[c] = vals.length ? r2(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
      }
    }
    parts.push(m);
  }
  if (!parts.length) return [];
  const merged: Record<string, number | null> = Object.assign({}, ...parts);
  for (const m of metrics) {
    const d = DEFS[m];
    if (!("ratio" in d)) continue;
    const den = Number(merged[d.ratio[1]] ?? 0);
    merged[m] = den > 0 ? r1((Number(merged[d.ratio[0]]) * 100) / den) : null;
  }
  return [{ dims: {}, metrics: merged }];
}

/** كما يقرأ التطبيق: rows[0]?.metrics ?? {} */
export const asApp = (rows: EngineRow[]) => rows[0]?.metrics ?? {};

// ---------- مولّد صفوفٍ عشوائي حتمي (للفحص الشامل) ----------
export function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) ^ Math.imul(s ^ (s >>> 13), 3266489909)), (s >>>= 0) / 4294967296);
}

export function randomDataset(rand: () => number): Dataset {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
  // كثيراً ما تكون المجموعات صغيرة أو فارغة: هناك تسكن حالات «لا صف»
  const nEv = pick([0, 0, 1, 1, 2, 3, 5, 8]);
  const nSt = pick([0, 0, 1, 2, 4]);
  const events: Ev[] = Array.from({ length: nEv }, () => {
    const type = pick(["stage_change", "reservation", "sale_completed", "lead_created", "activity"] as const);
    return {
      type,
      to: pick(["won", "lost", "open"] as const),
      value: pick([null, 0, 150000, 87500.5]),
      cycle: pick([null, 0, 12, 40]),
      contact: rand() < 0.5,
      loss: pick(["commercial", "other"] as const),
    };
  });
  const state: St[] = Array.from({ length: nSt }, () => ({
    primary: rand() < 0.6, leadOpen: rand() < 0.5, overdue: rand() < 0.3, sla: rand() < 0.3,
    stage: pick(["open", "won", "lost"] as const), weighted: pick([null, 0, 42000]),
  }));
  return { events, state };
}

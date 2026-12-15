// ============================================================
// عُدّة قياس تحميل اللوحة دون شبكة (F1–F4 — 2026-12-15).
//
// تُشغّل /dashboard كاملةً (التخطيط + الصفحة + كل الأقسام) كما يشغّلها Next:
//   • كل مكوّن خادمٍ غير متزامن يُنتظر، والإخوة يبدؤون معاً (كما في RSC/Flight)
//   • cache() من React: مذكّرة لكل طلب عبر AsyncLocalStorage — لا شيء خارجه
//   • cookies(): جلسة Supabase وهمية لكل مستخدم
//   • fetch: شبكة وهمية بزمن استجابة، تسجّل كل طلب: مساره، ورمز صاحبه،
//     ومتى بدأ وانتهى ← العدد، والتكرار، وأقصى تزامن لكل تحميل.
//
// لا تعتمد على كود F1–F4 إطلاقاً (تقيس من الشبكة فقط)، فتُشغَّل كما هي
// على نسخة «قبل» (HEAD) و«بعد» (شجرة العمل) للمقارنة الأمينة.
// ============================================================
import { isValidElement, Fragment, Suspense } from "react";

import { als, type RequestCtx } from "./request-ctx";
import { NextControl } from "./control";
import { reportQueryModel, type Dataset } from "./engine-model";
export { als, fakeCache, fakeCookies, type RequestCtx } from "./request-ctx";

// ---------- المستخدمون ----------
export type Role = "admin" | "supervisor" | "employee";
export type Persona = { id: string; role: Role; token: string };

function b64url(s: string) {
  return Buffer.from(s).toString("base64url");
}
export function persona(role: Role, n = 1): Persona {
  const digit = role === "admin" ? 1 : role === "supervisor" ? 2 : 3;
  const id = `00000000-0000-4000-8000-${String(digit * 1000 + n).padStart(12, "0")}`;
  const exp = Math.floor(Date.now() / 1000) + 3600 * 24 * 365;
  const token = [
    b64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
    b64url(JSON.stringify({ sub: id, role: "authenticated", exp, aud: "authenticated" })),
    b64url(`sig-${role}-${n}`),
  ].join(".");
  return { id, role, token };
}

export const SUPABASE_URL = "http://mockref.supabase.local";
function sessionCookies(p: Persona): Map<string, string> {
  const session = {
    access_token: p.token,
    refresh_token: `rt-${p.id}`,
    token_type: "bearer",
    expires_in: 3600 * 24 * 365,
    expires_at: Math.floor(Date.now() / 1000) + 3600 * 24 * 365,
    user: { id: p.id, aud: "authenticated", role: "authenticated", email: `${p.role}@example.test` },
  };
  return new Map([["sb-mockref-auth-token", JSON.stringify(session)]]);
}

// ---------- الشبكة الوهمية ----------
export type Req = {
  seq: number;
  method: string;
  key: string;         // "rpc:<fn>" | "table:<name>" | "auth:<path>"
  query: string;       // نص الاستعلام كاملاً (لكشف التكرار)
  body: string;
  token: string;
  start: number;
  end: number;
  status: number;
};

export type NetOptions = {
  latency?: (key: string, seq: number) => number;
  /** يُفشل طلباً بعينه (لاختبار معالجة الأخطاء) */
  fail?: (key: string) => { status: number; body: unknown } | null;
  /** مجمّع اتصالات الخادم (PostgREST): طلبٌ يزيد عليه ينتظر دوره — كل المستخدمين معاً */
  serverPool?: number;
  /** F2: crm_report_query بلا group_by من نموذج المحرّك (engine-model.ts) على صفوف هذا الطلب */
  engine?: (args: Record<string, unknown>, role: Role | null) => Dataset;
  /** F3: صفوف جدولٍ بعينه لكل مستخدم (بدل القائمة الثابتة) — كما تفعل RLS */
  table?: (name: string, who: Persona | undefined) => unknown[] | undefined;
};

/** قيمة حتمية لمقياسٍ ما — تعتمد على المقياس وبقية المُعطيات لا على رفاقه */
export function metricValue(metric: string, argsSansMetrics: string): number {
  let h = 2166136261;
  for (const c of `${metric}|${argsSansMetrics}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) % 100000;
}

export class FakeNet {
  log: Req[] = [];
  private seq = 0;
  private inflight = new Map<string, number>(); // لكل رمز (= لكل مستخدم/تحميل)
  peakByToken = new Map<string, number>();
  private inflightAll = 0;
  private poolBusy = 0;
  private poolQueue: (() => void)[] = [];
  /** أطول انتظار على المجمّع (مللي) — ما كان يصير PGRST003 بعد ١٠ ثوانٍ */
  maxPoolWait = 0;
  peakAll = 0;
  constructor(private personas: Map<string, Persona>, private opts: NetOptions = {}) {}

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const auth = headers.get("authorization") ?? "";
    const token = auth.replace(/^Bearer\s+/i, "");
    const body = typeof init?.body === "string" ? init.body : "";
    const p = url.pathname;
    const key = p.startsWith("/rest/v1/rpc/")
      ? `rpc:${p.slice("/rest/v1/rpc/".length)}`
      : p.startsWith("/rest/v1/")
        ? `table:${p.slice("/rest/v1/".length)}`
        : `auth:${p}`;
    const seq = ++this.seq;
    const req: Req = { seq, method, key, query: `${method} ${p}?${url.searchParams.toString()} ${body}`, body, token, start: performance.now(), end: 0, status: 0 };
    this.log.push(req);

    const n = (this.inflight.get(token) ?? 0) + 1;
    this.inflight.set(token, n);
    this.peakByToken.set(token, Math.max(this.peakByToken.get(token) ?? 0, n));
    this.inflightAll++;
    this.peakAll = Math.max(this.peakAll, this.inflightAll);
    try {
      const ms = this.opts.latency ? this.opts.latency(key, seq) : 10 + (seq % 7) * 3;
      const pool = this.opts.serverPool;
      if (pool) {
        const w0 = performance.now();
        if (this.poolBusy >= pool) await new Promise<void>((r) => this.poolQueue.push(r));
        this.poolBusy++;
        this.maxPoolWait = Math.max(this.maxPoolWait, performance.now() - w0);
      }
      try {
        await new Promise((r) => setTimeout(r, ms));
      } finally {
        if (pool) {
          this.poolBusy--;
          this.poolQueue.shift()?.();
        }
      }
      const res = this.respond(key, method, headers, url, body, token);
      req.status = res.status;
      return res;
    } finally {
      this.inflight.set(token, this.inflight.get(token)! - 1);
      this.inflightAll--;
      req.end = performance.now();
    }
  };

  private respond(key: string, method: string, headers: Headers, url: URL, body: string, token: string): Response {
    const json = (status: number, v: unknown, extra: Record<string, string> = {}) =>
      new Response(v === undefined ? "" : JSON.stringify(v), {
        status,
        headers: { "content-type": "application/json", ...extra },
      });
    const forced = this.opts.fail?.(key);
    if (forced) return json(forced.status, forced.body);

    const who = this.personas.get(token);
    if (key === "auth:/auth/v1/user") {
      if (!who) return json(401, { message: "invalid token" });
      return json(200, { id: who.id, aud: "authenticated", role: "authenticated", email: `${who.role}@example.test` });
    }
    if (key.startsWith("auth:")) return json(404, { message: `unexpected auth call ${key}` });

    const wantsObject = (headers.get("accept") ?? "").includes("vnd.pgrst.object");
    const countHdr = { "content-range": "0-0/0" };
    if (method === "HEAD") return new Response(null, { status: 200, headers: countHdr });

    if (key === "table:profiles" && who) {
      const row = { id: who.id, role: who.role, full_name: `${who.role} user` };
      return wantsObject ? json(200, row) : json(200, [row], countHdr);
    }
    const custom = key.startsWith("table:") ? this.opts.table?.(key.slice(6), who) : undefined;
    if (custom) return wantsObject ? json(200, custom[0]) : json(200, custom, countHdr);
    if (key === "table:projects") {
      // بلا ترتيب = ترتيب الإدخال؛ وorder=name.asc يرتّب (كما في PostgREST)
      const rows = [{ id: "p-2", name: "مشروع ب" }, { id: "p-1", name: "مشروع أ" }];
      if ((url.searchParams.get("order") ?? "").startsWith("name")) rows.sort((x, y) => x.name.localeCompare(y.name, "ar"));
      return wantsObject ? json(200, rows[0]) : json(200, rows, countHdr);
    }
    if (key.startsWith("rpc:")) {
      const fn = key.slice(4);
      const args = body ? (JSON.parse(body) as Record<string, unknown>) : {};
      switch (fn) {
        case "my_account_active": return json(200, true);
        case "my_dashboard_views": return json(200, null);
        case "my_mkt_role": return json(200, null);
        case "my_broker_scope": return json(200, null);
        case "my_review_team_ids": return json(200, []);
        case "broker_performance": return json(200, []);
        case "dashboard_my_summary": return json(200, { leads_open: 0, follow_ups_today: 0, overdue: 0, reservations: 0, sales: 0 });
        case "crm_report_query": {
          const metrics = (args.p_metrics as string[]) ?? [];
          const groupBy = (args.p_group_by as string[]) ?? [];
          if (groupBy.length) return json(200, []);
          if (this.opts.engine) return json(200, reportQueryModel(metrics, this.opts.engine(args, who?.role ?? null)));
          const { p_metrics: _m, ...rest } = args;
          const restKey = JSON.stringify(rest, Object.keys(rest).sort()) + `|${who?.role ?? "anon"}`;
          const m: Record<string, number> = {};
          for (const code of metrics) m[code] = metricValue(code, restKey);
          return json(200, [{ dims: {}, metrics: m }]);
        }
        default:
          return json(200, null);
      }
    }
    // جدول: قائمة فارغة، أو «لا صف» لمن طلب كائناً (كما يردّ PostgREST)
    if (wantsObject) return json(406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: "The result contains 0 rows", hint: null });
    return json(200, [], countHdr);
  }
}

// ============================================================
// نسخة من إزالة التكرار في React المضمَّن في Next 14.2.21
// (next/dist/compiled/react/cjs/react.react-server.*: cachedFetch):
// GET/HEAD بنفس الرابط ونفس الترويسات داخل تحميلٍ واحد = طلب شبكة واحد.
// POST (كل rpc) لا يُزال تكراره. وخارج طلبٍ لا شيء.
// ============================================================
export function reactFetchDedupe(inner: typeof fetch): typeof fetch {
  return (input, init) => {
    const ctx = als.getStore();
    if (!ctx) return inner(input, init);
    ctx.logical++;
    const method = (init?.method ?? "GET").toUpperCase();
    if ((method !== "GET" && method !== "HEAD") || init?.signal || init?.keepalive) return inner(input, init);
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const key = JSON.stringify([url, method, Array.from(new Headers(init?.headers).entries())]);
    let match = ctx.fetchCache.get(key);
    if (!match) ctx.fetchCache.set(key, (match = inner(input, init)));
    return match.then((r) => r.clone());
  };
}

// ---------- مُشغّل شجرة مكوّنات الخادم ----------
export type RenderResult = { text: string; errors: string[]; logical: number };

const SKIP_PROPS = new Set(["fallback", "children", "key", "ref"]);

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") {
    if (isValidElement(v)) return "<el>";
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${k}:${stable(o[k])}`).join(",")}}`;
  }
  if (typeof v === "function") return "fn";
  if (v === undefined) return "u";
  return JSON.stringify(v);
}

function typeName(t: unknown): string {
  if (typeof t === "function") return (t as { displayName?: string; name?: string }).displayName || (t as { name?: string }).name || "anon";
  if (typeof t === "symbol") return t.description ?? "sym";
  if (t && typeof t === "object") {
    const o = t as { displayName?: string; render?: { name?: string }; type?: unknown };
    return o.displayName || o.render?.name || (o.type ? typeName(o.type) : "obj");
  }
  return String(t);
}

/** عناصر React داخل خاصيّات غير children (لمكوّنٍ لا يُستدعى خارج React) */
function elementProps(props: Record<string, unknown>): unknown[] {
  const out: unknown[] = [];
  for (const [k, v] of Object.entries(props)) {
    if (SKIP_PROPS.has(k)) continue;
    if (isValidElement(v) || (Array.isArray(v) && v.some(isValidElement))) out.push(v);
  }
  return out;
}

export async function renderTree(node: unknown, errors: string[], path = ""): Promise<string> {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return (await Promise.all(node.map((c, i) => renderTree(c, errors, `${path}[${i}]`)))).join("");
  if (node instanceof Promise) return renderTree(await node, errors, path);
  if (!isValidElement(node)) return "";

  const el = node as { type: unknown; props: Record<string, unknown> };
  const t = el.type;
  const props = el.props ?? {};
  const name = typeName(t);
  const here = `${path}/${name}`;

  if (typeof t === "string" || t === Fragment || t === Suspense) {
    return renderTree(props.children, errors, here);
  }
  if (typeof t === "function") {
    const isClass = !!(t as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent;
    if (!isClass) {
      let out: unknown;
      let called = true;
      try {
        out = (t as (p: unknown) => unknown)(props);
      } catch (e) {
        called = false;
        if (isNextControl(e)) throw e;
      }
      if (called) {
        if (out instanceof Promise) {
          try {
            out = await out;
          } catch (e) {
            if (isNextControl(e)) throw e;
            errors.push(`${here}: ${(e as Error)?.message ?? e}`);
            return `<${name} ERROR/>`;
          }
        }
        return renderTree(out, errors, here);
      }
    }
    // مكوّن عميل (خطّافات) أو صنف: بياناته المُمرّرة + أبناؤه
    const data = stable(Object.fromEntries(Object.entries(props).filter(([k]) => !SKIP_PROPS.has(k))));
    const inner = await renderTree([props.children, ...elementProps(props)], errors, here);
    return `<${name} ${data}>${inner}</${name}>`;
  }
  if (t && typeof t === "object") {
    const o = t as { type?: unknown; render?: unknown };
    if (o.type) return renderTree({ ...el, type: o.type } as unknown, errors, path); // memo
    const inner = await renderTree([props.children, ...elementProps(props)], errors, here);
    return `<${name} ${stable(Object.fromEntries(Object.entries(props).filter(([k]) => !SKIP_PROPS.has(k))))}>${inner}</${name}>`;
  }
  return "";
}

function isNextControl(e: unknown) {
  return e instanceof NextControl;
}

/** تحميل واحد لـ /dashboard لمستخدمٍ بعينه، داخل نطاق طلبٍ مستقلّ */
export async function loadDashboard(
  p: Persona,
  mods: { Layout: (p: { children: unknown }) => unknown; Page: (p: { searchParams: Record<string, string> }) => unknown },
  searchParams: Record<string, string> = {}
): Promise<RenderResult> {
  const ctx: RequestCtx = { memo: new Map(), cookies: sessionCookies(p), token: p.token, fetchCache: new Map(), logical: 0 };
  return als.run(ctx, async () => {
    const errors: string[] = [];
    const { createElement } = await import("react");
    const tree = createElement(mods.Layout as never, null, createElement(mods.Page as never, { searchParams }));
    let text: string;
    try {
      text = await renderTree(tree, errors);
    } catch (e) {
      text = `CONTROL:${(e as Error).message}`;
    }
    return { text, errors, logical: ctx.logical };
  });
}

// ---------- إحصاءات ----------
export function stats(log: Req[], token: string) {
  const mine = log.filter((r) => r.token === token);
  const byKey = new Map<string, number>();
  for (const r of mine) byKey.set(r.key, (byKey.get(r.key) ?? 0) + 1);
  const dupQueries = new Map<string, number>();
  for (const r of mine) dupQueries.set(r.query, (dupQueries.get(r.query) ?? 0) + 1);
  const duplicates = Array.from(dupQueries).filter(([, n]) => n > 1).map(([q, n]) => ({ q: q.slice(0, 160), n }));
  // أقصى تزامن من الطوابع الزمنية (مستقلّ عن عدّاد الشبكة)
  const ev: [number, number][] = [];
  for (const r of mine) ev.push([r.start, 1], [r.end, -1]);
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0, peak = 0;
  for (const [, d] of ev) { cur += d; peak = Math.max(peak, cur); }
  return {
    total: mine.length,
    rq: byKey.get("rpc:crm_report_query") ?? 0,
    projects: byKey.get("table:projects") ?? 0,
    auth: byKey.get("auth:/auth/v1/user") ?? 0,
    peak,
    byKey: Object.fromEntries(Array.from(byKey).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))),
    duplicates,
  };
}

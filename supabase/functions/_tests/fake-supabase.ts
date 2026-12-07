// ============================================================
// قاعدة وهمية في الذاكرة لاختبار دوالّ الحافة دون شبكة ولا قاعدة حقيقية.
//
// تنفّذ فقط ما تستعمله الدوالّ من واجهة supabase-js:
//   from(t).select/insert/upsert/update + eq/in/gte/order/limit + maybeSingle/single، و rpc(name, args).
// القيود الفريدة الحقيقية مكرّرة هنا (external_mid، (platform,page_id,user_ref)، (provider,external_id))
// كي يُختبر سلوك «Meta يعيد الإرسال» كما يحدث على الإنتاج (خطأ 23505).
// لا تُستعمل خارج الاختبارات.
// ============================================================

export type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };

const UNIQUES: Record<string, string[][]> = {
  social_agent_messages: [["id"], ["external_mid"]],
  social_agent_threads: [["id"], ["platform", "page_id", "user_ref"]],
  social_agent_pages: [["page_id"], ["ig_account_id"]],
  crm_lead_intake: [["id"], ["provider", "external_id"]],
};

const DEFAULTS: Record<string, () => Row> = {
  social_agent_threads: () => ({
    user_name: null, status: "bot", project_id: null, lead_intake_id: null, client_id: null,
    last_user_msg_at: null, last_bot_msg_at: null, handed_off_at: null,
  }),
  social_agent_messages: () => ({ external_mid: null, tool_calls: null, model: null, tokens_in: null, tokens_out: null }),
  crm_lead_intake: () => ({
    status: "جديد", attempts: 0, name: null, phone: null, email: null, client_id: null, last_error: null,
    next_retry_at: null, received_at: new Date().toISOString(), raw: {}, channel: null, form_ref: null, ad_ref: null,
  }),
  mkt_event_errors: () => ({ at: new Date().toISOString(), context: null }),
};

/** قيمة عمود، أو مسار jsonb بصيغة PostgREST «col->>key» */
function valueAt(r: Row, col: string): unknown {
  const [base, key] = col.split("->>");
  if (key === undefined) return r[base];
  const obj = r[base] as Record<string, unknown> | null | undefined;
  const v = obj?.[key];
  return v === undefined || v === null ? null : String(v);
}

export class FakeDb {
  tables: Record<string, Row[]> = {};
  rpcs: Record<string, (args: Record<string, unknown>) => unknown> = {};
  rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  /** يُنادى بعد كل إدراج ناجح — لمحاكاة حدث يصل أثناء انتظار الدالّة */
  onInsert?: (table: string, row: Row) => void;
  /** يُنادى بعد كل قراءة (بالنسخ المعادة) — لمحاكاة Worker آخر يغيّر الصفّ بين القراءة والكتابة */
  onSelect?: (table: string, rows: Row[]) => void;
  private seq = 0;

  rows(table: string): Row[] {
    return (this.tables[table] ??= []);
  }

  seed(table: string, rows: Row[]) {
    for (const r of rows) this.rows(table).push({ ...r });
  }

  nextId(): string {
    this.seq++;
    return `00000000-0000-4000-8000-${String(this.seq).padStart(12, "0")}`;
  }

  /** created_at تصاعدي صارم حتى لو لم يتقدّم الوقت */
  nextTs(): string {
    this.seq++;
    return new Date(Date.now() + this.seq).toISOString();
  }

  conflict(table: string, row: Row, cols?: string[]): Row | undefined {
    const sets = cols ? [cols] : (UNIQUES[table] ?? [["id"]]);
    for (const set of sets) {
      if (set.some((c) => row[c] === null || row[c] === undefined)) continue;
      const hit = this.rows(table).find((r) => set.every((c) => r[c] === row[c]));
      if (hit) return hit;
    }
    return undefined;
  }

  insertRow(table: string, input: Row): { row?: Row; error?: Result["error"] } {
    const row: Row = { ...(DEFAULTS[table]?.() ?? {}), id: this.nextId(), created_at: this.nextTs(), ...input };
    if (this.conflict(table, row)) {
      return { error: { code: "23505", message: `duplicate key value violates unique constraint on ${table}` } };
    }
    this.rows(table).push(row);
    this.onInsert?.(table, row);
    return { row };
  }

  from(table: string) {
    return new Query(this, table);
  }

  rpc(name: string, args: Record<string, unknown>): Promise<Result> {
    this.rpcCalls.push({ name, args });
    const fn = this.rpcs[name];
    if (!fn) return Promise.resolve({ data: null, error: { message: `rpc ${name} not stubbed` } });
    try {
      return Promise.resolve({ data: fn(args) ?? null, error: null });
    } catch (e) {
      return Promise.resolve({ data: null, error: { message: e instanceof Error ? e.message : String(e) } });
    }
  }
}

type Filter = (r: Row) => boolean;

class Query implements PromiseLike<Result> {
  private op: "select" | "insert" | "upsert" | "update" = "select";
  private filters: Filter[] = [];
  private payload: Row | Row[] | null = null;
  private upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};
  private orderBy: { col: string; asc: boolean } | null = null;
  private max: number | null = null;
  private mode: "many" | "maybe" | "single" = "many";
  private returning = false;

  constructor(private db: FakeDb, private table: string) {}

  select(_cols?: string) {
    if (this.op === "select") this.op = "select";
    else this.returning = true;
    return this;
  }
  insert(p: Row | Row[]) { this.op = "insert"; this.payload = p; return this; }
  upsert(p: Row, opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) {
    this.op = "upsert"; this.payload = p; this.upsertOpts = opts; return this;
  }
  update(p: Row) { this.op = "update"; this.payload = p; return this; }
  eq(col: string, v: unknown) { this.filters.push((r) => valueAt(r, col) === v); return this; }
  neq(col: string, v: unknown) { this.filters.push((r) => valueAt(r, col) !== v); return this; }
  in(col: string, vs: unknown[]) { this.filters.push((r) => vs.includes(valueAt(r, col))); return this; }
  is(col: string, v: unknown) { this.filters.push((r) => (valueAt(r, col) ?? null) === v); return this; }
  gte(col: string, v: string) { this.filters.push((r) => String(valueAt(r, col) ?? "") >= v); return this; }
  lt(col: string, v: unknown) { this.filters.push((r) => (valueAt(r, col) as number) < (v as number)); return this; }
  order(col: string, opts: { ascending?: boolean } = {}) { this.orderBy = { col, asc: opts.ascending !== false }; return this; }
  limit(n: number) { this.max = n; return this; }
  maybeSingle() { this.mode = "maybe"; return this; }
  single() { this.mode = "single"; return this; }

  then<A = Result, B = never>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve(this.run()).then(ok, bad);
  }

  private shape(rows: Row[]): Result {
    const copies = rows.map((r) => ({ ...r }));
    if (this.mode === "many") return { data: copies, error: null };
    if (this.mode === "maybe") {
      if (copies.length > 1) return { data: null, error: { message: "multiple rows" } };
      return { data: copies[0] ?? null, error: null };
    }
    if (copies.length !== 1) return { data: null, error: { code: "PGRST116", message: `expected 1 row, got ${copies.length}` } };
    return { data: copies[0], error: null };
  }

  private run(): Result {
    const all = this.db.rows(this.table);
    if (this.op === "select") {
      let rows = all.filter((r) => this.filters.every((f) => f(r)));
      if (this.orderBy) {
        const { col, asc } = this.orderBy;
        rows = [...rows].sort((a, b) => {
          const x = String(a[col] ?? ""), y = String(b[col] ?? "");
          return asc ? x.localeCompare(y) : y.localeCompare(x);
        });
      }
      if (this.max !== null) rows = rows.slice(0, this.max);
      const out = this.shape(rows);
      this.db.onSelect?.(this.table, rows);
      return out;
    }
    if (this.op === "insert") {
      const list = Array.isArray(this.payload) ? this.payload : [this.payload as Row];
      const out: Row[] = [];
      for (const p of list) {
        const { row, error } = this.db.insertRow(this.table, p);
        if (error) return { data: null, error };
        out.push(row!);
      }
      return this.returning ? this.shape(out) : { data: null, error: null };
    }
    if (this.op === "upsert") {
      const p = this.payload as Row;
      const cols = this.upsertOpts.onConflict?.split(",").map((c) => c.trim());
      const hit = this.db.conflict(this.table, p, cols);
      if (hit) {
        if (!this.upsertOpts.ignoreDuplicates) Object.assign(hit, p);
        return { data: null, error: null };
      }
      const { error } = this.db.insertRow(this.table, p);
      return { data: null, error: error ?? null };
    }
    // update
    const rows = all.filter((r) => this.filters.every((f) => f(r)));
    for (const r of rows) Object.assign(r, this.payload);
    return this.returning ? this.shape(rows) : { data: null, error: null };
  }
}

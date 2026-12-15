// عميل Supabase وهمي للمتصفح (اختبار F4) — لا شبكة ولا إنتاج.
// يسجّل كل نداء بيانات في window.__calls مع حالة الظهور لحظتها، ويتيح
// window.__emit(table, row) لمحاكاة حدث Realtime (postgres_changes INSERT).
type Call = { t: number; kind: string; vis: DocumentVisibilityState };
type Handler = { table: string; cb: (p: { new: unknown }) => void };
declare global {
  interface Window {
    __calls: Call[];
    __db: { notifications: Record<string, unknown>[]; unread: number; conversations: Record<string, unknown>[] };
    __handlers: Set<Handler>;
    __emit: (table: string, row: Record<string, unknown>) => number;
    __inflight: number; __peakInflight: number;
  }
}
const w = window;
w.__calls = []; w.__handlers = new Set(); w.__inflight = 0; w.__peakInflight = 0;
w.__db = { notifications: [], unread: 0, conversations: [{ id: "c1", unread: 0 }] };
w.__emit = (table, row) => {
  if (table === "notifications") w.__db.notifications.unshift(row);
  if (table === "messages") {
    w.__db.unread++;
    const c = w.__db.conversations.find((x) => x.id === row.conversation_id);
    if (c) c.unread = Number(c.unread ?? 0) + 1;
  }
  let n = 0;
  for (const h of Array.from(w.__handlers)) if (h.table === table) { h.cb({ new: row }); n++; }
  return n;
};

// زمن استجابة الشبكة الوهمي: يكشف التراكم (نداءات متداخلة) إن وُجد
async function respond<T>(kind: string, value: () => T): Promise<{ data: T; error: null }> {
  w.__calls.push({ t: performance.now(), kind, vis: document.visibilityState });
  w.__inflight++; w.__peakInflight = Math.max(w.__peakInflight, w.__inflight);
  await new Promise((r) => setTimeout(r, 40));
  w.__inflight--;
  return { data: value(), error: null };
}

function query(table: string) {
  const q = {
    select: () => q, order: () => q, limit: () => q, eq: () => q,
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
      respond(`table:${table}`, () => (table === "notifications" ? w.__db.notifications.slice(0, 15) : [])).then(ok, bad),
  };
  return q;
}

export function createClient() {
  return {
    from: (table: string) => query(table),
    rpc: (fn: string) => respond(`rpc:${fn}`, () =>
      fn === "chat_unread_count" ? w.__db.unread : fn === "my_conversations" ? w.__db.conversations.map((c) => ({ ...c })) : null),
    channel: () => {
      const mine: Handler[] = [];
      const ch = {
        on: (_t: string, f: { table: string }, cb: Handler["cb"]) => { mine.push({ table: f.table, cb }); return ch; },
        subscribe: () => { mine.forEach((h) => w.__handlers.add(h)); return ch; },
        _mine: mine,
      };
      return ch;
    },
    removeChannel: (ch: { _mine: Handler[] }) => { ch._mine.forEach((h) => w.__handlers.delete(h)); },
  };
}

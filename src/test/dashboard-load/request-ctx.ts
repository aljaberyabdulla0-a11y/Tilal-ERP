// سياق الطلب لعُدّة القياس — بلا استيراد react (يستورده بديل react نفسه).
import { AsyncLocalStorage } from "node:async_hooks";

// ---------- سياق الطلب ----------
export type RequestCtx = {
  memo: Map<unknown, unknown>;
  cookies: Map<string, string>;
  token: string;
  /** إزالة تكرار GET داخل التحميل — كما يفعل React المضمَّن في Next 14.2 */
  fetchCache: Map<string, Promise<Response>>;
  logical: number; // نداءات fetch قبل إزالة التكرار
};
export const als = new AsyncLocalStorage<RequestCtx>();

/** بديل React.cache: مذكّرة لكل طلب (Object.is على المُعطيات بالترتيب) */
export function fakeCache<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R {
  return (...args: A) => {
    const ctx = als.getStore();
    if (!ctx) return fn(...args); // خارج طلب: بلا تذكّر (سلوك React)
    let node = ctx.memo.get(fn) as Map<unknown, unknown> | undefined;
    if (!node) ctx.memo.set(fn, (node = new Map()));
    for (const a of args) {
      let next = node.get(a) as Map<unknown, unknown> | undefined;
      if (!next) node.set(a, (next = new Map()));
      node = next;
    }
    const DONE = "__value__";
    if (node.has(DONE)) return node.get(DONE) as R;
    try {
      const v = fn(...args);
      node.set(DONE, v);
      return v;
    } catch (e) {
      throw e; // لا يُذكَر الفشل المتزامن
    }
  };
}

export function fakeCookies() {
  const ctx = als.getStore();
  const jar = ctx?.cookies ?? new Map<string, string>();
  return {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => Array.from(jar, ([name, value]) => ({ name, value })),
    has: (name: string) => jar.has(name),
    set: () => { throw new Error("cookies().set in Server Component"); },
  };
}


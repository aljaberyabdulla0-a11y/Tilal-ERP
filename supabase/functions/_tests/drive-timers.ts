// ============================================================
// Runs a social-agent request to the end under fake setTimeout.
//
// The handler waits on fake timers (the 4 s debounce, the 5 s echo wait) AND on real async work that fake
// timers do not control — crypto.subtle (HMAC of the signature), JSON parsing, chained promises. The old
// loop stopped after 400 turns, whatever the wall clock: on a busy machine crypto.subtle had not finished
// within those turns, so a correct handler failed with «handler did not finish» (1–4 random tests per run).
//
// Here the bound is real time (Date is not faked: toFake is ["setTimeout"]). Each turn advances the fake
// clock (extra fake time is harmless: the handler only sleeps) and yields to the real event loop so the
// non-timer work can finish.
// ============================================================
import { vi } from "vitest";

export async function runToEnd<T>(start: () => Promise<T>, wallLimitMs = 15_000): Promise<T> {
  let done = false;
  let res: T | undefined;
  let err: unknown;
  start().then((r) => { res = r; done = true; }, (e) => { err = e; done = true; });
  const deadline = Date.now() + wallLimitMs;
  while (!done && Date.now() < deadline) {
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => setImmediate(r));
  }
  if (err) throw err;
  if (!done) throw new Error(`handler did not finish within ${wallLimitMs} ms of real time`);
  return res as T;
}

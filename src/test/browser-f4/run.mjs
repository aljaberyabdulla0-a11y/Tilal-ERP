// ============================================================
// F4 في متصفح حقيقي (Chrome headless عبر CDP) — المكوّنات الحقيقية فوق عميلٍ وهمي.
//   node src/test/browser-f4/build.mjs <dir> && node src/test/browser-f4/run.mjs <dir>
// تبويبان A وB من نفس الصفحة، والتبديل بينهما يُخفي الآخر (visibilitychange حقيقي).
// خنق مؤقّتات الخلفية في Chrome معطّل عمداً: أيّ توقّفٍ يُرى هو من F4 لا من المتصفح.
// المراحل (زمن حقيقي ≈ ٢٫٥ دقيقة):
//   P1 ٣٣ث: A ظاهر، B مخفي — A يستطلع، B صامت؛ حدث Realtime في B المخفي يُحمَّل.
//   P2 ٦٥ث: B ظاهر، A مخفي — A بلا استطلاع (رغم فوات ٣ دورات للنافذة)؛ أحداث Realtime
//           في A المخفي تُحمَّل فوراً؛ B يستأنف بنداءٍ واحد ثم دوراته.
//   P3 ٣٥ث: A ظاهر، B مخفي — A نداءٌ واحد فوراً لكل مستطلِع (لا تراكم) ثم دوراته؛ B صامت.
// ============================================================
import path from "node:path";
import { pathToFileURL } from "node:url";
import { launch } from "./cdp.mjs";

const dir = path.resolve(process.argv[2] ?? "out");
const url = pathToFileURL(path.join(dir, "index.html")).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KINDS = ["table:notifications", "rpc:chat_unread_count", "rpc:my_conversations"];
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? "  " + JSON.stringify(detail) : ""}`); };

const b = await launch({ headless: true });
console.log("browser:", b.version);
try {
  const A = await b.newTab(url);
  const B = await b.newTab(url);
  await sleep(1500);
  await A.activate();
  await sleep(500);
  const calls = (tab) => tab.evaluate("window.__calls.map(c => ({...c}))");
  const now = (tab) => tab.evaluate("performance.now()");
  const vis = (tab) => tab.evaluate("document.visibilityState");
  const nums = (tab) => tab.evaluate(`Array.from(document.querySelectorAll('#root *')).filter(e => !e.children.length && /^\\d+\\+?$/.test(e.textContent.trim())).map(e => e.textContent.trim())`);
  const count = (list, from, to) => Object.fromEntries(KINDS.map((k) => [k, list.filter((c) => c.kind === k && c.t >= from && c.t < to).length]));
  const realtimeHandlers = (tab) => tab.evaluate("window.__handlers.size");

  check("initial mount: كل مكوّن نادى مرةً (A وB)", JSON.stringify(count(await calls(A), 0, 1e12)) === JSON.stringify({ "table:notifications": 1, "rpc:chat_unread_count": 1, "rpc:my_conversations": 1 }) &&
    JSON.stringify(count(await calls(B), 0, 1e12)) === JSON.stringify({ "table:notifications": 1, "rpc:chat_unread_count": 1, "rpc:my_conversations": 1 }));
  check("Realtime مشترك في التبويبين (٣ مستمعين لكلٍّ)", (await realtimeHandlers(A)) === 3 && (await realtimeHandlers(B)) === 3, { A: await realtimeHandlers(A), B: await realtimeHandlers(B) });

  // ---------- P1 ----------
  const p1 = { A: await now(A), B: await now(B) };
  check("P1 الظهور: A ظاهر و B مخفي", (await vis(A)) === "visible" && (await vis(B)) === "hidden");
  await sleep(10_000);
  const tEmitB = await now(B);
  const nB = await B.evaluate(`window.__emit("notifications", { id: "n-b1", is_read: false, type: "info", title: "b", body: "", link: null, created_at: new Date().toISOString() })`);
  await sleep(23_000);
  const e1 = { A: await now(A), B: await now(B) };
  const cA1 = count(await calls(A), p1.A, e1.A), cB1 = count(await calls(B), p1.B, e1.B);
  check("P1 A ظاهر يستطلع: جرس ١، عدّاد ١، نافذة ١", JSON.stringify(cA1) === JSON.stringify({ "table:notifications": 1, "rpc:chat_unread_count": 1, "rpc:my_conversations": 1 }), cA1);
  check("P1 B مخفي: لا استطلاع — النداء الوحيد من Realtime", JSON.stringify(cB1) === JSON.stringify({ "table:notifications": 1, "rpc:chat_unread_count": 0, "rpc:my_conversations": 0 }) && nB === 1, cB1);
  const rtB = (await calls(B)).filter((c) => c.t >= tEmitB && c.t < tEmitB + 500);
  check("P1 Realtime في B المخفي حمّل الإشعار فوراً (<500ms) والجرس يعرضه", rtB.length === 1 && rtB[0].vis === "hidden" && (await nums(B)).includes("1"), { rtB, nums: await nums(B) });

  // ---------- P2 ----------
  // بداية المرحلة تُقرأ قبل التبديل: نداء العودة يقع لحظة التبديل نفسها
  const p2 = { A: await now(A), B: await now(B) };
  await B.activate();
  await sleep(300);
  check("P2 الظهور: B ظاهر و A مخفي", (await vis(A)) === "hidden" && (await vis(B)) === "visible");
  await sleep(10_000);
  const tEmitA = await now(A);
  await A.evaluate(`window.__emit("notifications", { id: "n-a1", is_read: false, type: "info", title: "a", body: "", link: null, created_at: new Date().toISOString() })`);
  await A.evaluate(`window.__emit("messages", { id: "m-a1", conversation_id: "c1", sender_id: "x", body: "hi", created_at: new Date().toISOString() })`);
  await sleep(55_000);
  const e2 = { A: await now(A), B: await now(B) };
  const allA2 = (await calls(A)).filter((c) => c.t >= p2.A && c.t < e2.A);
  const rtA = allA2.filter((c) => c.t >= tEmitA && c.t < tEmitA + 1000);
  check("P2 A مخفي ٦٥ث: صفر استطلاع — كل نداءاته الثلاثة من أحداث Realtime", allA2.length === 3 && rtA.length === 3 && allA2.every((c) => c.vis === "hidden"), count(allA2, 0, 1e12));
  const resumeB = (await calls(B)).filter((c) => c.t >= p2.B && c.t < p2.B + 1000);
  check("P2 B عاد ظاهراً: نداءٌ واحد فوراً لكل مستطلِع (فاتت دورة)", JSON.stringify(count(resumeB, 0, 1e12)) === JSON.stringify({ "table:notifications": 1, "rpc:chat_unread_count": 1, "rpc:my_conversations": 1 }), count(resumeB, 0, 1e12));
  const cB2 = count(await calls(B), p2.B, e2.B);
  check("P2 B يستطلع بانتظام بعدها: جرس ١+٢، عدّاد ١+٢، نافذة ١+٣", JSON.stringify(cB2) === JSON.stringify({ "table:notifications": 3, "rpc:chat_unread_count": 3, "rpc:my_conversations": 4 }), cB2);

  // ---------- P3 ----------
  const p3 = { A: await now(A), B: await now(B) };
  await A.activate();
  await sleep(300);
  check("P3 الظهور: A ظاهر و B مخفي", (await vis(A)) === "visible" && (await vis(B)) === "hidden");
  await sleep(1000);
  const resumeA = (await calls(A)).filter((c) => c.t >= p3.A && c.t < p3.A + 1300);
  check("P3 A عاد بعد ٦٥ث: نداءٌ واحد لكل مستطلِع — لا تراكم (لا ٣ للنافذة)", JSON.stringify(count(resumeA, 0, 1e12)) === JSON.stringify({ "table:notifications": 1, "rpc:chat_unread_count": 1, "rpc:my_conversations": 1 }), count(resumeA, 0, 1e12));
  await sleep(34_000);
  const e3 = { A: await now(A), B: await now(B) };
  const cA3 = count(await calls(A), p3.A, e3.A), cB3 = count(await calls(B), p3.B, e3.B);
  check("P3 A يستطلع بانتظام: جرس ١+١، عدّاد ١+١، نافذة ١+١", JSON.stringify(cA3) === JSON.stringify({ "table:notifications": 2, "rpc:chat_unread_count": 2, "rpc:my_conversations": 2 }), cA3);
  check("P3 B مخفي: صفر نداء", Object.values(cB3).every((n) => n === 0), cB3);
  check("لا ضياع: A يعرض الإشعار والرسالة اللذين وصلا وهو مخفي (جرس ١، عدّاد ١، نافذة ١)", JSON.stringify((await nums(A)).sort()) === JSON.stringify(["1", "1", "1"]), await nums(A));
  check("لا ضياع: B يعرض إشعاره فقط (التبويبان مستقلّان)", JSON.stringify(await nums(B)) === JSON.stringify(["1"]), await nums(B));
  check("لا نداءات متراكبة لأيّ تبويب (أقصى تزامن ≤ ٣ = المستطلِعون الثلاثة)", (await A.evaluate("window.__peakInflight")) <= 3 && (await B.evaluate("window.__peakInflight")) <= 3,
    { A: await A.evaluate("window.__peakInflight"), B: await B.evaluate("window.__peakInflight") });
  check("Realtime بقي مشتركاً طوال الوقت", (await realtimeHandlers(A)) === 3 && (await realtimeHandlers(B)) === 3);
} finally {
  await b.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

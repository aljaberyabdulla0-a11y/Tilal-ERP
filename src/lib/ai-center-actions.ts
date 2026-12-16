// ============================================================
// إجراءات مركز الذكاء — المنطق الخالص: نتيجة الإجراء، وترجمة أخطاء
// دوالّ 237 إلى رموز، وما يُعرض من إجراءات لكل حالة.
// بلا خادم ولا قاعدة: يستعمله actions.ts والواجهة والاختبارات.
// ============================================================

export type ActionError =
  | "signed_out" | "forbidden" | "bad_input" | "not_visible" | "closed" | "held_by_other"
  | "employee_inactive" | "employee_out_of_team" | "agent_missing" | "not_installed"
  | "busy" | "not_applied" | "unknown" | "failed";

/** لا تحمل صفّ القاعدة: الدوالّ تعيد المحادثة كاملةً وفيها معرّف الزبون عند Meta */
export type ActionResult = { ok: true } | { ok: false; error: ActionError };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

// نصوص الرفض كما تكتبها دوالّ 237 (اختبار المرآة يقارنها بالملفّ)
export const DB_MESSAGES: [string, ActionError][] = [
  ["يتطلّب تسجيل الدخول", "signed_out"],
  ["لا صلاحية", "forbidden"],
  ["المحادثة غير موجودة أو خارج نطاقك", "not_visible"],
  ["المحادثة مغلقة", "closed"],
  ["المحادثة مستلمة من موظف آخر", "held_by_other"],
  ["الموظف غير موجود أو غير فعّال", "employee_inactive"],
  ["لا يمكنك الإسناد لموظف خارج فريقك", "employee_out_of_team"],
  ["الوكيل غير موجود", "agent_missing"],
];

// القاعدة تراجعت عن العملية كاملةً: لا شيء تغيّر، والمحاولة الثانية آمنة
const BUSY = new Set(["55P03", "57014", "40P01", "40001", "PGRST000", "PGRST001", "PGRST002", "PGRST003"]);

export function describeDbError(e: { code?: string | null; message?: string | null }): ActionError {
  const known = DB_MESSAGES.find(([text]) => e.message?.includes(text));
  if (known) return known[1];
  // بلا رمز: انقطع الاتصال بعد الإرسال، وقد تكون العملية تمّت
  if (!e.code) return "unknown";
  if (BUSY.has(e.code)) return "busy";
  if (e.code === "PGRST202" || e.code === "42883") return "not_installed";
  if (e.code === "PGRST301" || e.code === "PGRST303") return "signed_out";
  if (e.code === "42501") return "forbidden";
  return "failed";
}

export type ThreadAction = "take" | "assign" | "close" | "giveBack" | "reopen";

/** mine: استلمها صاحب الجلسة نفسه، فلا معنى لأن يستلمها ثانيةً */
export function threadActions(status: string, mine: boolean): ThreadAction[] {
  if (status === "bot") return ["take", "assign", "close"];
  if (status === "human") return mine ? ["giveBack", "assign", "close"] : ["take", "giveBack", "assign", "close"];
  if (status === "closed") return ["reopen"];
  return [];
}

// ============================================================
// إجراءات مركز الذكاء — المنطق الخالص: نتيجة الإجراء، وترجمة أخطاء
// دوالّ 237 إلى رموز، وما يُعرض من إجراءات لكل حالة.
// بلا خادم ولا قاعدة: يستعمله actions.ts والواجهة والاختبارات.
// ============================================================

export type ActionError =
  | "signed_out" | "forbidden" | "bad_input" | "not_visible" | "closed" | "held_by_other"
  | "employee_inactive" | "employee_out_of_team" | "agent_missing" | "not_installed"
  | "page_missing" | "instructions_changed" | "too_long"
  | "integration_invalid" | "page_exists" | "instagram_taken" | "no_token"
  | "draft_gone" | "window_closed" | "take_first" | "sending" | "meta_refused" | "send_unknown"
  | "busy" | "not_applied" | "unknown" | "failed";

/** لا تحمل صفّ القاعدة: الدوالّ تعيد المحادثة كاملةً وفيها معرّف الزبون عند Meta */
export type ActionResult = { ok: true } | { ok: false; error: ActionError };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** معرّف صفحة فيسبوك: أرقام، وليس uuid */
export const isPageId = (v: unknown): v is string => typeof v === "string" && /^\d{5,30}$/.test(v);

/** حدّ تعليمات الصفحة: تُرسَل مع كل ردّ. هو نفسه في sql/250 */
export const MAX_INSTRUCTIONS = 6000;
/** كما تحفظه القاعدة: بلا CR ولا فراغ في الطرفين */
export const cleanInstructions = (s: string | null) => (s ?? "").replace(/\r/g, "").trim();

/** حدّ الرسالة الواحدة عند Meta، كما تفحصه ai_reply_claim */
export const replyLimit = (platform: string) => (platform === "instagram" ? 1000 : 2000);
/** Meta تسمح بالردّ الحرّ خلال ٢٤ ساعة من آخر رسالة للزبون */
export const replyWindowOpen = (lastUserMsgAt: string | null, now: Date) =>
  !!lastUserMsgAt && now.getTime() - new Date(lastUserMsgAt).getTime() < 24 * 3600_000;

/** نموذج إضافة صفحة. معرّف الصفحة من التكامل، فلا يُطلب. */
export type NewPage = { integrationId: string; brand: string; instagramId: string; projectIds: string[]; defaultProjectId: string | null; assignTo: string | null };
export const isInstagramId = (v: string) => v === "" || isPageId(v);

// نصوص الرفض كما تكتبها دوالّ 237 و250–252 (اختبار المرآة يقارنها بالملفّات)
export const DB_MESSAGES: [string, ActionError][] = [
  ["يتطلّب تسجيل الدخول", "signed_out"],
  ["لا صلاحية", "forbidden"],
  ["المحادثة غير موجودة أو خارج نطاقك", "not_visible"],
  ["المحادثة مغلقة", "closed"],
  ["المحادثة مستلمة من موظف آخر", "held_by_other"],
  ["الموظف غير موجود أو غير فعّال", "employee_inactive"],
  ["لا يمكنك الإسناد لموظف خارج فريقك", "employee_out_of_team"],
  ["الوكيل غير موجود", "agent_missing"],
  ["الصفحة غير موجودة", "page_missing"],
  ["تغيّرت التعليمات بعد فتحها للتعديل", "instructions_changed"],
  ["التعليمات أطول من", "too_long"],
  ["الردّ أطول من حدّ القناة", "too_long"],
  ["بيانات الصفحة غير صحيحة", "bad_input"],
  ["الردّ فارغ", "bad_input"],
  ["التكامل لا يصلح لصفحة", "integration_invalid"],
  ["الصفحة مسجّلة للوكيل مسبقاً", "page_exists"],
  ["حساب إنستغرام مربوط بصفحة أخرى", "instagram_taken"],
  ["لا رمز محفوظ لهذه الصفحة", "no_token"],
  ["المسودّة لم تعد متاحة", "draft_gone"],
  ["انتهت نافذة الردّ", "window_closed"],
  ["استلم المحادثة قبل أن تكتب فيها", "take_first"],
  ["ردٌّ آخر قيد الإرسال", "sending"],
];

// القاعدة تراجعت عن العملية كاملةً: لا شيء تغيّر، والمحاولة الثانية آمنة
const BUSY = new Set(["55P03", "57014", "40P01", "40001", "PGRST000", "PGRST001", "PGRST002", "PGRST003"]);

export function describeDbError(e: { code?: string | null; message?: string | null }): ActionError {
  const known = DB_MESSAGES.find(([text]) => e.message?.includes(text));
  if (known) return known[1];
  // بلا رمز: انقطع الاتصال بعد الإرسال، وقد تكون العملية تمّت
  if (!e.code) return "unknown";
  if (BUSY.has(e.code)) return "busy";
  if (e.code === "meta_refused") return "meta_refused";
  if (e.code === "meta_unknown") return "send_unknown";
  // 0A000: وضع الموافقة قبل تطبيق 252
  if (e.code === "PGRST202" || e.code === "42883" || e.code === "0A000") return "not_installed";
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

import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

// ============================================================
// أدوات معرفة دور المستخدم الحالي (تُستخدم في صفحات الخادم).
//
// كلها ملفوفة بـ cache() من React لسبب مهم للسرعة: الصفحة الواحدة
// تسأل عن الدور من أماكن متعددة (التخطيط + الصفحة + شريط التبويبات)،
// وكل سؤال كان يعني رحلة شبكة لخادم المصادقة ثم رحلة لجدول الأدوار.
// مع cache() تُحسب مرة واحدة لكل طلب وتُعاد بقية المرات فوراً.
//
// ⚠️ هذه للواجهة فقط — لإخفاء الأزرار والأقسام. الحماية الحقيقية في
// سياسات RLS داخل القاعدة (sql/036 و sql/037)، فلو تحايل أحد على
// الواجهة لم يحصل على بيانات ليست له.
// ============================================================

export type UserRole =
  | "admin"
  | "accountant"
  | "hr"
  | "supervisor"
  | "followup_manager"
  | "relationship_manager"
  | "broker"
  | "marketing"
  | "viewer"
  | "employee";

const ROLES: UserRole[] = [
  "admin",
  "accountant",
  "hr",
  "supervisor",
  "followup_manager",
  "relationship_manager",
  "broker",
  "marketing",
  "viewer",
  "employee",
];

// ⚠️ لا دور باسم "finance": المالية هي accountant منذ sql/068. دوران
//    بنفس العمل يفترقان مع الوقت فتُمنح صلاحية لأحدهما وتُنسى للآخر.

// المستخدم الحالي — استدعاء واحد لخادم المصادقة لكل طلب
export const getCurrentUser = cache(async () => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user;
});

// جلب دور المستخدم الحالي من جدول profiles
export const getUserRole = cache(async (): Promise<UserRole> => {
  const user = await getCurrentUser();
  if (!user) return "employee";

  const supabase = await createClient();
  const { data } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single();

  const role = data?.role as UserRole | undefined;
  // أي قيمة غير معروفة تُعامل كموظف — الأقل صلاحية هو الافتراض الآمن
  return role && ROLES.includes(role) ? role : "employee";
});

// ============================================================
// هل الحساب ما زال على رأس العمل؟
//
// من أُنهيت خدمته يُحظر حسابه في auth، لكن رمزاً كان بيده يبقى
// صالحاً حتى ينتهي أجله — فلا يكفي الحظر وحده لطرده من الشاشات.
// تُقرأ من دالة في القاعدة لا من جدول، فتبقى القاعدة مصدر الحقيقة
// الوحيد وتحكم الاستعلامات كما تحكم الواجهة (sql/045).
// ============================================================
export const isAccountActive = cache(async (): Promise<boolean> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_account_active");
  // عند تعذّر الفحص نفترض النشاط: عطلٌ في الشبكة يجب ألّا يقفل
  // النظام في وجه الجميع.
  if (error) return true;
  return data !== false;
});

// اختصار: هل المستخدم الحالي مدير؟
export const isAdmin = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "admin";
});

// ============================================================
// دورا المالية والموارد البشرية — فصل الواجبات (sql/068).
//
// الموارد البشرية **تُحضّر** الكشف، والمحاسب **يعتمده** فيدخل
// الدفاتر. فمن يبني الرقم لا يوقّعه، ومن يوقّعه لا يبنيه.
//
// ⚠️ الثلاث تطابق can_manage_finance() و can_manage_hr() و
//    can_see_payroll() في القاعدة حرفياً. لو تغيّرت هناك فغيّرها
//    هنا، وإلا ظهر زرٌّ لا يعمل أو اختفى زرٌّ يعمل.
// ============================================================
export const isAccountant = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "accountant";
});

export const isHr = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "hr";
});

// من يمسّ دفاتر الشركة: يعتمد، ويقفل الفترة، ويحصّل، ويصرف
export const canManageFinance = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  return role === "admin" || role === "accountant";
});

// من يُحضّر ملفّ الموظف: الكشف والدوام والإجازة والسلفة
export const canManageHr = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  return role === "admin" || role === "hr";
});

// من يرى أرقام الرواتب — الطرفان معاً
export const canSeePayroll = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  return role === "admin" || role === "accountant" || role === "hr";
});

// هل هو مشرف؟ (المدير ليس مشرفاً — له صلاحياته الكاملة أصلاً)
export const isSupervisor = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "supervisor";
});

// من يرى أكثر من نفسه: المدير أو المشرف
export const canSeeTeam = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  return role === "admin" || role === "supervisor";
});

// هل هو مدير المتابعة؟ (المتابعة التشغيلية اليومية — sql/040)
export const isFollowupManager = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "followup_manager";
});

// حساب شركة وسيطة خارجية (ليس موظفاً في تلال) — sql/043
export const isBroker = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "broker";
});

// مدير العلاقات: يتابع الشركات التي تحت مظلته في مشروعه
export const isRelationshipManager = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "relationship_manager";
});

// من يفتح شاشات الوساطة (الشركات والطلبات والعمولات):
// المدير يديرها، ومدير العلاقات ومشرف المشروع يرون نطاقهم منها.
//
// ⚠️ مدير العلاقات **علاقةٌ لا دور** (sql/128): من له rm_id في إسناد شركة —
//    ومدراء العلاقات الحقيقيون موظفون بدور employee. والمشرف بإشرافه على
//    مشروعٍ فيه وسطاء. كلاهما من my_broker_scope() في القاعدة.
export const canSeeBrokers = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  if (role === "admin" || role === "relationship_manager") return true;
  if (role === "broker") return false;
  const supabase = await createClient();
  const { data } = await supabase.rpc("my_broker_scope");
  const s = data as { rm?: boolean; supervisor?: boolean } | null;
  return Boolean(s?.rm || s?.supervisor);
});

// ============================================================
// التسويق والمُطالِع — قراءة بلا كتابة (sql/084).
//
// ⚠️ إخفاء الأزرار هنا ليس حمايةً بل صدقاً مع المستخدم. الحماية في
//    القاعدة، لكن لها خاصيّة يجب معرفتها: RLS تمنع التعديل **صمتاً**
//    — صفر صفوف بلا خطأ. فزرٌّ ظاهر لمن لا يملك يُظهر «حُفظ» ولم
//    يُحفظ شيء. لذلك يُخفى الزرّ، لا لأن إظهاره ثغرة بل لأنه كذب.
// ============================================================
export const isMarketing = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "marketing";
});

export const isViewer = cache(async (): Promise<boolean> => {
  return (await getUserRole()) === "viewer";
});

// يقرأ الـCRM كلّه ولا يكتب فيه — يطابق can_read_all_crm() في القاعدة
export const canReadAllCrm = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  return role === "marketing" || role === "viewer";
});

// من يملك تعديل بيانات العملاء والفرص. الموظف يملكها على عملائه،
// والتسويق والمُطالِع لا يملكانها على أحد.
export const canWriteCrm = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  return role !== "marketing" && role !== "viewer" && role !== "broker";
});

// من يدخل قسم المخزون ويعدّل فيه — يطابق can_manage_inventory() في القاعدة.
// ⚠️ لو تغيّرت القاعدة هنا فغيّرها هناك أيضاً، وإلا ظهر زرّ لا يعمل.
export const canManageInventory = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  return role === "admin" || role === "followup_manager";
});

// ============================================================
// قسم التسويق (sql/121).
//
// الدخول بالدور `marketing` أو بعضوية فريق التسويق (mkt_team) على ملفّ
// الموظف — فمصمّمٌ بدور `employee` يدخل القسم بلا تغيير دوره. والدور
// الوظيفي يُقرأ من القاعدة (my_mkt_role) لا من الجلسة.
//
// ⚠️ الأربع تطابق can_read_marketing() و can_write_marketing() و
//    is_marketing_manager() و can_read_marketing_money() حرفياً.
// ============================================================
// ضبط الجودة (sql/230): البند يظهر للمدير العام ولعضو فعّال في فريق مراجعة
export const seesQualityControl = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  if (role === "admin") return true;
  if (role === "broker") return false;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_review_team_ids");
  if (error) return false;
  return Array.isArray(data) && data.length > 0;
});

export const getMyMktRole = cache(async (): Promise<string | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("my_mkt_role");
  if (error) return null; // قبل 121 لا فريق
  return (data as string | null) ?? null;
});

export const canReadMarketing = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  if (role === "admin" || role === "marketing" || role === "viewer") return true;
  return (await getMyMktRole()) !== null;
});

export const canWriteMarketing = cache(async (): Promise<boolean> => {
  const role = await getUserRole();
  if (role === "admin" || role === "marketing") return true;
  return (await getMyMktRole()) !== null;
});

export const isMarketingManager = cache(async (): Promise<boolean> => {
  if ((await getUserRole()) === "admin") return true;
  return (await getMyMktRole()) === "مدير التسويق";
});

// من يفتح مركز الذكاء الاصطناعي: جداول وكيل الرسائل تُقرأ بـ
// can_manage_lead_intake() وحدها (sql/218 §10، وسياسات 235s و 235t).
// ⚠️ تطابقها حرفياً: المدير، ومدير المتابعة، ومدير التسويق. توسيعها هنا
//    وحدها يفتح شاشةً فارغة لمن لا تسمح له القاعدة.
export const canManageLeadIntake = cache(async (): Promise<boolean> => {
  return (await isFollowupManager()) || (await isMarketingManager());
});

// من يفتح نموذج «تعديل» العميل الكامل: المدير، ومدير التسويق على كل
// الليدات (sql/212). نقل الملكية يبقى للإدارة — guard_client_owner.
export const canEditAnyClient = cache(async (): Promise<boolean> => {
  return isMarketingManager();
});

// من يُعرض له زرّ «تعديل» بطاقة العميل: من سبقوا، ومشرف المبيعات على
// عملاء فريقه. قاعدته موجودة من قبل: «update own clients» تشمل
// my_scope_employees() (فريقه)، و guard_client_owner يسمح له بنقل
// العميل بين موظفي فريقه لا خارجه.
export const canEditClientCard = cache(async (): Promise<boolean> => {
  return (await canEditAnyClient()) || (await isSupervisor());
});

// أرقام التسويق المالية: القسم نفسه والمحاسب (يدفع المصروف)
export const canReadMarketingMoney = cache(async (): Promise<boolean> => {
  if ((await getUserRole()) === "accountant") return true;
  return canReadMarketing();
});

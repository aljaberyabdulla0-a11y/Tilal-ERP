import { canManageLeadIntake, canSeeBrokers, getCurrentUser, getMyMktRole, getUserRole, isAccountActive, seesQualityControl } from "@/lib/auth";
import { getT } from "@/lib/i18n/server";
import AppShell, { NavItem } from "./app-shell";
import type { PaletteAction } from "@/components/dashboard/command-palette";
import type { Dictionary } from "@/lib/i18n/dictionaries/ar";

// ============================================================
// إجراءات مركز الأوامر (Ctrl+K) لكل دور — بنفس منطق القائمة: لا يُعرض
// إجراءٌ يفتح شاشةً ليست للدور. والصلاحية الفعلية تبقى في القاعدة:
// زرّ «فاتورة جديدة» لغير من يدير المال يصل إلى شاشةٍ ترفضه.
// ============================================================
function paletteActions(role: string, t: Dictionary, finance: boolean): PaletteAction[] {
  const a = t.dash.actions;
  const crmWriter = ["admin", "supervisor", "employee", "relationship_manager"].includes(role);
  const list: (PaletteAction | false)[] = [
    crmWriter && { href: "/dashboard/clients/new", label: a.newLead, icon: "person_add" },
    ["admin", "supervisor", "employee"].includes(role) && { href: "/dashboard/reservations/new", label: a.newReservation, icon: "key" },
    !["broker", "viewer", "marketing"].includes(role) && { href: "/dashboard/tasks/new", label: a.newTask, icon: "add_task" },
    finance && { href: "/dashboard/invoices/new", label: a.newInvoice, icon: "receipt_long" },
    finance && { href: "/dashboard/invoices", label: a.recordPayment, icon: "point_of_sale" },
    finance && { href: `/dashboard/accounting/moves/new?dir=${encodeURIComponent("صرف")}`, label: a.recordExpense, icon: "payments" },
    ["admin", "supervisor", "relationship_manager"].includes(role) && { href: "/dashboard/brokers/requests", label: a.brokerRequests, icon: "real_estate_agent" },
    role === "broker" && { href: "/dashboard/broker/leads/new", label: a.newBrokerLead, icon: "person_add" },
    role === "broker" && { href: "/dashboard/broker/units", label: a.brokerUnits, icon: "apartment" },
    role === "marketing" && { href: "/dashboard/marketing/campaigns/new", label: a.newCampaign, icon: "add_circle" },
    !["broker", "viewer"].includes(role) && { href: "/dashboard/me/leaves", label: a.myLeaves, icon: "beach_access" },
    !["broker", "viewer"].includes(role) && { href: "/dashboard/chat", label: a.chat, icon: "chat" },
  ];
  return list.filter((x): x is PaletteAction => !!x);
}
import ChatWidget from "@/components/chat-widget";
import LogoutButton from "./logout-button";
import { BROKER_LOGIN_DOMAIN } from "@/lib/types";

// ============================================================
// التخطيط العام لكل صفحات النظام — يبني قائمة التنقّل حسب الدور.
//
// الأدوار الأربعة:
// وبندان يجمعان ما تفرّق: **المالية** (فواتير + عمولات + محاسبة)
// و**HR** (موظفون + دوام + إجازات + رواتب). كلاهما بوابةٌ تُفتح
// فيُختار منها — والصلاحيات داخلها كما كانت قبل الجمع، لا تتوسّع
// بندٌ ولا يضيق.
//
//   المدير       : كل شيء.
//   المحاسب      : لوحة · مهام · محادثات · **المالية كاملةً**
//                  (فواتير وعمولات ومحاسبة ورواتب) · بوابته
//                  الشخصية · إعداداته. لا عملاء ولا مشاريع ولا
//                  ملفّات موظفين — يُرحّل ويدفع لا غير (sql/068).
//   موارد بشرية  : لوحة · مهام · محادثات · **HR كاملةً** (موظفون
//                  ودوام وإجازات وبناء الكشوف) · إعداداته. لا
//                  محاسبة ولا اعتماد كشف: تبني ولا توقّع.
//   المشرف       : لوحة · مهام · محادثات · CRM · المالية (فواتيرُ
//                  وحدها) · HR · إعداداته. **بلا محاسبة ولا عمولات
//                  ولا الدوام الإداري** — يرى نطاق مشروعه فقط،
//                  وسياسات القاعدة تفرض ذلك لا هذه القائمة.
//   مدير المتابعة: لوحة · مهام · محادثات · المخزون · الموظفون ·
//                  الاتصالات · إعداداته. **بلا محاسبة ولا فواتير ولا
//                  رواتب** — متابعة تشغيلية لا مالية (sql/040).
//                  يستثنى من ذلك الاستقطاعات: يسجّلها على الموظفين
//                  وتُحتسب في كشف الراتب القادم (sql/041).
//   مدير العلاقات: لوحة · الوساطة (شركاته وليداتها وعمولاتها) ·
//                  مهام · محادثات · HR · إعداداته (sql/043).
//   شركة وسيطة   : **حساب خارجي** — لوحتها · ليداتها · استحقاقاتها ·
//                  إعداداتها. لا مهام ولا محادثات ولا CRM ولا HR،
//                  لأنها ليست موظفاً في تلال.
//   الموظف       : لوحة · مهام · محادثات · CRM · HR · **المشاريع** ·
//                  إعداداته. والمشاريع عنده مخزونٌ يُتصفَّح لا شاشة
//                  إدارة: يحجز لعميله ويطلب تحويل الحجز إلى بيع،
//                  والبيع نفسه لا يقع إلا بموافقة الإدارة (sql/050).
// ============================================================
export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // الثلاثة مخزّنة لكل طلب، فلا تكلّف رحلات شبكة إضافية
  const [user, role, active, mktRole, seesBrokers, seesQuality, seesAiCenter] = await Promise.all([
    getCurrentUser(),
    getUserRole(),
    isAccountActive(),
    getMyMktRole(),
    canSeeBrokers(),
    seesQualityControl(),
    canManageLeadIntake(),
  ]);
  const t = getT();

  // ============================================================
  // من أُنهيت خدمته لا يرى النظام.
  //
  // الحاجز هنا لا في الـ middleware لأن كل ما يُحمى تحت /dashboard،
  // والفحص في الـ middleware كان سيكلّف رحلة قاعدة مع كل ملفّ ثابت.
  // وهو حاجزُ عرضٍ فقط: سياسات القاعدة هي التي تمنع البيانات فعلاً
  // حتى لو نودِيت الواجهة مباشرة (sql/045).
  // ============================================================
  if (!active) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
        <div className="max-w-md rounded-2xl bg-white p-8 text-center shadow-sm">
          <span className="material-symbols-outlined mb-3 inline-flex h-16 w-16 items-center justify-center rounded-full bg-gray-100 text-4xl text-gray-400">
            lock
          </span>
          <h1 className="mb-2 text-xl font-bold text-gray-800">
            انتهت خدمتك في الشركة
          </h1>
          <p className="mb-6 text-sm text-gray-500">
            سُلّمت ملفاتك إلى زميل يواصل متابعتها. إن كان هذا خطأً راجع الإدارة.
          </p>
          <LogoutButton className="w-full rounded-xl border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-100" />
        </div>
      </main>
    );
  }

  const admin = role === "admin";
  const supervisor = role === "supervisor";
  const followup = role === "followup_manager";
  const broker = role === "broker";
  const rm = role === "relationship_manager";
  const accountant = role === "accountant";
  const hr = role === "hr";
  const marketing = role === "marketing";
  const viewer = role === "viewer";

  // ⚠️ تطابق can_read_all_crm() في القاعدة (sql/084): يقرآن الـCRM
  //    كلّه ولا يكتبان فيه حرفاً.
  const readOnlyCrm = marketing || viewer;

  // ⚠️ تطابق can_manage_finance() في القاعدة.
  const finance = admin || accountant;

  // قسم التسويق (sql/121): المدير والتسويق والمُطالِع، وأعضاء فريق التسويق
  // بأيّ دور — يطابق can_read_marketing(). المحاسب يدخل مصروفاته من
  // بوابة المالية لا من هنا.
  const marketingNav: NavItem = {
    href: "/dashboard/marketing", label: t.nav.marketing, icon: "campaign", prefixes: ["/dashboard/marketing"],
  };
  const seesMarketing = admin || mktRole !== null;

  // مركز الذكاء الاصطناعي: قراءة فقط، لمن تسمح له القاعدة بجداول الوكيل
  // (المدير ومدير المتابعة ومدير التسويق) — يطابق can_manage_lead_intake().
  const aiNav: NavItem[] = seesAiCenter
    ? [{ href: "/dashboard/ai", label: t.nav.aiCenter, icon: "smart_toy", prefixes: ["/dashboard/ai"] }]
    : [];

  // ============================================================
  // الشركة الوسيطة: قائمة مستقلة تماماً.
  // بُنيت منفصلة لا بشروط داخل قائمة الموظفين، لأن كل بند في تلك
  // القائمة تقريباً لا يخصّها — والاستثناءات المتراكمة تُخفي بنداً
  // يوماً ما فيظهر لها ما ليس لها.
  // ============================================================
  if (broker) {
    const brokerNav: NavItem[] = [
      { href: "/dashboard", label: t.nav.dashboard, icon: "dashboard", prefixes: ["/dashboard"], exact: true },
      { href: "/dashboard/broker/units", label: t.nav.ourUnits, icon: "apartment", prefixes: ["/dashboard/broker/units"] },
      { href: "/dashboard/broker/requests", label: t.nav.ourRequests, icon: "event_available", prefixes: ["/dashboard/broker/requests"] },
      { href: "/dashboard/broker/leads", label: t.nav.ourLeads, icon: "groups", prefixes: ["/dashboard/broker/leads"] },
      { href: "/dashboard/broker/commissions", label: t.nav.ourCommissions, icon: "payments", prefixes: ["/dashboard/broker/commissions"] },
      { href: "/dashboard/account", label: t.nav.settings, icon: "settings", prefixes: ["/dashboard/account"] },
    ];

    return (
      <AppShell
        nav={brokerNav}
        userEmail={(user?.email ?? "").replace(`@${BROKER_LOGIN_DOMAIN}`, "")}
        roleLabel={t.nav.roleBroker}
        actions={paletteActions(role, t, false)}
      >
        {children}
        {/* لا نافذة محادثات: المحادثات الداخلية بين موظفي تلال */}
      </AppShell>
    );
  }

  const roleLabel = admin
    ? t.nav.roleAdmin
    : accountant
    ? t.nav.roleAccountant
    : hr
    ? t.nav.roleHr
    : supervisor
    ? t.nav.roleSupervisor
    : followup
    ? t.nav.roleFollowup
    : rm
    ? t.nav.roleRm
    : marketing
    ? t.nav.roleMarketing
    : viewer
    ? t.nav.roleViewer
    : t.nav.roleEmployee;

  // ============================================================
  // التسويق والمُطالِع: قائمة مستقلة — لنفس سبب الوسيط.
  //
  // أكثر قائمة الموظفين لا يخصّهما: لا مهامّ، ولا مخزون، ولا موارد
  // بشرية، ولا مشاريع تُدار. وما يخصّهما هو الـCRM قراءةً. وبناؤها
  // بشروط داخل تلك القائمة يعني ستّة شروط جديدة، وشرطٌ يُنسى يوماً
  // فيظهر لهما بابٌ ليس لهما.
  //
  // والفرق بينهما: التسويق موظّف في الشركة — له محادثاته وبوّابته
  // الشخصية؛ والمُطالِع قد يكون مراجعاً خارجياً فلا محادثات له.
  // ============================================================
  if (readOnlyCrm) {
    const readOnlyNav: NavItem[] = [
      { href: "/dashboard", label: t.nav.dashboard, icon: "dashboard", prefixes: ["/dashboard"], exact: true },
      marketingNav,
      ...aiNav,
      {
        // التسويق يدخل على «نظرة»: لا شاشات أشخاص في قائمته (092)
        href: marketing ? "/dashboard/crm/overview" : "/dashboard/crm",
        label: t.nav.crm,
        icon: "groups",
        prefixes: marketing
          ? ["/dashboard/crm"]
          : ["/dashboard/crm", "/dashboard/clients", "/dashboard/units"],
      },
      // بنك المعلومات (sql/247): مدير التسويق يحرّره، والبقية يقرؤون
      { href: "/dashboard/knowledge", label: "بنك المعلومات", icon: "menu_book", prefixes: ["/dashboard/knowledge"] },
      ...(marketing
        ? [
            { href: "/dashboard/chat", label: t.nav.chat, icon: "chat", prefixes: ["/dashboard/chat"], badge: "chat" as const },
            { href: "/dashboard/me", label: t.nav.hr, icon: "badge", prefixes: ["/dashboard/me"] },
          ]
        : []),
      { href: "/dashboard/account", label: t.nav.settings, icon: "settings", prefixes: ["/dashboard/account"] },
    ];

    return (
      <AppShell nav={readOnlyNav} userEmail={user?.email ?? ""} roleLabel={roleLabel} actions={paletteActions(role, t, finance)}>
        {children}
        {marketing && <div className="print:hidden"><ChatWidget myUserId={user?.id ?? ""} isAdmin={false} /></div>}
      </AppShell>
    );
  }

  // ============================================================
  // ترتيب القائمة: ثلاث مجموعات لا قائمةٌ واحدة طويلة.
  //
  //   ١) العمل اليومي  — ما يُفتح كل صباح: العملاء، المخزون
  //                      العقاري، المهام، المحادثات.
  //   ٢) الإدارة       — ما يُفتح أسبوعياً أو شهرياً: المالية،
  //                      الموارد البشرية، الوساطة، لوازم المكتب.
  //   ٣) الإعدادات     — آخر البنود لأنه أقلّها فتحاً.
  //
  // كانت مرتّبةً بترتيب بنائها لا بترتيب استعمالها، فيقع «المخزون»
  // (لوازم المكتب) بين المحادثات والوساطة، وتنزل «المشاريع» — وهي
  // قلب عمل شركة عقارية — إلى ما قبل الأخير.
  // ============================================================
  const nav: NavItem[] = [
    { href: "/dashboard", label: t.nav.dashboard, icon: "dashboard", prefixes: ["/dashboard"], exact: true },

    // ===== ١) العمل اليومي =====

    // مدير المتابعة: ملفّه التشغيلي — الموظفون والاتصالات.
    // (لا يظهر له CRM كاملاً: لا وحدات ولا حجوزات ولا فواتير.)
    ...(followup
      ? [
          { href: "/dashboard/followup/employees", label: t.nav.employees, icon: "supervisor_account", prefixes: ["/dashboard/followup/employees"] },
          { href: "/dashboard/clients/activities", label: t.nav.contacts, icon: "call", prefixes: ["/dashboard/clients"] },
        ]
      : accountant || hr
      ? // المحاسب والموارد البشرية خارج CRM تماماً: لا عميلَ لهما
        // ولا ليد. عملهما داخل الشركة لا في سوقها.
        []
      : [
          {
            href: "/dashboard/crm",
            label: t.nav.crm,
            icon: "groups",
            prefixes: ["/dashboard/crm", "/dashboard/clients", "/dashboard/units", "/dashboard/reservations"],
          },
        ]),

    // المشاريع: المدير يديرها كلها، والمشرف يفتح مخزون مشروعه منها،
    // والموظف يتصفّح مخزون مشاريعه ليحجز لعميله (sql/050).
    // مستثنى منها مدير المتابعة — له قسم المخزون الخاص به —
    // ومدير العلاقات، فالمخزون العقاري خارج نطاقه.
    ...(followup || rm || accountant || hr
      ? []
      : [{ href: "/dashboard/projects", label: t.nav.projects, icon: "apartment", prefixes: ["/dashboard/projects"] }]),

    // بنك المعلومات (sql/247): كل ما يُسأل عنه في المشاريع — لكل من يكلّم زبوناً أو وسيطاً.
    // الرؤية من القاعدة: كلٌّ يرى معلومات المشاريع التي يراها.
    ...(accountant || hr
      ? []
      : [{ href: "/dashboard/knowledge", label: "بنك المعلومات", icon: "menu_book", prefixes: ["/dashboard/knowledge"] }]),

    { href: "/dashboard/tasks", label: t.nav.tasks, icon: "checklist", prefixes: ["/dashboard/tasks"] },
    // المتابعة والتصعيد (sql/231): لكل موظف — ما عليه، وما صُعِّد إليه، وفريقه. الرؤية من القاعدة.
    { href: "/dashboard/escalations", label: "المتابعة والتصعيد", icon: "notification_important", prefixes: ["/dashboard/escalations"] },
    {
      href: "/dashboard/chat",
      label: t.nav.chat,
      icon: "chat",
      prefixes: ["/dashboard/chat"],
      badge: "chat",
    },

    // التسويق: للمدير ولمن ضُمّ إلى فريق التسويق
    ...(seesMarketing ? [marketingNav] : []),
    ...aiNav,

    // ضبط الجودة (sql/230): للمدير العام ولأعضاء فريق المراجعة — العضوية علاقة لا دور
    ...(seesQuality
      ? [{ href: "/dashboard/quality", label: "ضبط الجودة", icon: "fact_check", prefixes: ["/dashboard/quality"] }]
      : []),

    // فريقي — للمشرف وحده (المدير عنده شاشات الإدارة الكاملة)
    ...(supervisor
      ? [{ href: "/dashboard/team", label: t.nav.myTeam, icon: "supervisor_account", prefixes: ["/dashboard/team"] }]
      : []),

    // ===== ٢) الإدارة =====

    // ============================================================
    // المالية: بندٌ واحد يجمع الفواتير والعمولات والمحاسبة.
    //
    // كانت ثلاثة بنود منفصلة، وقائمةٌ من اثني عشر بنداً لا تُقرأ
    // بالنظر بل بالبحث. وهي في ذهن من يفتحها شيءٌ واحد: مال
    // الشركة. فصارت بوابةً تُفتح فيُختار منها.
    //
    // ⚠️ الصلاحيات لم تتغيّر بالجمع: البوابة نفسها لا تعرض للمشرف
    //    إلا الفواتير، والعمولات والمحاسبة لمن يدير المال — في
    //    الشاشة وفي صفحاتها وفي القاعدة.
    // ============================================================
    ...(finance || supervisor
      ? [{
          href: "/dashboard/finance",
          label: t.nav.finance,
          icon: "payments",
          prefixes: [
            "/dashboard/finance",
            "/dashboard/invoices",
            "/dashboard/commissions",
            "/dashboard/accounting",
            // الرواتب باب من أبواب المال عند المحاسب، فيُضاء البند
            // معه وهو داخلها — وإلا بدا وكأنه خرج من قائمته.
            ...(accountant ? ["/dashboard/hr/payroll", "/dashboard/hr/month-close", "/dashboard/marketing"] : []),
          ],
        }]
      : []),

    // تقارير الإيراد للمحاسب (099): الحجوزات والبيع المكتمل والفوز وحدها —
    // RLS على الأحداث تعطيه أحداث المال ولا شيء غيرها من الـCRM.
    ...(accountant
      ? [{ href: "/dashboard/crm/reports/view?template=revenue_report", label: "تقارير الإيراد", icon: "bar_chart", prefixes: ["/dashboard/crm/reports"] }]
      : []),

    // HR: للمدير إدارة كاملة، ولغيره بوابته الشخصية (بصمة وإجازات).
    // مدير المتابعة يحتاجها كموظف مثل الجميع — ومتابعته لغيره في
    // شاشة «الموظفون» أعلاه.
    //
    // الدوام بندٌ داخلها لا بجانبها: هو شأنٌ من شؤون الموظف كالراتب
    // والإجازة، وكان بنداً مستقلاً في القائمة بلا سببٍ إلا التاريخ.
    //
    // ⚠️ المحاسب يُستثنى من بادئة /dashboard/hr: كشوف الرواتب تقع
    //    تحتها في المسار، وهي عنده بابٌ من أبواب المال. لولا هذا
    //    الاستثناء لأُضيء بندان معاً وهو في شاشةٍ واحدة.
    accountant
      ? { href: "/dashboard/me", label: t.nav.hr, icon: "badge", prefixes: ["/dashboard/me"] }
      : { href: "/dashboard/hr", label: t.nav.hr, icon: "badge", prefixes: ["/dashboard/hr", "/dashboard/me", "/dashboard/attendance"] },

    // الوساطة: المدير يديرها، ومدير العلاقات ومشرف المشروع يرون نطاقهم —
    // بالعلاقة لا بالدور (sql/128): canSeeBrokers يسأل القاعدة.
    ...(seesBrokers
      ? [{ href: "/dashboard/brokers", label: t.nav.brokers, icon: "handshake", prefixes: ["/dashboard/brokers"] }]
      : []),

    // المخزون: لوازم المكتب — المدير ومدير المتابعة (نفس قاعدة
    // can_manage_inventory). وهو غير المخزون العقاري الذي في
    // «المشاريع»، ولذلك يبعد عنه في القائمة لا يجاوره.
    ...(admin || followup
      ? [{ href: "/dashboard/inventory", label: t.nav.inventory, icon: "inventory_2", prefixes: ["/dashboard/inventory"] }]
      : []),

    // ===== ٣) الإعدادات: الإدارية للمدير، والشخصية لغيره =====
    admin
      ? { href: "/dashboard/settings", label: t.nav.settings, icon: "settings", prefixes: ["/dashboard/settings"] }
      : { href: "/dashboard/account", label: t.nav.settings, icon: "settings", prefixes: ["/dashboard/account"] },
  ];


  return (
    <AppShell nav={nav} userEmail={user?.email ?? ""} roleLabel={roleLabel} actions={paletteActions(role, t, finance)}>
      {children}
      {/* نافذة المحادثة المنبثقة — متاحة في كل صفحات النظام */}
      <div className="print:hidden"><ChatWidget myUserId={user?.id ?? ""} isAdmin={admin} /></div>
    </AppShell>
  );
}

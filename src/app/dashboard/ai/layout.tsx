import { redirect } from "next/navigation";
import { PendingNav } from "@/components/ai-center/pending-nav";
import { canManageLeadIntake } from "@/lib/auth";
import AiNav from "./ai-nav";

// ============================================================
// مركز الذكاء الاصطناعي — الحارس والتنقّل.
//
// يدخله من تسمح له القاعدة بجداول وكيل الرسائل (can_manage_lead_intake):
// المدير ومدير المتابعة ومدير التسويق. والحارس عرضٌ فقط: RLS هي التي تمنع.
//
// كل صفحة هنا مكوّن خادم يقرأ بجلسة المستخدم. الكتابة في actions.ts وحده،
// بدوالّ القاعدة (237 و250–252)، والإرسال بدالّة حافة واحدة. يحرس ذلك
// src/lib/ai-center-readonly.test.ts.
// ============================================================
export default async function AiCenterLayout({ children }: { children: React.ReactNode }) {
  if (!(await canManageLeadIntake())) redirect("/dashboard");
  return (
    <PendingNav>
      <AiNav />
      {/* pb-28: زرّ المحادثات العائم (٥٦px على ٢٤px من الأسفل) يقف تحت آخر
          محتوى لا فوقه. المساحة هنا، والزرّ نفسه لا يتغيّر. */}
      <main className="p-4 pb-28 sm:p-6 sm:pb-28">{children}</main>
    </PendingNav>
  );
}

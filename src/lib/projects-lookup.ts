import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

// ============================================================
// أسماء المشاريع (id، name) — قراءةٌ واحدة لكل طلب (F3 — 2026-12-15).
//
// كانت اللوحة تقرأ projects ثلاث مرات في التحميل الواحد بنفس الأعمدة:
// خيارات المُرشِّح (getProjectOptions)، وأسماء الأبعاد (getDimLabels)،
// ومتابعاتي (getMyFollowUps). الآن تقرأ ثلاثتها من هنا.
//
// ⚠️ لا تغيير في البيانات ولا الصلاحيات: نفس الاستعلام بعميل المستخدم نفسه
//    (RLS تحدّد ما يراه)، وcache() نطاقها الطلب الواحد — لا مشاركة بين
//    المستخدمين ولا بين تحميلين. والثلاثة كانت تعامل الفشل قائمةً فارغة،
//    فيبقى ذلك: rows فارغة و error للتسجيل.
// ============================================================

export type ProjectLite = { id: string; name: string };

export const getProjectsLookup = cache(async (): Promise<{ rows: ProjectLite[]; error: string | null }> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from("projects").select("id, name").order("name");
  if (error) console.error("[projects] lookup:", error.message);
  return { rows: (data ?? []) as ProjectLite[], error: error?.message ?? null };
});

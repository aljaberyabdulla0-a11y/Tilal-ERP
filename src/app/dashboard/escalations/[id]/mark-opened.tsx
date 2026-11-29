"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";

// يسجّل «فُتحت صفحة الحالة» مرة لكل مستخدم في كل دورة — للمساءلة لا لإيقاف التصعيد
export default function MarkOpened({ caseId }: { caseId: string }) {
  useEffect(() => {
    createClient().rpc("esc_mark_opened", { p_case: caseId }).then(() => undefined);
  }, [caseId]);
  return null;
}

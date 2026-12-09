"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

// هل يقول الوكيل «تبدأ الأسعار من…» محسوباً من الوحدات المتاحة (projects.kb_agent_unit_prices، sql/247).
// تعديل المشاريع للمدير وحده (سياسة projects)، فالزرّ يظهر له وحده.
export default function AgentPricesToggle({ projectId, on }: { projectId: string; on: boolean }) {
  const router = useRouter();
  const supabase = createClient();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function flip() {
    setBusy(true);
    setErr(null);
    const { error } = await supabase.from("projects").update({ kb_agent_unit_prices: !on }).eq("id", projectId);
    setBusy(false);
    if (error) return setErr(error.message);
    router.refresh();
  }

  return (
    <label className="inline-flex items-center gap-2 text-xs text-gray-600">
      <input type="checkbox" checked={on} onChange={flip} disabled={busy} />
      الوكيل يذكر «تبدأ الأسعار من…» من الوحدات المتاحة
      {err && <span className="text-red-600">{err}</span>}
    </label>
  );
}

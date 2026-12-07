"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { friendlyError } from "@/components/marketing/record-form";
import type { TokenStatus } from "@/lib/meta-candidate";

// «فحص الرمز» للتكامل المرشّح (sql/246). يطلب من القاعدة طلباً واحداً إلى debug_token عبر pg_net —
// الرمز لا يمرّ بالمتصفّح ولا بخادم الواجهة — ثم يسأل عن الحالة كل ثانيتين حتى تصل النتيجة (حتى ٤٠ ثانية).
// لا يُرسل شيء إلى Meta إلا بالضغط على هذا الزرّ.
const POLL_MS = 2000;
const POLL_MAX = 20;

export default function TokenCheck({ integrationId, disabled }: { integrationId: string; disabled?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMsg("قيد الفحص…");
    const supabase = createClient();
    const { error } = await supabase.rpc("mkt_check_integration_token", { p_integration: integrationId });
    if (error) {
      setBusy(false);
      setMsg(friendlyError(error.message, error.code));
      return;
    }
    for (let i = 0; i < POLL_MAX; i++) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      const { data, error: e2 } = await supabase.rpc("mkt_integration_token_status", { p_integration: integrationId });
      if (e2) { setMsg(friendlyError(e2.message, e2.code)); break; }
      const s = data as TokenStatus | null;
      if (s && s.state !== "قيد الفحص") { setMsg(null); break; }
      if (i === POLL_MAX - 1) setMsg("لم تصل النتيجة بعد — حدّث الصفحة بعد قليل");
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <span className="flex flex-col text-xs">
      <button type="button" disabled={busy || disabled} onClick={run}
        title={disabled ? "أدخل رمزاً أولاً" : "طلب واحد (GET) إلى Meta: debug_token — لا يغيّر شيئاً"}
        className="rounded-lg border border-brand-300 bg-brand-50 px-2.5 py-1 font-semibold text-brand-700 hover:bg-brand-100 disabled:opacity-50">
        {busy ? "…" : "فحص الرمز"}
      </button>
      {msg && <span className="mt-1 max-w-[14rem]">{msg}</span>}
    </span>
  );
}

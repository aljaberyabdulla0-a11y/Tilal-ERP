"use client";

import { useEffect } from "react";
import { createClient } from "@/lib/supabase/client";

// ============================================================
// يلتقط روابط البريد القديمة (implicit flow) التي تصل بالشكل:
//   https://site/#access_token=...&refresh_token=...&type=recovery
// وهي ما يرسله زر «Send password recovery» في لوحة Supabase، أو أي
// قالب بريد يستخدم {{ .ConfirmationURL }}. عميل @supabase/ssr يعمل بـ
// PKCE فيتجاهل هذا الجزء، فكان الموظف يصل لصفحة الدخول بلا جلسة ولا
// يستطيع تغيير كلمة المرور. هنا نحوّل الرموز لجلسة ثم نفتح صفحة التعيين.
// ============================================================
export default function AuthHashHandler() {
  useEffect(() => {
    const hash = window.location.hash;
    if (!hash || hash.length < 2) return;
    const params = new URLSearchParams(hash.slice(1));

    // رابط منتهٍ أو مستخدم مسبقاً (#error=access_denied&error_code=otp_expired)
    if (params.get("error_code") || params.get("error")) {
      if (!window.location.pathname.startsWith("/reset-password")) {
        window.location.replace("/login?error=recovery");
      }
      return;
    }

    const accessToken = params.get("access_token");
    const refreshToken = params.get("refresh_token");
    if (!accessToken || !refreshToken) return;
    const type = params.get("type");

    const supabase = createClient();
    supabase.auth
      .setSession({ access_token: accessToken, refresh_token: refreshToken })
      .then(({ error }) => {
        if (error) {
          window.location.replace("/login?error=recovery");
          return;
        }
        // تحميل كامل حتى تُرسل كوكيز الجلسة الجديدة للخادم
        window.location.replace(type === "recovery" ? "/reset-password" : "/dashboard");
      });
  }, []);

  return null;
}

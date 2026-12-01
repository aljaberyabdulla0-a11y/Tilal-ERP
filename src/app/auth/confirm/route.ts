import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

// ============================================================
// تأكيد رابط البريد برمز token_hash — يعمل من أي جهاز ومتصفح.
//
// مسار /auth/callback (PKCE) يحتاج «code_verifier» محفوظاً في متصفح من
// طلب الاستعادة، فيفشل إن فُتح البريد على الجوال أو أُرسل الرابط من
// لوحة Supabase. هنا نتحقق من الرمز على الخادم مباشرة بلا أي حالة مسبقة.
//
// قالب بريد «Reset Password» في Supabase يجب أن يشير إلى:
//   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password
// ============================================================
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const nextParam = searchParams.get("next");
  // مسار داخلي فقط — لا نعيد التوجيه لموقع خارجي
  const next =
    nextParam && nextParam.startsWith("/") && !nextParam.startsWith("//")
      ? nextParam
      : type === "recovery"
        ? "/reset-password"
        : "/dashboard";

  if (tokenHash && type) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=recovery`);
}

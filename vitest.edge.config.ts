import { defineConfig } from "vitest/config";
import path from "node:path";

// ============================================================
// اختبارات دوالّ الحافة (Deno) تحت Node — بلا شبكة ولا قاعدة.
//
// الدالّة تُستورد كما هي من supabase/functions/<name>/index.ts؛ ما يخصّ Deno يُستبدل:
//   • "npm:@supabase/supabase-js@2" ← قاعدة وهمية (supabase/functions/_tests/supabase-stub.ts)
//   • Deno.serve / Deno.env      ← يُركَّبان في الاختبار قبل الاستيراد
//   • fetch (Meta، Claude)        ← vi.stubGlobal
// المجلّد _tests يبدأ بـ«_» فلا يعدّه Supabase دالّةً ولا يُنشر.
// التشغيل: npm run test:edge
// ============================================================
export default defineConfig({
  resolve: {
    alias: {
      "npm:@supabase/supabase-js@2": path.resolve(__dirname, "supabase/functions/_tests/supabase-stub.ts"),
    },
  },
  test: {
    include: ["supabase/functions/_tests/**/*.test.ts"],
    environment: "node",
  },
});

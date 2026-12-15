import { defineConfig } from "vitest/config";
import path from "node:path";

// ============================================================
// قياس تحميل /dashboard دون شبكة (F1–F4 — 2026-12-15).
//
// يشغّل التخطيط والصفحة وكل الأقسام بعميل Supabase الحقيقي فوق شبكة وهمية
// (src/test/dashboard-load/harness.tsx)، ويعدّ الطلبات وتكرارها وأقصى تزامن
// لكل تحميل، لكل دور. التشغيل: npm run test:dashboard-load
// ============================================================
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  esbuild: { jsx: "automatic" },
  test: {
    include: ["src/**/*.load.test.tsx"],
    environment: "node",
    setupFiles: ["src/test/dashboard-load/setup.ts"],
    testTimeout: 60_000,
  },
});

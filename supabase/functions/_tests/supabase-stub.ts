// بديل "npm:@supabase/supabase-js@2" في اختبارات vitest (alias في vitest.edge.config.ts).
// createClient يعيد القاعدة الوهمية التي جهّزها الاختبار الحاليّ.
import type { FakeDb } from "./fake-supabase";

export type SupabaseClient = FakeDb;

export function createClient(..._args: unknown[]): FakeDb {
  const db = (globalThis as { __fakeSupabase?: FakeDb }).__fakeSupabase;
  if (!db) throw new Error("test did not install a FakeDb");
  return db;
}

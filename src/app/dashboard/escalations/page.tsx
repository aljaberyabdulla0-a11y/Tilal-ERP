import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { EscBoard } from "@/lib/escalations";
import Board from "./board";

// ============================================================
// المتابعة والتصعيد (sql/231) — لوحة واحدة تتكيّف مع موقع الشخص.
//
//   الموظف        مهامي ومتابعاتي: المستحقة والمتأخرة والمعاد جدولتها
//   المشرف        ما صُعِّد إليّ + متأخرات فريقي + ما اقترب تصعيده
//   مدير القسم    ما صُعِّد إليّ + المشرفون الذين لم يتصرّفوا + أداء الفرق
//   المدير العام  ما استنفد المستويات + الأقسام + المديرون الذين لم يتصرّفوا
//
// الرؤية من القاعدة (esc_board): لا يرى أحدٌ فريقاً ليس في خطّه.
// ============================================================
export default async function EscalationsPage({ searchParams }: { searchParams: { tab?: string } }) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("esc_board");
  const board = (data ?? null) as EscBoard | null;

  return (
    <main className="min-h-screen bg-gray-50">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b bg-white px-6 py-4 shadow-sm">
        <div>
          <h1 className="text-xl font-bold text-brand-700">المتابعة والتصعيد</h1>
          <p className="text-sm text-gray-500">
            كل مستوى يُسأل عمّن تحته أولاً — ولا يصل الأمر إلى من فوقه إلا إذا انقضت مهلته بلا إجراء موثّق.
          </p>
        </div>
        {board?.me.is_admin && (
          <Link href="/dashboard/settings/escalations" className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-100">
            إعدادات التسلسل والمهل
          </Link>
        )}
      </header>
      <section className="p-6">
        {error || !board ? (
          <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-10 text-center text-gray-500">
            تعذّر تحميل اللوحة{error ? `: ${error.message}` : ""}.
          </div>
        ) : (
          <>
            {!board.me.enabled && (
              <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                المحرّك غير مفعّل بعد — لا تُرسل إشعارات ولا تصعيدات حتى يفعّله المدير العام.
              </div>
            )}
            <Board board={board} initialTab={searchParams.tab ?? null} />
          </>
        )}
      </section>
    </main>
  );
}

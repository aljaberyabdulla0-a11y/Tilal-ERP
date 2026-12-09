import { getAllKnowledgeEntries, getVisibleProjects } from "@/lib/project-knowledge-server";
import KnowledgeIndex from "./knowledge-index";

// ============================================================
// بنك معلومات المشاريع (sql/247): كل مشروع يراه المستخدم ببطاقة، والبحث يمرّ على كل المعلومات دفعةً واحدة.
// «هل في مشروع فيه أقساط على 5 سنين؟» تُكتب هنا مرة فتظهر الإجابة من كل المشاريع.
// ============================================================
export default async function KnowledgeBankPage() {
  const [projects, entries] = await Promise.all([getVisibleProjects(), getAllKnowledgeEntries()]);
  return (
    <main className="min-h-screen bg-gray-50">
      <header className="border-b bg-white px-6 py-4 shadow-sm">
        <h1 className="text-xl font-bold text-brand-700">بنك المعلومات</h1>
        <p className="text-sm text-gray-500">
          كل ما تحتاجه عن المشاريع في مكان واحد — ووكيل الرسائل يجاوب الزبائن من نفس المعلومات.
        </p>
      </header>
      <section className="p-6">
        <KnowledgeIndex projects={projects} entries={entries} />
      </section>
    </main>
  );
}

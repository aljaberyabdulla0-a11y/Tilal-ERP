import Link from "next/link";
import { notFound } from "next/navigation";
import { getProject } from "@/lib/estate";
import { formatPrice } from "@/lib/types";
import { formatRange, summarizeUnitTypes } from "@/lib/project-knowledge";
import {
  getAgentPreview,
  getApprovedPlanTexts,
  getKnowledgeEntries,
  getKnowledgePermissions,
  getKnowledgeUnits,
} from "@/lib/project-knowledge-server";
import KnowledgeBoard from "./knowledge-board";
import AgentPricesToggle from "./agent-prices-toggle";

// ============================================================
// ملف المشروع (sql/247): كل ما يُسأل عنه في مكان واحد.
//
//   • «من النظام»: الوحدات وخطط الدفع المعتمدة — تُقرأ حيّة فلا تتقادم ولا تُكتب مرتين.
//   • المعلومات المكتوبة: بالأقسام، مع البحث والتحرير لمن يملكه.
//   • «ما يعرفه الوكيل»: معاينة حرفية لما يقرؤه وكيل الرسائل عن المشروع، لمن يدير الوكيل.
//
// /dashboard/knowledge/company = المعلومات العامة عن الشركة (project_id فارغ).
// ============================================================
export default async function ProjectKnowledgePage({ params }: { params: { projectId: string } }) {
  const company = params.projectId === "company";
  const project = company ? null : await getProject(params.projectId);
  if (!company && !project) notFound();
  const projectId = project?.id ?? null;

  const [entries, perms, plans, units] = await Promise.all([
    getKnowledgeEntries(projectId),
    getKnowledgePermissions(projectId),
    projectId ? getApprovedPlanTexts(projectId) : Promise.resolve([]),
    projectId ? getKnowledgeUnits(projectId) : Promise.resolve([]),
  ]);
  const types = summarizeUnitTypes(units);
  const preview = projectId && perms.canPreviewAgent ? await getAgentPreview(projectId) : [];
  const agentPrices = (project as { kb_agent_unit_prices?: boolean } | null)?.kb_agent_unit_prices === true;

  return (
    <main className="min-h-screen bg-gray-50">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b bg-white px-6 py-4 shadow-sm">
        <div className="flex items-center gap-3">
          <Link href="/dashboard/knowledge" className="text-sm text-gray-500 hover:text-brand-700">
            ← بنك المعلومات
          </Link>
          <div>
            <h1 className="text-xl font-bold text-brand-700">{project ? project.name : "عن الشركة"}</h1>
            <p className="text-sm text-gray-500">
              {project
                ? [project.governorate, project.area].filter(Boolean).join(" — ") || "ملف المشروع"
                : "معلومات عامة يحتاجها الموظف والوكيل في كل المشاريع"}
            </p>
          </div>
        </div>
        {project && (
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/dashboard/projects/${project.id}`}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-100">
              المخزون
            </Link>
            <Link href={`/dashboard/projects/${project.id}/payment-plans`}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-100">
              خطط الدفع
            </Link>
          </div>
        )}
      </header>

      <section className="space-y-6 p-6">
        {project && (types.length > 0 || plans.length > 0) && (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            {types.length > 0 && (
              <div className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-sm">
                <h2 className="flex items-center gap-2 font-bold text-gray-800">
                  <span className="material-symbols-outlined text-[20px] text-emerald-600">apartment</span>
                  الوحدات
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-normal text-emerald-700">من النظام — محدّث تلقائياً</span>
                </h2>
                <table className="mt-3 w-full text-sm">
                  <thead className="text-xs text-gray-500">
                    <tr className="border-b">
                      <th className="py-2 text-start font-medium">النوع</th>
                      <th className="py-2 text-start font-medium">متاحة</th>
                      <th className="py-2 text-start font-medium">المساحة</th>
                      <th className="py-2 text-start font-medium">الغرف</th>
                      <th className="py-2 text-start font-medium">يبدأ من</th>
                    </tr>
                  </thead>
                  <tbody>
                    {types.map((t) => (
                      <tr key={t.type} className="border-b last:border-0">
                        <td className="py-2 font-medium text-gray-800">{t.type}</td>
                        <td className="py-2">
                          <span className={t.available ? "text-emerald-700" : "text-gray-400"}>{t.available}</span>
                          <span className="text-gray-400"> / {t.total}</span>
                        </td>
                        <td className="py-2" dir="ltr">{formatRange(t.areaMin, t.areaMax, " م²") ?? "—"}</td>
                        <td className="py-2">{formatRange(t.roomsMin, t.roomsMax) ?? "—"}</td>
                        <td className="py-2" dir="ltr">{t.priceFrom ? `${formatPrice(t.priceFrom)} د.ع` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {perms.isAdmin && (
                  <div className="mt-3 border-t pt-3">
                    <AgentPricesToggle projectId={project.id} on={agentPrices} />
                  </div>
                )}
              </div>
            )}

            {plans.length > 0 && (
              <div className="rounded-2xl border border-emerald-200 bg-white p-4 shadow-sm">
                <h2 className="flex items-center gap-2 font-bold text-gray-800">
                  <span className="material-symbols-outlined text-[20px] text-emerald-600">calendar_month</span>
                  خطط الدفع المعتمدة
                  <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-normal text-emerald-700">من النظام — محدّث تلقائياً</span>
                </h2>
                <div className="mt-3 space-y-3">
                  {plans.map((p) => (
                    <div key={p.id}>
                      <p className="whitespace-pre-wrap text-sm leading-7 text-gray-700">{p.text}</p>
                      <Link href={`/dashboard/projects/${project.id}/payment-plans/${p.id}`} className="text-xs text-brand-700 hover:underline">
                        الحاسبة والتفاصيل ←
                      </Link>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <KnowledgeBoard projectId={projectId} entries={entries} canEdit={perms.canEdit} />

        {perms.canPreviewAgent && project && (
          <details className="rounded-2xl border border-violet-200 bg-white p-4 shadow-sm">
            <summary className="cursor-pointer font-semibold text-violet-800">
              ما يعرفه وكيل الرسائل عن {project.name} ({preview.length})
            </summary>
            <p className="mt-2 text-xs text-gray-500">
              هذا ما يقرؤه الوكيل حرفياً حين يردّ على زبون: المعلومات «للموظفين والوكيل» المفعّلة فقط، مع ما «من النظام».
              الداخلي والمعطّل لا يصلانه.
            </p>
            {preview.length === 0 ? (
              <p className="mt-3 text-sm text-gray-400">لا شيء بعد — الوكيل سيقول إن المختص يوضّح التفاصيل.</p>
            ) : (
              <ul className="mt-3 space-y-2 text-sm">
                {preview.map((r, i) => (
                  <li key={i} className="rounded-lg bg-gray-50 p-3">
                    <b className="text-gray-800">{r.topic}</b>
                    <p className="mt-1 whitespace-pre-wrap leading-7 text-gray-700">{r.content}</p>
                  </li>
                ))}
              </ul>
            )}
          </details>
        )}
      </section>
    </main>
  );
}

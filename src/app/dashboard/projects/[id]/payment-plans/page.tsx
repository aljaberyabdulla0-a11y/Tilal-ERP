import Link from "next/link";
import { notFound } from "next/navigation";
import { getProject } from "@/lib/estate";
import { PLAN_STATUS_COLORS, formatDueDate } from "@/lib/payment-plans";
import { getPlanPermissions, getProjectPlans } from "@/lib/payment-plans-server";
import NewPlanForm from "./new-plan-form";

// ============================================================
// خطط دفع المشروع (sql/232).
//
// المبيعات ترى المعتمدة وحدها (السياسة تقرّر لا الصفحة)، ومشرف
// المشروع وصاحب payment_plans.create يكتبون المسودّات، وصاحب
// الاعتماد يعتمد ويوقف ويؤرشف.
// ============================================================
export default async function ProjectPaymentPlansPage({ params }: { params: { id: string } }) {
  const project = await getProject(params.id);
  if (!project) notFound();

  const [plans, perms] = await Promise.all([
    getProjectPlans(project.id),
    getPlanPermissions(project.id),
  ]);
  const active = plans.filter((p) => p.status !== "مؤرشفة");
  const archived = plans.filter((p) => p.status === "مؤرشفة");

  return (
    <main className="min-h-screen bg-gray-50">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b bg-white px-6 py-4 shadow-sm">
        <div className="flex items-center gap-3">
          <Link href={`/dashboard/projects/${project.id}`} className="text-sm text-gray-500 hover:text-brand-700">
            ← {project.name}
          </Link>
          <div>
            <h1 className="text-xl font-bold text-brand-700">خطط الدفع</h1>
            <p className="text-sm text-gray-500">
              خطط يعرضها موظف المبيعات على الزبون من صفحة الوحدة — للعرض فقط، لا تمرّ بالمحاسبة.
            </p>
          </div>
        </div>
      </header>

      <section className="space-y-5 p-6">
        {perms.canEdit && <NewPlanForm projectId={project.id} />}

        {active.length === 0 ? (
          <p className="rounded-2xl bg-white p-10 text-center text-sm text-gray-400 shadow-sm">
            {perms.canEdit || perms.canApprove
              ? "لا خطط دفع بعد. أنشئ أول خطة من الأعلى."
              : "لا توجد خطة دفع معتمدة لهذا المشروع بعد."}
          </p>
        ) : (
          <PlanList plans={active} projectId={project.id} />
        )}

        {archived.length > 0 && (
          <details className="rounded-2xl bg-white p-4 shadow-sm">
            <summary className="cursor-pointer text-sm font-semibold text-gray-600">
              المؤرشفة ({archived.length})
            </summary>
            <div className="mt-3">
              <PlanList plans={archived} projectId={project.id} />
            </div>
          </details>
        )}
      </section>
    </main>
  );
}

function PlanList({
  plans,
  projectId,
}: {
  plans: Awaited<ReturnType<typeof getProjectPlans>>;
  projectId: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {plans.map((p) => (
        <Link
          key={p.id}
          href={`/dashboard/projects/${projectId}/payment-plans/${p.id}`}
          className="block rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition hover:shadow-md"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-gray-800">{p.name}</span>
            {p.is_default && <span className="text-amber-500" title="الخطة الافتراضية">★</span>}
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${PLAN_STATUS_COLORS[p.status] ?? ""}`}>
              {p.status}
            </span>
          </div>
          {p.description && <p className="mt-2 line-clamp-2 text-sm text-gray-500">{p.description}</p>}
          <p className="mt-3 text-xs text-gray-400">
            {p.currency}
            {p.effective_from && ` · من ${formatDueDate(p.effective_from)}`}
            {p.effective_until && ` · حتى ${formatDueDate(p.effective_until)}`}
            {p.status_reason && ` · ${p.status_reason}`}
          </p>
        </Link>
      ))}
    </div>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getProject } from "@/lib/estate";
import { PLAN_STATUS_COLORS, PlanIssue } from "@/lib/payment-plans";
import { getComponentTypes, getPlan, getPlanPermissions } from "@/lib/payment-plans-server";
import PlanEditor from "./plan-editor";

export default async function PaymentPlanPage({
  params,
}: {
  params: { id: string; planId: string };
}) {
  const [project, found, types, perms] = await Promise.all([
    getProject(params.id),
    getPlan(params.planId),
    getComponentTypes(),
    getPlanPermissions(params.id),
  ]);
  if (!project || !found || found.plan.project_id !== project.id) notFound();

  const supabase = await createClient();
  const { data: issues } = await supabase.rpc("payment_plan_issues", { p_plan: found.plan.id });

  return (
    <main className="min-h-screen bg-gray-50">
      <header className="flex flex-wrap items-center gap-3 border-b bg-white px-6 py-4 shadow-sm">
        <Link
          href={`/dashboard/projects/${project.id}/payment-plans`}
          className="text-sm text-gray-500 hover:text-brand-700"
        >
          ← خطط دفع {project.name}
        </Link>
        <h1 className="text-xl font-bold text-brand-700">{found.plan.name}</h1>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${PLAN_STATUS_COLORS[found.plan.status] ?? ""}`}
        >
          {found.plan.status}
        </span>
        {found.plan.is_default && <span className="text-amber-500" title="الخطة الافتراضية">★ افتراضية</span>}
      </header>

      <section className="p-6">
        <PlanEditor
          plan={found.plan}
          components={found.components}
          types={types}
          issues={(issues ?? []) as PlanIssue[]}
          canEdit={perms.canEdit}
          canApprove={perms.canApprove}
        />
      </section>
    </main>
  );
}

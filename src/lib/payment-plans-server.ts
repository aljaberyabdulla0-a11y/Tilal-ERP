import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { ComponentType, PaymentPlan, PlanComponent } from "@/lib/payment-plans";

// قراءات خطط الدفع على الخادم (sql/232). الأنواع والتنسيق في payment-plans.ts
// لأن المكوّنات العميلة تستوردها، وهذا الملف يستورد عميل الخادم.

export const getComponentTypes = cache(async (): Promise<ComponentType[]> => {
  const supabase = await createClient();
  const { data } = await supabase
    .from("payment_component_types")
    .select("*")
    .order("sort_order");
  return (data ?? []) as ComponentType[];
});

// خطط المشروع كما تسمح بها السياسة: المعتمدة للجميع، والباقي لمن يكتب أو يعتمد
export async function getProjectPlans(projectId: string): Promise<PaymentPlan[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("payment_plans")
    .select("*")
    .eq("project_id", projectId)
    .order("is_default", { ascending: false })
    .order("created_at");
  return (data ?? []) as PaymentPlan[];
}

export async function getPlan(planId: string): Promise<{
  plan: PaymentPlan;
  components: PlanComponent[];
} | null> {
  const supabase = await createClient();
  const { data: plan } = await supabase
    .from("payment_plans")
    .select("*")
    .eq("id", planId)
    .maybeSingle();
  if (!plan) return null;
  const { data: comps } = await supabase
    .from("payment_plan_components")
    // النسبة نصّاً (::text): supabase-js يحوّل numeric إلى رقم JS فيقطع ما بعد
    // ~16 رقماً معنوياً، فتعود 0.452380952380952381 مقطوعة (234)
    .select(
      "id, plan_id, type_code, sequence, label, percentage:percentage::text, installment_count, " +
        "interval_months, anchor, offset_months, start_date, is_required, enabled, notes, fills_remainder",
    )
    .eq("plan_id", planId)
    .order("sequence");
  return { plan: plan as PaymentPlan, components: (comps ?? []) as unknown as PlanComponent[] };
}

export async function getPlanPermissions(projectId: string): Promise<{
  canEdit: boolean;
  canApprove: boolean;
}> {
  const supabase = await createClient();
  const [edit, approve] = await Promise.all([
    supabase.rpc("payment_plan_can_edit", { p_project: projectId }),
    supabase.rpc("payment_plan_can_approve"),
  ]);
  return { canEdit: edit.data === true, canApprove: approve.data === true };
}

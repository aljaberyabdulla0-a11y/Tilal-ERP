import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/auth";
import type { KbEntry, KbUnit } from "@/lib/project-knowledge";

// قراءات بنك معلومات المشاريع على الخادم (sql/247). الرؤية من RLS لا من الصفحة:
// الموظف يرى معلومات المشاريع التي يراها، والمحرّر يرى المعطّل أيضاً.

const ENTRY_COLS = "id, project_id, section, title, content, link_url, for_agent, is_active, sort_order, updated_at";

export async function getKnowledgeEntries(projectId: string | null): Promise<KbEntry[]> {
  const supabase = await createClient();
  let q = supabase.from("project_knowledge").select(ENTRY_COLS);
  q = projectId ? q.eq("project_id", projectId) : q.is("project_id", null);
  const { data } = await q.order("sort_order");
  return (data ?? []) as KbEntry[];
}

// كل ما يراه المستخدم — لصفحة البنك (العدّ والبحث عبر المشاريع)
export async function getAllKnowledgeEntries(): Promise<KbEntry[]> {
  const supabase = await createClient();
  const { data } = await supabase.from("project_knowledge").select(ENTRY_COLS).order("sort_order").limit(5000);
  return (data ?? []) as KbEntry[];
}

export async function getVisibleProjects(): Promise<
  { id: string; name: string; governorate: string | null; area: string | null; status: string }[]
> {
  const supabase = await createClient();
  const { data } = await supabase.from("projects").select("id, name, governorate, area, status").order("name");
  return data ?? [];
}

// خطط الدفع المعتمدة نصّاً — بنفس الصياغة التي يقرؤها الوكيل (project_kb_plan_text)
export async function getApprovedPlanTexts(projectId: string): Promise<{ id: string; name: string; text: string }[]> {
  const supabase = await createClient();
  const { data: plans } = await supabase
    .from("payment_plans")
    .select("id, name")
    .eq("project_id", projectId)
    .eq("status", "معتمدة")
    .order("is_default", { ascending: false })
    .order("created_at");
  const out = await Promise.all(
    (plans ?? []).map(async (p) => {
      const { data } = await supabase.rpc("project_kb_plan_text", { p_plan: p.id });
      return { id: p.id as string, name: p.name as string, text: (data as string | null) ?? "" };
    }),
  );
  return out.filter((p) => p.text);
}

export async function getKnowledgeUnits(projectId: string): Promise<KbUnit[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("units")
    .select("unit_type, status, space_m2, built_area_m2, land_area_m2, rooms, price")
    .eq("project_id", projectId)
    .limit(10000);
  return (data ?? []) as KbUnit[];
}

export async function getKnowledgePermissions(projectId: string | null): Promise<{
  canEdit: boolean;
  canPreviewAgent: boolean;
  isAdmin: boolean;
}> {
  const supabase = await createClient();
  const [edit, agent, admin] = await Promise.all([
    supabase.rpc("project_knowledge_can_edit", { p_project: projectId }),
    supabase.rpc("can_manage_lead_intake"),
    isAdmin(),
  ]);
  return { canEdit: edit.data === true, canPreviewAgent: agent.data === true, isAdmin: admin };
}

// ما يقرؤه الوكيل لهذا المشروع، معاينةً لمن يدير الوكيل
export async function getAgentPreview(projectId: string): Promise<{ topic: string; content: string; source: string }[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("agent_project_knowledge", { p_project_ids: [projectId] });
  if (error) return [];
  return (data ?? []) as { topic: string; content: string; source: string }[];
}

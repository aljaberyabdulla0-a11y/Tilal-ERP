"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { dbMessage } from "@/lib/payment-plans";

// خطة جديدة تولد مسودة باسمها فقط، ثم تُبنى عناصرها في صفحتها
export default function NewPlanForm({ projectId }: { projectId: string }) {
  const router = useRouter();
  const supabase = createClient();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setErr(null);
    const { data, error } = await supabase
      .from("payment_plans")
      .insert({ project_id: projectId, name: name.trim() })
      .select("id")
      .single();
    setBusy(false);
    if (error) return setErr(dbMessage(error));
    router.push(`/dashboard/projects/${projectId}/payment-plans/${data.id}`);
  }

  return (
    <form onSubmit={create} className="flex flex-wrap items-end gap-2 rounded-2xl bg-white p-4 shadow-sm">
      <label className="block min-w-[240px] flex-1">
        <span className="mb-1 block text-xs text-gray-500">خطة جديدة</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="مثال: تقسيط 5 سنوات"
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
        />
      </label>
      <button
        disabled={busy || !name.trim()}
        className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50"
      >
        {busy ? "…" : "+ إنشاء مسودة"}
      </button>
      {err && <p className="w-full text-sm text-red-600">{err}</p>}
    </form>
  );
}

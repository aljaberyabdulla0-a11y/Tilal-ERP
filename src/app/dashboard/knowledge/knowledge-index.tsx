"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { KB_SECTIONS, KB_SECTION_ICONS, matchesQuery, type KbEntry } from "@/lib/project-knowledge";

type P = { id: string; name: string; governorate: string | null; area: string | null; status: string };

export default function KnowledgeIndex({ projects, entries }: { projects: P[]; entries: KbEntry[] }) {
  const [q, setQ] = useState("");
  const active = entries.filter((e) => e.is_active);
  const hits = useMemo(() => (q.trim() ? active.filter((e) => matchesQuery(e, q)).slice(0, 60) : []), [active, q]);
  const name = new Map(projects.map((p) => [p.id, p.name]));
  const href = (pid: string | null) => `/dashboard/knowledge/${pid ?? "company"}`;
  const general = active.filter((e) => !e.project_id);

  const covered = (pid: string | null) => {
    const own = active.filter((e) => e.project_id === pid);
    return { n: own.length, sections: KB_SECTIONS.filter((s) => own.some((e) => e.section === s)) };
  };

  return (
    <div className="space-y-6">
      <label className="relative block">
        <span className="material-symbols-outlined pointer-events-none absolute start-3 top-3 text-[20px] text-gray-400">search</span>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="ابحث في كل المشاريع: أقساط 5 سنوات، مسبح، سند طابو، 150 م²…"
          className="w-full rounded-2xl border border-gray-300 bg-white py-3 pe-4 ps-10 text-sm shadow-sm focus:border-brand-500 focus:outline-none"
        />
      </label>

      {q.trim() ? (
        hits.length === 0 ? (
          <p className="rounded-2xl bg-white p-8 text-center text-sm text-gray-400 shadow-sm">لا نتيجة.</p>
        ) : (
          <ul className="space-y-2">
            {hits.map((e) => (
              <li key={e.id}>
                <Link href={`${href(e.project_id)}#e-${e.id}`}
                  className="block rounded-2xl border border-gray-200 bg-white p-4 shadow-sm transition hover:shadow-md">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                    <span className="font-semibold text-brand-700">{e.project_id ? name.get(e.project_id) ?? "مشروع" : "عن الشركة"}</span>
                    <span>·</span>
                    <span>{e.section}</span>
                    {!e.for_agent && <span className="rounded-full bg-amber-100 px-2 text-[11px] text-amber-800">داخلي</span>}
                  </div>
                  <p className="mt-1 font-semibold text-gray-800">{e.title}</p>
                  <p className="mt-1 line-clamp-2 text-sm text-gray-600">{e.content}</p>
                </Link>
              </li>
            ))}
          </ul>
        )
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {projects.map((p) => {
            const c = covered(p.id);
            return (
              <Link key={p.id} href={href(p.id)}
                className="block rounded-2xl border border-gray-200 bg-white p-5 shadow-sm transition hover:shadow-md">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-gray-800">{p.name}</span>
                  {p.status !== "نشط" && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-500">{p.status}</span>}
                </div>
                <p className="mt-1 text-xs text-gray-500">{[p.governorate, p.area].filter(Boolean).join(" — ") || "—"}</p>
                <div className="mt-3 flex flex-wrap gap-1">
                  {c.sections.length === 0 ? (
                    <span className="text-xs text-gray-400">لا معلومات مكتوبة بعد</span>
                  ) : (
                    c.sections.map((s) => (
                      <span key={s} title={s} className="inline-flex items-center gap-0.5 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] text-brand-700">
                        <span className="material-symbols-outlined text-[13px]">{KB_SECTION_ICONS[s]}</span>
                        {s}
                      </span>
                    ))
                  )}
                </div>
                <p className="mt-3 text-[11px] text-gray-400">{c.n} معلومة مكتوبة · الوحدات وخطط الدفع من النظام</p>
              </Link>
            );
          })}
          <Link href={href(null)}
            className="block rounded-2xl border border-dashed border-gray-300 bg-white p-5 shadow-sm transition hover:shadow-md">
            <span className="font-bold text-gray-800">عن الشركة</span>
            <p className="mt-1 text-xs text-gray-500">معلومات عامة لكل المشاريع</p>
            <p className="mt-3 text-[11px] text-gray-400">{general.length} معلومة</p>
          </Link>
        </div>
      )}
    </div>
  );
}

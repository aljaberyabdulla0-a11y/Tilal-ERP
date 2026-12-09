"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  KB_SECTIONS,
  KB_SECTION_ICONS,
  groupBySection,
  kbDbMessage,
  matchesQuery,
  type KbEntry,
  type KbSection,
} from "@/lib/project-knowledge";

// ============================================================
// ملف المشروع: المعلومات المكتوبة مقسّمة بالأقسام، مع بحث فوري.
// الموظف يقرأ؛ المحرّر (المدير، مدير التسويق، مشرف المشروع — sql/247) يضيف ويعدّل ويعطّل ويحذف.
// «داخلي» = للموظفين فقط، لا يقوله الوكيل لزبون.
// ============================================================
export default function KnowledgeBoard({
  projectId,
  entries,
  canEdit,
}: {
  projectId: string | null;
  entries: KbEntry[];
  canEdit: boolean;
}) {
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<KbSection | null>(null);
  const shown = useMemo(() => entries.filter((e) => matchesQuery(e, q)), [entries, q]);
  const groups = groupBySection(shown);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-[240px] flex-1">
          <span className="material-symbols-outlined pointer-events-none absolute start-3 top-2.5 text-[18px] text-gray-400">search</span>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="ابحث: أقساط، مساحة، تسليم، موقف سيارات…"
            className="w-full rounded-xl border border-gray-300 bg-white py-2 pe-3 ps-9 text-sm focus:border-brand-500 focus:outline-none"
          />
        </label>
        {canEdit && (
          <button
            onClick={() => setAdding("نظرة عامة")}
            className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700"
          >
            + إضافة معلومة
          </button>
        )}
      </div>

      {/* قفز سريع بين الأقسام */}
      {groups.length > 1 && (
        <nav className="flex flex-wrap gap-2" aria-label="الأقسام">
          {groups.map((g) => (
            <a
              key={g.section}
              href={`#s-${g.section}`}
              className="inline-flex items-center gap-1 rounded-full border border-gray-200 bg-white px-3 py-1 text-xs text-gray-600 hover:border-brand-500 hover:text-brand-700"
            >
              <span className="material-symbols-outlined text-[16px]">{KB_SECTION_ICONS[g.section]}</span>
              {g.section} <span className="opacity-60">({g.entries.length})</span>
            </a>
          ))}
        </nav>
      )}

      {adding && (
        <EntryForm
          projectId={projectId}
          initial={{ section: adding }}
          onDone={() => setAdding(null)}
        />
      )}

      {groups.length === 0 ? (
        <p className="rounded-2xl bg-white p-10 text-center text-sm text-gray-400 shadow-sm">
          {q ? "لا نتيجة لهذا البحث." : canEdit ? "لا معلومات مكتوبة بعد. ابدأ بـ«+ إضافة معلومة»." : "لا معلومات مكتوبة عن هذا المشروع بعد."}
        </p>
      ) : (
        groups.map((g) => (
          <section key={g.section} id={`s-${g.section}`} className="scroll-mt-4 space-y-3">
            <h2 className="flex items-center gap-2 text-base font-bold text-gray-800">
              <span className="material-symbols-outlined text-[20px] text-brand-600">{KB_SECTION_ICONS[g.section]}</span>
              {g.section}
            </h2>
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {g.entries.map((e) => (
                <EntryCard key={e.id} entry={e} canEdit={canEdit} projectId={projectId} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}

function EntryCard({ entry, canEdit, projectId }: { entry: KbEntry; canEdit: boolean; projectId: string | null }) {
  const router = useRouter();
  const supabase = createClient();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (editing) return <EntryForm projectId={projectId} initial={entry} onDone={() => setEditing(false)} />;

  async function remove() {
    if (!confirm(`حذف «${entry.title}» نهائياً؟ إن كانت قديمة فقط، «تعطيل» يُبقيها في السجلّ.`)) return;
    setBusy(true);
    const { error } = await supabase.from("project_knowledge").delete().eq("id", entry.id);
    setBusy(false);
    if (error) return setErr(kbDbMessage(error));
    router.refresh();
  }

  async function toggleActive() {
    setBusy(true);
    const { error } = await supabase.from("project_knowledge").update({ is_active: !entry.is_active }).eq("id", entry.id);
    setBusy(false);
    if (error) return setErr(kbDbMessage(error));
    router.refresh();
  }

  return (
    <article
      id={`e-${entry.id}`}
      className={`scroll-mt-4 rounded-2xl border bg-white p-4 shadow-sm ${entry.is_active ? "border-gray-200" : "border-dashed border-gray-300 opacity-60"}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold text-gray-800">{entry.title}</h3>
        {!entry.for_agent && (
          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800" title="لا يقوله الوكيل للزبون">
            داخلي
          </span>
        )}
        {!entry.is_active && <span className="rounded-full bg-gray-200 px-2 py-0.5 text-[11px] text-gray-600">معطّل</span>}
      </div>
      <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-gray-700">{entry.content}</p>
      {entry.link_url && (
        <a
          href={entry.link_url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-2 inline-flex items-center gap-1 text-sm text-brand-700 hover:underline"
          dir="ltr"
        >
          <span className="material-symbols-outlined text-[16px]">open_in_new</span>
          {shortUrl(entry.link_url)}
        </a>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-gray-400">
        <span>آخر تحديث {new Date(entry.updated_at).toLocaleDateString("ar-IQ")}</span>
        {canEdit && (
          <>
            <button onClick={() => setEditing(true)} className="text-brand-700 hover:underline">تعديل</button>
            <button onClick={toggleActive} disabled={busy} className="text-gray-600 hover:underline">
              {entry.is_active ? "تعطيل" : "تفعيل"}
            </button>
            <button onClick={remove} disabled={busy} className="text-red-600 hover:underline">حذف</button>
          </>
        )}
      </div>
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
    </article>
  );
}

function shortUrl(u: string): string {
  try {
    const x = new URL(u);
    return x.hostname.replace(/^www\./, "") + (x.pathname.length > 1 ? x.pathname.slice(0, 24) + (x.pathname.length > 24 ? "…" : "") : "");
  } catch {
    return u;
  }
}

function EntryForm({
  projectId,
  initial,
  onDone,
}: {
  projectId: string | null;
  initial: Partial<KbEntry>;
  onDone: () => void;
}) {
  const router = useRouter();
  const supabase = createClient();
  const [section, setSection] = useState<KbSection>(initial.section ?? "نظرة عامة");
  const [title, setTitle] = useState(initial.title ?? "");
  const [content, setContent] = useState(initial.content ?? "");
  const [link, setLink] = useState(initial.link_url ?? "");
  const [forAgent, setForAgent] = useState(initial.for_agent ?? true);
  const [sort, setSort] = useState(String(initial.sort_order ?? 100));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const row = {
      section,
      title: title.trim(),
      content: content.trim(),
      link_url: link.trim() || null,
      for_agent: forAgent,
      sort_order: Math.max(0, Math.min(10000, Number(sort) || 100)),
    };
    const { error } = initial.id
      ? await supabase.from("project_knowledge").update(row).eq("id", initial.id)
      : await supabase.from("project_knowledge").insert({ ...row, project_id: projectId });
    setBusy(false);
    if (error) return setErr(kbDbMessage(error));
    onDone();
    router.refresh();
  }

  const input = "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none";
  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl border border-brand-200 bg-brand-50/40 p-4 shadow-sm lg:col-span-2">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[200px_1fr_100px]">
        <label className="block">
          <span className="mb-1 block text-xs text-gray-500">القسم</span>
          <select value={section} onChange={(e) => setSection(e.target.value as KbSection)} className={input}>
            {KB_SECTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-gray-500">العنوان</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required
            placeholder="مثال: مساحات الشقق في البرج A" className={input} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-gray-500">الترتيب</span>
          <input value={sort} onChange={(e) => setSort(e.target.value)} inputMode="numeric" className={input} dir="ltr" />
        </label>
      </div>
      <label className="block">
        <span className="mb-1 block text-xs text-gray-500">المعلومة ({content.length}/4000)</span>
        <textarea value={content} onChange={(e) => setContent(e.target.value)} maxLength={4000} required rows={6}
          placeholder="اكتبها كما تقولها للزبون: واضحة ومختصرة، بالأرقام."
          className={input + " leading-7"} />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs text-gray-500">رابط (اختياري): خرائط Google، بروشور، فيديو</span>
        <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://…" className={input} dir="ltr" />
      </label>
      <fieldset className="flex flex-wrap gap-4 text-sm">
        <label className="inline-flex items-center gap-2">
          <input type="radio" checked={forAgent} onChange={() => setForAgent(true)} />
          للموظفين والوكيل <span className="text-xs text-gray-400">(يقولها الوكيل للزبون)</span>
        </label>
        <label className="inline-flex items-center gap-2">
          <input type="radio" checked={!forAgent} onChange={() => setForAgent(false)} />
          داخلي للموظفين فقط <span className="text-xs text-gray-400">(هامش تفاوض، ملاحظات المطوّر…)</span>
        </label>
      </fieldset>
      <div className="flex items-center gap-2">
        <button disabled={busy || !title.trim() || !content.trim()}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50">
          {busy ? "…" : initial.id ? "حفظ التعديل" : "إضافة"}
        </button>
        <button type="button" onClick={onDone} className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-600 hover:bg-gray-100">
          إلغاء
        </button>
        {err && <p className="text-sm text-red-600">{err}</p>}
      </div>
    </form>
  );
}

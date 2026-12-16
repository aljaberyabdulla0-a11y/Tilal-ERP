"use client";

import { useState } from "react";
import { addPage } from "@/app/dashboard/ai/actions";
import { isInstagramId, type NewPage } from "@/lib/ai-center-actions";
import { aiText } from "@/lib/ai-center-i18n";
import type { Locale } from "@/lib/i18n/config";
import { ActionBar, type Person } from "./controls";

// ============================================================
// إضافة صفحة للوكيل. الصفحة تُختار من تكامل Meta محفوظ، فمعرّفها ورمزها
// منه ولا يُكتبان هنا. تُضاف معطّلة، ثم تُفعَّل من بطاقتها.
// ============================================================

const EMPTY: NewPage = { integrationId: "", brand: "", instagramId: "", projectIds: [], defaultProjectId: null, assignTo: null };
const FIELD = "dash-focus mt-1 block h-10 w-full rounded-md border border-line-strong bg-surface px-2.5 text-sm font-normal";

export function AddPage({ integrations, projects, people, locale }: {
  integrations: { id: string; name: string; pageId: string }[]; projects: Person[]; people: Person[]; locale: Locale;
}) {
  const x = aiText(locale);
  const t = x.addPage;
  const [v, setV] = useState(EMPTY);
  const set = (patch: Partial<NewPage>) => setV((old) => ({ ...old, ...patch }));
  const choices = v.projectIds.length ? projects.filter((p) => v.projectIds.includes(p.id)) : projects;
  const badInstagram = !isInstagramId(v.instagramId.trim());

  function toggleProject(id: string, on: boolean) {
    const projectIds = on ? [...v.projectIds, id] : v.projectIds.filter((p) => p !== id);
    // الافتراضي من مشاريع الصفحة دائماً
    const keep = !projectIds.length || !v.defaultProjectId || projectIds.includes(v.defaultProjectId);
    set({ projectIds, defaultProjectId: keep ? v.defaultProjectId : null });
  }

  const field = (
    <div className="mt-4 space-y-4 text-sm font-semibold">
      <label className="block">{t.integration}
        <select value={v.integrationId} onChange={(e) => set({ integrationId: e.target.value })} className={FIELD}>
          <option value="">{t.pick}</option>
          {integrations.map((i) => <option key={i.id} value={i.id}>{`${i.name} (${i.pageId})`}</option>)}
        </select>
      </label>
      <label className="block">{t.brand}
        <input value={v.brand} maxLength={80} onChange={(e) => set({ brand: e.target.value })} className={FIELD} />
        <span className="mt-1 block text-xs font-normal text-ink-muted">{t.brandHint}</span>
      </label>
      <label className="block">{t.instagram}
        <input value={v.instagramId} dir="ltr" inputMode="numeric" maxLength={30} aria-invalid={badInstagram}
          onChange={(e) => set({ instagramId: e.target.value })} className={FIELD} />
        <span className={`mt-1 block text-xs font-normal ${badInstagram ? "text-danger-700" : "text-ink-muted"}`}>{t.instagramHint}</span>
      </label>
      <fieldset>
        <legend>{t.projects}</legend>
        <div className="mt-1 max-h-40 space-y-1 overflow-y-auto rounded-md border border-line-strong p-2 font-normal">
          {projects.map((p) => (
            <label key={p.id} className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={v.projectIds.includes(p.id)} onChange={(e) => toggleProject(p.id, e.target.checked)} />
              <bdi>{p.name}</bdi>
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs font-normal text-ink-muted">{t.projectsHint}</p>
      </fieldset>
      <label className="block">{x.agent.defaultProject}
        <select value={v.defaultProjectId ?? ""} onChange={(e) => set({ defaultProjectId: e.target.value || null })} className={FIELD}>
          <option value="">{x.agent.notSet}</option>
          {choices.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <label className="block">{x.agent.routing}
        <select value={v.assignTo ?? ""} onChange={(e) => set({ assignTo: e.target.value || null })} className={FIELD}>
          <option value="">{x.agent.routingRules}</option>
          {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
    </div>
  );

  return (
    <ActionBar label={t.action.label} locale={locale} items={[{
      key: "add", icon: "add_circle", text: t.action, field, blocked: !v.integrationId || v.brand.trim().length < 2 || badInstagram,
      run: async () => { const r = await addPage(v); if (r.ok) setV(EMPTY); return r; },
    }]} />
  );
}

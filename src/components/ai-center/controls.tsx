"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { assignThread, closeThread, releaseThread, setAgentMode, setAgentState, setPageActive, takeOverThread } from "@/app/dashboard/ai/actions";
import { threadActions, type ActionResult, type ThreadAction } from "@/lib/ai-center-actions";
import { aiText, type ActionText } from "@/lib/ai-center-i18n";
import type { Locale } from "@/lib/i18n/config";
import { Icon } from "./ui";

// ============================================================
// أزرار التحكّم. النقرة الأولى تفتح تأكيداً يقول ما سيحدث، ولا يُنادى
// الخادم إلا من زرّ التأكيد. الحالة المعروضة من الخادم دائماً: لا تخمين
// للنتيجة هنا، والصفحة تتحدّث مع ردّ الإجراء نفسه.
// ============================================================

export type Item = {
  key: string;
  icon: string;
  text: ActionText;
  /** أسطر تخصّ الوضع الحالي، بعد أسطر الإجراء */
  extra?: string[];
  tone?: "danger";
  blocked?: boolean;
  field?: React.ReactNode;
  run: () => Promise<ActionResult>;
};

export const BTN = "dash-focus inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50";
export const PLAIN = `${BTN} border border-line-strong bg-surface text-ink hover:bg-surface-subtle`;

export function ActionBar({ label, items, locale }: { label: string; items: Item[]; locale: Locale }) {
  const a = aiText(locale).act;
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const item = items.find((i) => i.key === open);

  // الزرّ الذي نُقر قد يختفي بعد النجاح، فيذهب التركيز إلى النتيجة
  useEffect(() => { if (result) status.current?.focus(); }, [result]);

  async function confirm(i: Item) {
    setBusy(true);
    let r: ActionResult;
    // الرفض هنا انقطاعٌ بين المتصفح والخادم: لا يُعرف أتمّ الإجراء أم لا
    try { r = await i.run(); } catch { r = { ok: false, error: "unknown" }; }
    setBusy(false);
    setOpen(null);
    setResult(r.ok ? { ok: true, text: i.text.done } : { ok: false, text: a.errors[r.error] });
  }

  return (
    <div role="group" aria-label={label}>
      {/* pe-12 على الجوال: عمود الزرّ العائم يبقى خالياً */}
      <div className="flex flex-wrap gap-2 pe-12 lg:pe-0">
        {items.map((i) => (
          <button key={i.key} type="button" disabled={busy} aria-haspopup="dialog" onClick={() => { setResult(null); setOpen(i.key); }}
            className={i.tone === "danger" ? `${BTN} border border-danger-700 bg-surface text-danger-700 hover:bg-danger-50` : PLAIN}>
            <Icon name={i.icon} className="text-[17px]" />{i.text.label}
          </button>
        ))}
      </div>
      <div role="status">
        {result && (
          <p ref={status} tabIndex={-1} className={`mt-3 flex items-start gap-1.5 rounded-md px-3 py-2 text-[13px] font-medium outline-none ${result.ok ? "bg-brand-50 text-brand-700" : "bg-danger-50 text-danger-700"}`}>
            <Icon name={result.ok ? "check_circle" : "error"} className="text-[17px]" /><span>{result.text}</span>
          </p>
        )}
      </div>
      {item && <ConfirmDialog key={item.key} item={item} busy={busy} locale={locale} onCancel={() => setOpen(null)} onConfirm={() => confirm(item)} />}
    </div>
  );
}

export function ConfirmDialog({ item, busy, locale, onCancel, onConfirm }: {
  item: Item; busy: boolean; locale: Locale; onCancel: () => void; onConfirm: () => void;
}) {
  const a = aiText(locale).act;
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [ack, setAck] = useState(false);
  const { text, extra = [] } = item;

  // <dialog> الأصلي: يحبس التركيز، ويعيده إلى الزرّ عند الإغلاق
  useLayoutEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);

  return (
    <dialog ref={ref} aria-labelledby={`${id}t`} aria-describedby={`${id}d`}
      onCancel={(e) => { e.preventDefault(); if (!busy) onCancel(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-lg bg-surface p-0 text-start text-ink shadow-overlay backdrop:bg-black/40">
      <div className="p-5">
        <h2 id={`${id}t`} className="text-base font-bold">{text.title}</h2>
        <ul id={`${id}d`} className="mt-3 list-disc space-y-2 ps-5 text-sm leading-relaxed text-ink-secondary">
          {[...text.lines, ...extra].map((l) => <li key={l}>{l}</li>)}
        </ul>
        {item.field}
        {text.ack && (
          <label className="mt-4 flex cursor-pointer items-start gap-2 rounded-md border border-line-strong p-3 text-sm font-semibold">
            <input type="checkbox" checked={ack} disabled={busy} onChange={(e) => setAck(e.target.checked)} className="mt-1" />
            <span>{text.ack}</span>
          </label>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-surface-subtle px-5 py-3">
        <button type="button" onClick={onCancel} disabled={busy} className={PLAIN}>{a.cancel}</button>
        <button type="button" onClick={onConfirm} disabled={busy || item.blocked || (!!text.ack && !ack)}
          className={`${BTN} text-white ${item.tone === "danger" ? "bg-danger-700" : "bg-brand-600 hover:bg-brand-700"}`}>
          {busy ? a.working : text.confirm}
        </button>
      </div>
    </dialog>
  );
}

/** mode كما في ai_agents. canMode: من يملك تغيير الوضع (ai_agents:manage) */
export function AgentSwitch({ agentId, running, mode, canMode, locale }: { agentId: string; running: boolean; mode: string; canMode: boolean; locale: Locale }) {
  const a = aiText(locale).act;
  const review = mode === "supervised";
  const items: Item[] = [running
    ? { key: "stop", icon: "stop_circle", text: a.stop, tone: "danger", run: () => setAgentState(agentId, "stopped") }
    : { key: "start", icon: "play_circle", text: review ? a.startReview : a.start, run: () => setAgentState(agentId, "running") }];
  if (canMode) {
    const idle = running ? [] : [a.modeIdle];
    items.push(review
      // الإقرار حين يبدأ الإرسال بلا موافقة من هذه النقرة نفسها
      ? { key: "auto", icon: "smart_toy", text: running ? a.modeAuto : { ...a.modeAuto, ack: undefined }, extra: idle, run: () => setAgentMode(agentId, "autonomous") }
      : { key: "review", icon: "approval", text: a.modeReview, extra: idle, run: () => setAgentMode(agentId, "supervised") });
  }
  return <ActionBar label={a.agentGroup} locale={locale} items={items} />;
}

/** agent: هل يعمل الوكيل الآن، وكيف. تفعيل صفحةٍ وهو يردّ تلقائياً = ردٌّ على زبائنها فوراً */
export function PageSwitch({ pageId, active, agent, locale }: { pageId: string; active: boolean; agent: "auto" | "review" | "off"; locale: Locale }) {
  const a = aiText(locale).act;
  return (
    <ActionBar label={a.pageGroup} locale={locale} items={[active
      ? { key: "off", icon: "toggle_off", text: a.pageOff, tone: "danger", run: () => setPageActive(pageId, false) }
      : { key: "on", icon: "toggle_on", text: agent === "auto" ? a.pageOn : { ...a.pageOn, ack: undefined }, extra: [a.pageOnWhen[agent]], run: () => setPageActive(pageId, true) }]} />
  );
}

export type Person = { id: string; name: string };

export function ThreadControls({ threadId, status, mine, assignedId, agentStopped, people, locale }: {
  threadId: string; status: string; mine: boolean; assignedId: string | null; agentStopped: boolean; people: Person[]; locale: Locale;
}) {
  const a = aiText(locale).act;
  // null: لم يُختر شيء بعد. "": بلا إسناد.
  const [picked, setPicked] = useState<string | null>(null);
  const value = picked ?? assignedId ?? "";
  // من أُسندت إليه وليس اسمه ضمن المتاح لك: يظهر كما هو ولا يضيع بالفتح
  const hidden = assignedId && !people.some((p) => p.id === assignedId);
  const stopped = agentStopped ? [a.agentStoppedNote] : [];

  const all: Record<ThreadAction, Omit<Item, "key">> = {
    take: { icon: "pan_tool", text: status === "human" ? a.takeFromHuman : a.take, run: () => takeOverThread(threadId) },
    giveBack: { icon: "smart_toy", text: a.giveBack, extra: stopped, run: () => releaseThread(threadId) },
    reopen: { icon: "undo", text: a.reopen, extra: stopped, run: () => releaseThread(threadId) },
    close: { icon: "done_all", text: a.close, run: () => closeThread(threadId) },
    assign: {
      icon: "person_add", text: a.assign, blocked: value === (assignedId ?? ""),
      run: async () => { const r = await assignThread(threadId, value || null); setPicked(null); return r; },
      field: (
        <label className="mt-4 block text-sm font-semibold">
          {a.employee}
          <select value={value} onChange={(e) => setPicked(e.target.value)} className="dash-focus mt-1 block h-10 w-full rounded-md border border-line-strong bg-surface px-2.5 text-sm font-normal">
            <option value="">{assignedId ? a.unassign : a.pickEmployee}</option>
            {hidden && <option value={assignedId}>{a.hiddenEmployee}</option>}
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {people.length <= 1 && <span className="mt-1 block text-xs font-normal text-ink-muted">{a.namesLimited}</span>}
        </label>
      ),
    },
  };
  return <ActionBar label={aiText(locale).inbox.controlsLabel} locale={locale} items={threadActions(status, mine).map((key) => ({ key, ...all[key] }))} />;
}

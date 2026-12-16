"use client";

import { useEffect, useId, useRef, useState } from "react";
import { setPageInstructions } from "@/app/dashboard/ai/actions";
import { MAX_INSTRUCTIONS, cleanInstructions, type ActionResult } from "@/lib/ai-center-actions";
import { aiText } from "@/lib/ai-center-i18n";
import { fill, fmtNumber } from "@/lib/dashboard/format";
import type { Locale } from "@/lib/i18n/config";
import { BTN, ConfirmDialog, PLAIN, type Item } from "./controls";
import { Icon } from "./ui";

// ============================================================
// تعليمات الصفحة: عرضٌ، ثم محرّر، ثم تأكيد. لا يُنادى الخادم إلا من زرّ
// التأكيد، والفشل لا يُغلق المحرّر: نصٌّ طويل لا يضيع بانقطاع.
//
// seen هو النصّ المحفوظ ساعة فتح المحرّر ويُرسَل مع الحفظ. إن تغيّر
// المحفوظ بعده يظهر هنا للمقارنة، ولا يُكتب فوقه إلا باختيارٍ صريح.
// ============================================================

export function PageInstructions({ pageId, saved, replying, locale }: { pageId: string; saved: string | null; replying: boolean; locale: Locale }) {
  const x = aiText(locale);
  const t = x.instructions;
  const [draft, setDraft] = useState<string | null>(null);
  const [seen, setSeen] = useState(saved);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const id = useId();

  const clean = cleanInstructions(draft);
  const same = clean === cleanInstructions(saved);
  // تغيّر المحفوظ إلى غير ما في المحرّر (حفظٌ تمّ ثم انقطع الاتصال ليس تعديل غيرك)
  const moved = draft !== null && saved !== seen && !same;
  const tooLong = clean.length > MAX_INSTRUCTIONS;
  const canSave = !busy && !moved && !tooLong && !same;
  const text = clean ? x.act.saveInstructions : x.act.removeInstructions;

  useEffect(() => { if (result) status.current?.focus(); }, [result]);

  function open() {
    setSeen(saved);
    setDraft(saved ?? "");
    setResult(null);
  }

  const item: Item = {
    key: "instructions", icon: "save", text, extra: [replying ? t.live : t.idle], tone: clean ? undefined : "danger",
    run: () => setPageInstructions(pageId, clean, seen),
  };

  async function confirm() {
    setBusy(true);
    let r: ActionResult;
    // الرفض هنا انقطاعٌ بين المتصفح والخادم: لا يُعرف أتمّ الحفظ أم لا
    try { r = await item.run(); } catch { r = { ok: false, error: "unknown" }; }
    setBusy(false);
    setAsking(false);
    if (r.ok) setDraft(null);
    setResult(r.ok ? { ok: true, text: text.done } : { ok: false, text: x.act.errors[r.error] });
  }

  return (
    <section aria-labelledby={`${id}h`} className="mt-4 border-t border-line pt-4">
      <h4 id={`${id}h`} className="text-[13px] font-semibold text-ink">{t.title}</h4>

      {draft === null ? (
        <>
          {saved ? <SavedText text={saved} label={t.show} /> : <p className="mt-1 text-[13px] text-ink-secondary">{t.none}</p>}
          <button type="button" onClick={open} className={`${PLAIN} mt-3`}>
            <Icon name="edit_note" className="text-[17px]" />{saved ? t.edit : t.add}
          </button>
        </>
      ) : (
        <div className="mt-2">
          <label htmlFor={`${id}f`} className="block text-xs text-ink-muted">{t.field}</label>
          <textarea id={`${id}f`} dir="auto" autoFocus rows={14} value={draft} disabled={busy} aria-describedby={`${id}n ${id}c`} aria-invalid={tooLong}
            onChange={(e) => { setDraft(e.target.value); setResult(null); }}
            className="dash-focus mt-1 block w-full resize-y rounded-md border border-line-strong bg-surface px-3 py-2 text-sm leading-relaxed text-ink" />
          <p id={`${id}c`} className={`mt-1 text-xs ${tooLong ? "font-semibold text-danger-700" : "text-ink-muted"}`}>
            {fill(t.count, { n: fmtNumber(clean.length, locale), max: fmtNumber(MAX_INSTRUCTIONS, locale) })}
          </p>
          <p id={`${id}n`} className="mt-1 text-xs text-ink-secondary">{t.hint}</p>

          {moved && (
            <div className="mt-3 rounded-md bg-warning-50 p-3">
              <p className="text-[13px] font-semibold text-warning-700">{t.moved}</p>
              {saved ? <SavedText text={saved} label={t.show} /> : <p className="mt-1 text-[13px] text-ink-secondary">{t.none}</p>}
              <button type="button" disabled={busy} onClick={() => { setSeen(saved); setResult(null); }} className={`${PLAIN} mt-3`}>{t.keepMine}</button>
            </div>
          )}

          {/* pe-12 على الجوال: عمود الزرّ العائم يبقى خالياً */}
          <div className="mt-3 flex flex-wrap gap-2 pe-12 lg:pe-0">
            <button type="button" disabled={!canSave} aria-haspopup="dialog" onClick={() => { setResult(null); setAsking(true); }}
              className={`${BTN} bg-brand-600 text-white hover:bg-brand-700`}>{text.label}</button>
            <button type="button" disabled={busy} onClick={() => { setDraft(null); setResult(null); }} className={PLAIN}>
              {same ? x.act.cancel : t.discard}
            </button>
          </div>
        </div>
      )}

      <div role="status">
        {result && (
          <p ref={status} tabIndex={-1} className={`mt-3 flex items-start gap-1.5 rounded-md px-3 py-2 text-[13px] font-medium outline-none ${result.ok ? "bg-brand-50 text-brand-700" : "bg-danger-50 text-danger-700"}`}>
            <Icon name={result.ok ? "check_circle" : "error"} className="text-[17px]" /><span>{result.text}</span>
          </p>
        )}
      </div>
      {asking && <ConfirmDialog item={item} busy={busy} locale={locale} onCancel={() => setAsking(false)} onConfirm={confirm} />}
    </section>
  );
}

function SavedText({ text, label }: { text: string; label: string }) {
  return (
    <details className="mt-1">
      <summary className="dash-focus cursor-pointer rounded text-[13px] font-semibold text-brand-700">{label}</summary>
      <p dir="auto" className="mt-2 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-secondary">{text}</p>
    </details>
  );
}

"use client";

import { useEffect, useId, useRef, useState } from "react";
import { rejectDraft, sendReply } from "@/app/dashboard/ai/actions";
import type { ActionResult } from "@/lib/ai-center-actions";
import { aiText } from "@/lib/ai-center-i18n";
import { fill, fmtNumber } from "@/lib/dashboard/format";
import type { Locale } from "@/lib/i18n/config";
import { BTN, PLAIN } from "./controls";
import { Icon } from "./ui";

// ============================================================
// الردّ على الزبون: مسودّة الوكيل للموافقة، أو ردٌّ يكتبه من استلم المحادثة.
// «أرسل» يصل الزبونَ فوراً. الفشل يُبقي النصّ في مكانه، والانقطاع لا يُعاد
// تلقائياً: قد تكون الرسالة وصلت.
// ============================================================

export type ReplyDraft = { id: string; body: string; error: string | null };

export function ReplyBox({ threadId, status, draft, stale, windowOpen, limit, locale }: {
  threadId: string; status: string; draft: ReplyDraft | null;
  /** كتب الزبون بعد إعداد المسودّة */
  stale: boolean; windowOpen: boolean; limit: number; locale: Locale;
}) {
  const x = aiText(locale);
  const t = x.reply;
  const [shown, setShown] = useState(draft?.id ?? null);
  const [text, setText] = useState(draft?.body ?? "");
  const [busy, setBusy] = useState<"send" | "reject" | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const note = useRef<HTMLParagraphElement>(null);
  const id = useId();

  // مسودّة أخرى حلّت محلّ المعروضة (أو انتهت): يتبعها النصّ
  if ((draft?.id ?? null) !== shown) {
    setShown(draft?.id ?? null);
    setText(draft?.body ?? "");
  }
  useEffect(() => { if (result) note.current?.focus(); }, [result]);

  async function act(kind: "send" | "reject", run: () => Promise<ActionResult>, done: string) {
    setBusy(kind);
    setResult(null);
    let r: ActionResult;
    try { r = await run(); } catch { r = { ok: false, error: kind === "send" ? "send_unknown" : "unknown" }; }
    setBusy(null);
    if (r.ok) setText("");
    setResult(r.ok ? { ok: true, text: done } : { ok: false, text: x.act.errors[r.error] });
  }

  const length = text.trim().length;
  const writable = windowOpen && (!!draft || status === "human");
  if (status === "closed") return null;

  return (
    <section aria-label={draft ? t.draftTitle : t.title} className="mb-3 border-b border-line pb-4">
      {draft && (
        <div className="mb-2">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-ink"><Icon name="approval" className="text-[17px]" />{t.draftTitle}</h3>
          {windowOpen && <p className="mt-0.5 text-xs text-ink-secondary">{t.draftHint}</p>}
          {stale && <p className="mt-1 text-xs font-semibold text-warning-700">{t.stale}</p>}
          {draft.error && <p className="mt-1 text-xs font-semibold text-danger-700">{t.lastError} <bdi>{draft.error}</bdi></p>}
          {!windowOpen && <p dir="auto" className="mt-2 whitespace-pre-wrap rounded-md bg-surface-subtle p-3 text-sm text-ink-secondary">{draft.body}</p>}
        </div>
      )}
      {writable ? (
        <>
          <label htmlFor={`${id}f`} className={draft ? "sr-only" : "block text-sm font-bold text-ink"}>{t.field}</label>
          <textarea id={`${id}f`} dir="auto" rows={draft ? 5 : 3} value={text} disabled={!!busy} aria-describedby={`${id}c`} aria-invalid={length > limit}
            onChange={(e) => { setText(e.target.value); setResult(null); }}
            className="dash-focus mt-1 block w-full resize-y rounded-md border border-line-strong bg-surface px-3 py-2 text-sm leading-relaxed text-ink" />
          <p id={`${id}c`} className={`mt-1 text-xs ${length > limit ? "font-semibold text-danger-700" : "text-ink-muted"}`}>
            {fill(x.instructions.count, { n: fmtNumber(length, locale), max: fmtNumber(limit, locale) })}
          </p>
        </>
      ) : (
        <p className="text-[13px] text-ink-secondary">{windowOpen ? t.takeFirst : t.windowClosed}</p>
      )}
      {/* pe-12 على الجوال: عمود الزرّ العائم يبقى خالياً */}
      {(writable || draft) && (
        <div className="mt-2 flex flex-wrap gap-2 pe-12 lg:pe-0">
          {writable && (
            <button type="button" disabled={!!busy || length === 0 || length > limit} className={`${BTN} bg-brand-600 text-white hover:bg-brand-700`}
              onClick={() => act("send", () => sendReply(threadId, text, draft?.id ?? null), t.sent)}>
              <Icon name="send" className="text-[17px]" />{busy === "send" ? x.act.working : draft ? t.approve : t.send}
            </button>
          )}
          {draft && (
            <button type="button" disabled={!!busy} className={PLAIN} onClick={() => act("reject", () => rejectDraft(draft.id), t.rejected)}>
              <Icon name="block" className="text-[17px]" />{busy === "reject" ? x.act.working : t.reject}
            </button>
          )}
        </div>
      )}
      <div role="status">
        {result && (
          <p ref={note} tabIndex={-1} className={`mt-3 flex items-start gap-1.5 rounded-md px-3 py-2 text-[13px] font-medium outline-none ${result.ok ? "bg-brand-50 text-brand-700" : "bg-danger-50 text-danger-700"}`}>
            <Icon name={result.ok ? "check_circle" : "error"} className="text-[17px]" /><span>{result.text}</span>
          </p>
        )}
      </div>
    </section>
  );
}

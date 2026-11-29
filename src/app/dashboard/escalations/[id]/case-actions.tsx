"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { baghdadStamp } from "@/lib/time";
import { EscActionType } from "@/lib/escalations";

type Person = { id: string; full_name: string };

// نموذج الإجراء الموثّق. القاعدة (esc_record_action) تتحقق من كل شيء:
// الدور والمستوى، طول الملاحظة، الموعد في المستقبل، سبب التأخير، المسند إليه.
export default function CaseActions({
  caseId,
  role,
  actionTypes,
  delayReasons,
  minNote,
  currentLevel,
  myLevel,
}: {
  caseId: string;
  role: string | null;
  actionTypes: EscActionType[];
  delayReasons: { code: string; label: string }[];
  minNote: number;
  currentLevel: number;
  myLevel: number | null;
}) {
  const router = useRouter();
  const supabase = createClient();
  const [code, setCode] = useState(actionTypes[0]?.code ?? "");
  const [note, setNote] = useState("");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("12:00");
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState("");
  const [people, setPeople] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const t = actionTypes.find((a) => a.code === code);

  useEffect(() => {
    if (!t?.requires_target || people.length > 0) return;
    supabase
      .from("employees")
      .select("id, full_name")
      .eq("status", "active")
      .not("user_id", "is", null)
      .order("full_name")
      .then(({ data }) => setPeople((data ?? []) as Person[]));
  }, [t?.requires_target, people.length, supabase]);

  const late = role !== "owner" && role !== "admin" && myLevel !== null && myLevel < currentLevel;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!t) return;
    setBusy(true);
    setMsg(null);
    const newDue = date ? baghdadStamp(date, time) : null;
    const { data, error } = await supabase.rpc("esc_record_action", {
      p_case: caseId,
      p_action: t.code,
      p_note: note,
      p_new_due: newDue,
      p_delay_reason: reason || null,
      p_target_employee: target || null,
    });
    setBusy(false);
    if (error) {
      setMsg({ ok: false, text: error.message });
      return;
    }
    const r = data as { stopped: boolean; closed?: boolean };
    setMsg({
      ok: true,
      text: r.closed ? "أُغلقت الحالة." : r.stopped ? "سُجّل الإجراء وتوقّف التصعيد حتى المهلة الجديدة." : "سُجّل الإجراء. التصعيد مستمر حتى تُنجز المهمة.",
    });
    setNote("");
    setDate("");
    setReason("");
    setTarget("");
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-2xl border border-brand-200 bg-white p-5 shadow-sm">
      <h2 className="font-semibold text-gray-800">تسجيل إجراء</h2>
      <p className="text-xs text-gray-500">
        {role === "owner"
          ? "إجراءاتك تُسجَّل وتظهر لمسؤولك، لكنها لا توقف التصعيد — يوقفه إنجاز المهمة نفسها."
          : "فتح الحالة أو قراءة الإشعار لا يوقف التصعيد. الذي يوقفه إجراء موثّق بملاحظة."}
        {late && " الحالة انتقلت إلى مستوى أعلى منك: إجراؤك يُسجَّل ولا يوقف تصعيدها."}
      </p>
      <label className="block text-sm">
        <span className="text-gray-600">نوع الإجراء</span>
        <select value={code} onChange={(e) => setCode(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2">
          {actionTypes.map((a) => (
            <option key={a.code} value={a.code}>{a.label}</option>
          ))}
        </select>
        {t?.description && <span className="mt-1 block text-xs text-gray-500">{t.description}</span>}
      </label>
      <label className="block text-sm">
        <span className="text-gray-600">الملاحظة (ماذا فعلت ولماذا) — {minNote} أحرف على الأقل</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} required minLength={minNote} className="mt-1 w-full rounded-lg border px-3 py-2" />
      </label>
      {(t?.requires_reason || role !== "owner") && (
        <label className="block text-sm">
          <span className="text-gray-600">سبب التأخير{t?.requires_reason ? "" : " (اختياري)"}</span>
          <select value={reason} onChange={(e) => setReason(e.target.value)} required={t?.requires_reason} className="mt-1 w-full rounded-lg border px-3 py-2">
            <option value="">—</option>
            {delayReasons.map((r) => (
              <option key={r.code} value={r.code}>{r.label}</option>
            ))}
          </select>
        </label>
      )}
      {role !== "owner" && t?.stops && (
        <div className="grid grid-cols-2 gap-3 text-sm">
          <label className="block">
            <span className="text-gray-600">الموعد الجديد{t.requires_new_due ? "" : " (اختياري)"}</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required={t.requires_new_due} className="mt-1 w-full rounded-lg border px-3 py-2" />
          </label>
          <label className="block">
            <span className="text-gray-600">الساعة</span>
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="mt-1 w-full rounded-lg border px-3 py-2" />
          </label>
          {!t.requires_new_due && (
            <p className="col-span-2 text-xs text-gray-500">بلا موعد: يُمنح صاحب المهمة مهلته المعتادة من الآن، فإن انقضت دون إنجاز عاد التصعيد.</p>
          )}
        </div>
      )}
      {t?.requires_target && (
        <label className="block text-sm">
          <span className="text-gray-600">إسناد إلى</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)} required className="mt-1 w-full rounded-lg border px-3 py-2">
            <option value="">—</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>{p.full_name}</option>
            ))}
          </select>
        </label>
      )}
      {msg && <p className={`text-sm ${msg.ok ? "text-green-700" : "text-red-700"}`}>{msg.text}</p>}
      <button disabled={busy} className="rounded-lg bg-brand-600 px-5 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {busy ? "جارٍ التسجيل…" : "تسجيل الإجراء"}
      </button>
    </form>
  );
}

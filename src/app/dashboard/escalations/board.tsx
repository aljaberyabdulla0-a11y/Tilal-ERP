"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { EscBoard, EscCase, ESC_STATUS_STYLE, escTime, onTimeRate, relHours, statusText } from "@/lib/escalations";

type Tab = "inbox" | "mine" | "team" | "top" | "performance";

export default function Board({ board, initialTab }: { board: EscBoard; initialTab: string | null }) {
  const hasTeam = board.team.length > 0 || board.people.length > 0 || board.no_action.length > 0;
  const tabs = useMemo(() => {
    const t: { key: Tab; label: string; count?: number }[] = [];
    if (board.inbox.length > 0 || hasTeam || board.me.sees_all) t.push({ key: "inbox", label: "يحتاج إجرائي", count: board.inbox.length });
    t.push({ key: "mine", label: "مهامي ومتابعاتي", count: board.mine.length });
    if (hasTeam || board.me.sees_all) t.push({ key: "team", label: "فريقي", count: board.team.length });
    if (board.me.sees_all) t.push({ key: "top", label: "استنفدت المستويات", count: board.top.length });
    if (hasTeam || board.me.sees_all) t.push({ key: "performance", label: "الالتزام والأداء" });
    return t;
  }, [board, hasTeam]);
  const first = (tabs.find((t) => t.key === initialTab) ?? tabs.find((t) => (t.count ?? 0) > 0) ?? tabs[0]).key;
  const [tab, setTab] = useState<Tab>(first);
  const now = board.me.now;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Kpi label="مفتوحة" value={board.kpi.open} />
        <Kpi label="مُصعَّدة الآن" value={board.kpi.escalated} tone={board.kpi.escalated > 0 ? "red" : undefined} />
        <Kpi label="أُنجزت (30 يوماً)" value={board.kpi.done30} />
        <Kpi label="في موعدها" value={onTimeRate(board.kpi.done30, board.kpi.ontime30)} />
        <Kpi label="عولجت قبل أي تصعيد" value={onTimeRate(board.kpi.done30, board.kpi.before_escalation30)} />
      </div>

      <div className="flex flex-wrap gap-2 border-b">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
              tab === t.key ? "border-brand-600 text-brand-700" : "border-transparent text-gray-500 hover:text-gray-700"
            }`}
          >
            {t.label}
            {typeof t.count === "number" && t.count > 0 && (
              <span className="ms-2 rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700">{t.count}</span>
            )}
          </button>
        ))}
      </div>

      {tab === "inbox" && (
        <CaseTable
          rows={board.inbox}
          now={now}
          empty="لا شيء بانتظار إجرائك. ما يصلك هنا وصلك لأن من تحتك لم يُنجزه في مهلته."
          deadline={(c) => c.my_deadline ?? c.stage_deadline_at}
          deadlineLabel="مهلتك"
          showOwner
        />
      )}
      {tab === "mine" && (
        <CaseTable
          rows={board.mine}
          now={now}
          empty="لا مهام أو متابعات مستحقة عليك الآن."
          deadline={(c) => (c.current_level === 0 ? c.stage_deadline_at ?? c.due_at : c.stage_deadline_at)}
          deadlineLabel="قبل التصعيد"
        />
      )}
      {tab === "team" && (
        <div className="space-y-5">
          {board.people.length > 0 && (
            <div className="overflow-x-auto rounded-2xl border bg-white shadow-sm">
              <table className="w-full min-w-[480px] text-sm">
                <thead className="bg-gray-50 text-gray-500">
                  <tr><th className="p-3 text-start">الموظف</th><th className="p-3">مفتوحة</th><th className="p-3">متأخرة</th><th className="p-3">مُصعَّدة</th></tr>
                </thead>
                <tbody>
                  {board.people.map((p) => (
                    <tr key={p.employee_id} className="border-t">
                      <td className="p-3 font-medium">{p.name}</td>
                      <td className="p-3 text-center">{p.open}</td>
                      <td className="p-3 text-center text-orange-700">{p.overdue}</td>
                      <td className="p-3 text-center text-red-700">{p.escalated}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <CaseTable
            rows={board.team}
            now={now}
            empty="لا متأخرات في فريقك."
            deadline={(c) => c.stage_deadline_at}
            deadlineLabel="التصعيد التالي"
            showOwner
          />
        </div>
      )}
      {tab === "top" && (
        <CaseTable
          rows={board.top}
          now={now}
          empty="لا حالة استنفدت مستويات المتابعة — كل مستوى يعالج ما تحته."
          deadline={(c) => c.stage_deadline_at}
          deadlineLabel="مهلة المدير العام"
          showOwner
        />
      )}
      {tab === "performance" && (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="rounded-2xl border bg-white p-5 shadow-sm">
            <h2 className="mb-1 font-semibold text-gray-800">من صُعِّد إليهم ولم يتصرّفوا (30 يوماً)</h2>
            <p className="mb-3 text-xs text-gray-500">كل سطر مهلةٌ انقضت بلا إجراء موثّق فانتقلت الحالة إلى المستوى الأعلى.</p>
            {board.no_action.length === 0 ? (
              <p className="text-sm text-gray-400">لا أحد.</p>
            ) : (
              <ul className="divide-y text-sm">
                {board.no_action.map((r) => (
                  <li key={r.employee_id + r.label} className="flex items-center justify-between py-2">
                    <span><span className="font-medium">{r.name}</span> <span className="text-gray-500">· {r.label}</span></span>
                    <span className="rounded-full bg-red-50 px-2 py-0.5 text-red-700">{r.n}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="overflow-x-auto rounded-2xl border bg-white p-5 shadow-sm">
            <h2 className="mb-3 font-semibold text-gray-800">الأقسام</h2>
            <table className="w-full min-w-[520px] text-sm">
              <thead className="text-gray-500">
                <tr>
                  <th className="p-2 text-start">القسم</th><th className="p-2">مفتوحة</th><th className="p-2">مُصعَّدة</th>
                  <th className="p-2">عند القمة</th><th className="p-2">أُنجزت 30ي</th><th className="p-2">في موعدها</th><th className="p-2">إرث</th>
                </tr>
              </thead>
              <tbody>
                {board.departments.map((d) => (
                  <tr key={d.department_id ?? "none"} className="border-t">
                    <td className="p-2 font-medium">{d.name}</td>
                    <td className="p-2 text-center">{d.open}</td>
                    <td className="p-2 text-center text-red-700">{d.escalated}</td>
                    <td className="p-2 text-center">{d.at_top}</td>
                    <td className="p-2 text-center">{d.done30}</td>
                    <td className="p-2 text-center">{onTimeRate(d.done30, d.ontime30)}</td>
                    <td className="p-2 text-center text-gray-400">{d.legacy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, tone }: { label: string; value: number | string; tone?: "red" }) {
  return (
    <div className="rounded-2xl border bg-white p-4 shadow-sm">
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`mt-1 text-2xl font-bold ${tone === "red" ? "text-red-700" : "text-gray-800"}`}>{value}</div>
    </div>
  );
}

function CaseTable({
  rows,
  now,
  empty,
  deadline,
  deadlineLabel,
  showOwner = false,
}: {
  rows: EscCase[];
  now: string;
  empty: string;
  deadline: (c: EscCase) => string | null | undefined;
  deadlineLabel: string;
  showOwner?: boolean;
}) {
  if (rows.length === 0) {
    return <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-500">{empty}</div>;
  }
  return (
    <div className="overflow-x-auto rounded-2xl border bg-white shadow-sm">
      <table className="w-full min-w-[760px] text-sm">
        <thead className="bg-gray-50 text-gray-500">
          <tr>
            <th className="p-3 text-start">الحالة</th>
            {showOwner && <th className="p-3 text-start">المسؤول</th>}
            <th className="p-3 text-start">الوضع</th>
            <th className="p-3 text-start">الموعد</th>
            <th className="p-3 text-start">{deadlineLabel}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((c) => {
            const dl = deadline(c);
            const overdue = dl ? new Date(dl).getTime() < new Date(now).getTime() : false;
            return (
              <tr key={c.id} className={`border-t ${c.near ? "bg-amber-50/50" : ""}`}>
                <td className="p-3">
                  <Link href={`/dashboard/escalations/${c.id}`} className="font-medium text-brand-700 hover:underline">{c.title}</Link>
                  <div className="text-xs text-gray-500">
                    {c.type_label}{c.department_name ? ` · ${c.department_name}` : ""}{c.cycle > 1 ? ` · الدورة ${c.cycle}` : ""}
                  </div>
                </td>
                {showOwner && <td className="p-3">{c.owner_name ?? "—"}</td>}
                <td className="p-3">
                  <span className={`rounded px-2 py-0.5 text-xs font-medium ${ESC_STATUS_STYLE[c.status] ?? "bg-gray-100"}`}>{statusText(c)}</span>
                  {c.is_legacy && <span className="ms-1 text-xs text-gray-400">(إرث)</span>}
                </td>
                <td className="p-3 text-gray-600">{escTime(c.due_at)}</td>
                <td className={`p-3 ${overdue ? "text-red-700" : c.near ? "text-amber-700" : "text-gray-600"}`}>
                  {dl ? <>{escTime(dl)} <span className="text-xs">({relHours(dl, now)})</span></> : "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

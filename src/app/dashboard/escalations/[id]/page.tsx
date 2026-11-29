import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  EscDetail,
  ESC_EVENT_LABEL,
  ESC_OUTCOME_LABEL,
  ESC_OUTCOME_STYLE,
  ESC_ROLE_LABEL,
  ESC_STATUS_STYLE,
  escTime,
  statusText,
  viaLabel,
} from "@/lib/escalations";
import CaseActions from "./case-actions";
import MarkOpened from "./mark-opened";

// ============================================================
// صفحة الحالة — مسار التصعيد كاملاً للمساءلة:
//   من صاحبها، ومن صُعِّدت إليه ومتى ومهلته، هل شاهد، هل تصرّف وماذا فعل،
//   ومدّة كل مرحلة، وسبب التأخير. فتح الصفحة يُسجَّل (esc_mark_opened)
//   ولا يوقف التصعيد — يوقفه إجراءٌ موثّق فقط.
// ============================================================
export default async function EscalationCasePage({ params }: { params: { id: string } }) {
  if (!/^[0-9a-f-]{36}$/i.test(params.id)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.rpc("esc_case_detail", { p_case: params.id });
  const d = data as EscDetail | null;
  if (!d) notFound();
  const c = d.case;

  return (
    <main className="min-h-screen bg-gray-50">
      <MarkOpened caseId={c.id} />
      <header className="border-b bg-white px-6 py-4 shadow-sm">
        <Link href="/dashboard/escalations" className="text-sm text-gray-500 hover:text-brand-700">← المتابعة والتصعيد</Link>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-bold text-gray-800">{c.title}</h1>
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${ESC_STATUS_STYLE[c.status] ?? "bg-gray-100"}`}>{statusText(c)}</span>
          {c.is_legacy && <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-500">إرث — لا يُصعَّد</span>}
          {c.link && (
            <Link href={c.link} className="text-sm text-brand-600 underline">فتح {c.type_label ?? "المصدر"}</Link>
          )}
        </div>
      </header>

      <section className="grid gap-5 p-6 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {/* مسار التصعيد */}
          <div className="overflow-x-auto rounded-2xl border bg-white p-5 shadow-sm">
            <h2 className="mb-3 font-semibold text-gray-800">مسار التصعيد</h2>
            {d.escalations.length === 0 ? (
              <p className="text-sm text-gray-500">لم تُصعَّد بعد — ما زالت عند صاحبها.</p>
            ) : (
              <table className="w-full min-w-[640px] text-sm">
                <thead className="text-gray-500">
                  <tr>
                    <th className="p-2 text-start">المستوى</th><th className="p-2 text-start">إلى</th>
                    <th className="p-2 text-start">صُعِّدت</th><th className="p-2 text-start">المهلة</th>
                    <th className="p-2 text-start">شاهد</th><th className="p-2 text-start">النتيجة</th><th className="p-2">المدّة</th>
                  </tr>
                </thead>
                <tbody>
                  {d.escalations.map((x) => (
                    <tr key={x.id} className="border-t align-top">
                      <td className="p-2">{x.label}{x.cycle > 1 && <div className="text-xs text-gray-400">الدورة {x.cycle}</div>}</td>
                      <td className="p-2"><div className="font-medium">{x.to_name}</div><div className="text-xs text-gray-500">{x.to_title ?? ""} · {viaLabel(x.via)}</div></td>
                      <td className="p-2 text-gray-600">{escTime(x.escalated_at)}<div className="text-xs text-gray-400">{x.reason}</div></td>
                      <td className="p-2 text-gray-600">{escTime(x.deadline_at)}</td>
                      <td className="p-2 text-gray-600">{x.viewed_at ? escTime(x.viewed_at) : <span className="text-gray-400">لم يشاهد</span>}</td>
                      <td className="p-2"><span className={`rounded px-2 py-0.5 text-xs ${ESC_OUTCOME_STYLE[x.outcome]}`}>{ESC_OUTCOME_LABEL[x.outcome]}</span></td>
                      <td className="p-2 text-center text-gray-600">{x.hours} س</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* الإجراءات الموثّقة */}
          <div className="rounded-2xl border bg-white p-5 shadow-sm">
            <h2 className="mb-3 font-semibold text-gray-800">الإجراءات الموثّقة</h2>
            {d.actions.length === 0 ? (
              <p className="text-sm text-gray-500">لا إجراء مسجّل.</p>
            ) : (
              <ul className="space-y-3">
                {d.actions.map((a) => (
                  <li key={a.id} className="rounded-xl border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{a.label}</span>
                      <span className="text-gray-500">— {a.actor_name} ({ESC_ROLE_LABEL[a.role] ?? a.role})</span>
                      {a.stopped ? (
                        <span className="rounded bg-green-50 px-2 py-0.5 text-xs text-green-700">أوقف التصعيد</span>
                      ) : (
                        <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-600">لم يوقف التصعيد</span>
                      )}
                      <span className="ms-auto text-xs text-gray-400">{escTime(a.at)}</span>
                    </div>
                    <p className="mt-1 whitespace-pre-line text-gray-700">{a.note}</p>
                    <div className="mt-1 text-xs text-gray-500">
                      {a.delay_reason && <>سبب التأخير: {a.delay_reason} · </>}
                      {a.new_due_at && <>الموعد الجديد: {escTime(a.new_due_at)} · </>}
                      {a.target_name && <>أُسندت إلى: {a.target_name}</>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {d.my.can_act && d.action_types.length > 0 && (
            <CaseActions
              caseId={c.id}
              role={d.my.role}
              actionTypes={d.action_types}
              delayReasons={d.delay_reasons}
              minNote={d.min_note_chars}
              currentLevel={c.current_level}
              myLevel={d.my.level}
            />
          )}

          {/* السجلّ الكامل */}
          <details className="rounded-2xl border bg-white p-5 shadow-sm">
            <summary className="cursor-pointer font-semibold text-gray-800">السجلّ الكامل ({d.events.length})</summary>
            <ol className="mt-3 space-y-2 text-sm">
              {d.events.map((e) => (
                <li key={e.id} className="flex gap-3 border-b pb-2 last:border-0">
                  <span className="w-36 shrink-0 text-xs text-gray-400">{escTime(e.at)}</span>
                  <span>
                    <span className="font-medium">{ESC_EVENT_LABEL[e.event] ?? e.event}</span>
                    {e.event === "status" && <span className="text-gray-500"> {e.from ?? "—"} ← {e.to}</span>}
                    {typeof e.detail?.to === "string" && e.event !== "status" && <span className="text-gray-500"> · {String(e.detail.to)}</span>}
                    {typeof e.detail?.reason === "string" && <span className="text-gray-500"> · {String(e.detail.reason)}</span>}
                    <span className="text-xs text-gray-400"> — {e.actor ?? "النظام"}</span>
                  </span>
                </li>
              ))}
            </ol>
          </details>
        </div>

        <aside className="space-y-5">
          <div className="rounded-2xl border bg-white p-5 text-sm shadow-sm">
            <h2 className="mb-3 font-semibold text-gray-800">البيانات</h2>
            <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-2">
              <dt className="text-gray-500">المسؤول</dt><dd className="font-medium">{c.owner_name ?? "—"}</dd>
              <dt className="text-gray-500">القسم</dt><dd>{c.department_name ?? "—"}</dd>
              <dt className="text-gray-500">النوع</dt><dd>{c.type_label}</dd>
              {c.created_by_name && (<><dt className="text-gray-500">أنشأها</dt><dd>{c.created_by_name}</dd></>)}
              {c.source_created_at && (<><dt className="text-gray-500">أُنشئت</dt><dd>{escTime(c.source_created_at)}</dd></>)}
              <dt className="text-gray-500">الاستحقاق</dt><dd>{escTime(c.source_due_at)}</dd>
              {c.due_at !== c.source_due_at && (<><dt className="text-gray-500">الموعد الحالي</dt><dd>{escTime(c.due_at)}</dd></>)}
              {c.late_hours !== null && (<><dt className="text-gray-500">مدّة التأخير</dt><dd className="text-red-700">{c.late_hours} ساعة</dd></>)}
              {c.priority && (<><dt className="text-gray-500">الأولوية</dt><dd>{c.priority}</dd></>)}
              {c.severity && (<><dt className="text-gray-500">الخطورة</dt><dd>{c.severity}</dd></>)}
              {c.delay_reason_label && (<><dt className="text-gray-500">سبب التأخير</dt><dd>{c.delay_reason_label}</dd></>)}
              {c.hold_until && (<><dt className="text-gray-500">مهلة حتى</dt><dd>{escTime(c.hold_until)}</dd></>)}
              {c.stage_deadline_at && !c.resolved_at && (<><dt className="text-gray-500">التصعيد التالي</dt><dd>{c.exhausted ? "لا مستوى أعلى" : escTime(c.stage_deadline_at)}</dd></>)}
              {c.resolved_at && (<><dt className="text-gray-500">أُغلقت</dt><dd>{escTime(c.resolved_at)} — {c.resolution}</dd></>)}
              {d.my.role && (<><dt className="text-gray-500">دورك</dt><dd>{ESC_ROLE_LABEL[d.my.role]}</dd></>)}
            </dl>
          </div>

          <div className="rounded-2xl border bg-white p-5 text-sm shadow-sm">
            <h2 className="mb-1 font-semibold text-gray-800">التسلسل الحالي</h2>
            <p className="mb-3 text-xs text-gray-500">يُحسب من الهيكل الآن؛ ما سبق من تصعيد محفوظ بأسماء وقته.</p>
            <ol className="space-y-2">
              {d.chain.map((r) => (
                <li key={r.level} className="flex items-start gap-2">
                  <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] ${r.level <= c.current_level ? "bg-red-600 text-white" : "bg-gray-200 text-gray-600"}`}>{r.level}</span>
                  <span>
                    <span className="font-medium">{r.label}</span>{" "}
                    {r.name ? <span className="text-gray-600">— {r.name}</span> : (
                      <span className="text-gray-400">— يُتخطّى ({r.skip === "same_person" ? "الشخص نفسه في مستوى أدنى" : "لا أحد مضبوط"})</span>
                    )}
                    <div className="text-xs text-gray-400">{viaLabel(r.via)}</div>
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </aside>
      </section>
    </main>
  );
}

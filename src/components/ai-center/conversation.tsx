import type { Locale } from "@/lib/i18n/config";
import { baghdadDate, baghdadTime } from "@/lib/time";
import { fill, fmtShortDate } from "@/lib/dashboard/format";
import { aiText } from "@/lib/ai-center-i18n";
import type { ChatMessage, Speaker } from "@/lib/ai-center";
import { Icon, Tag, listSep } from "./ui";

// ============================================================
// رسائل محادثة واحدة — قراءة فقط.
// الزبون من جهة البداية، والصفحة (الوكيل أو الموظف) من جهة النهاية.
// الحاوية معكوسة (flex-col-reverse) حول قائمةٍ بترتيبها الزمني: تفتح على
// آخر رسالة بلا JavaScript، وقارئ الشاشة يسمعها بالترتيب الصحيح.
// ============================================================

const BUBBLE: Record<Speaker, string> = {
  customer: "border border-line bg-surface text-ink",
  agent: "bg-brand-100 text-ink",
  staff: "bg-warning-50 text-ink",
};
const ICON: Record<Speaker, string> = { customer: "person", agent: "smart_toy", staff: "support_agent" };

export default function Conversation({ messages, locale, className = "" }: { messages: ChatMessage[]; locale: Locale; className?: string }) {
  const x = aiText(locale);
  let day = "";
  return (
    <div tabIndex={0} role="region" aria-label={x.inbox.title} className={`dash-focus flex flex-col-reverse overflow-y-auto bg-surface-subtle ${className}`}>
      <ol className="space-y-3 p-4">
        {messages.map((m) => {
          const d = baghdadDate(m.at);
          const newDay = d !== day;
          day = d;
          const mine = m.speaker !== "customer";
          return (
            <li key={m.id}>
              {newDay && <p className="my-3 text-center text-xs font-medium text-ink-muted">{fmtShortDate(d, locale)}</p>}
              <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                <div className="max-w-[85%] sm:max-w-[75%]">
                  <p className={`mb-1 flex items-center gap-1 text-xs text-ink-muted ${mine ? "justify-end" : ""}`}>
                    <Icon name={ICON[m.speaker]} className="text-[14px]" />
                    {x.speaker[m.speaker]}
                    <time dateTime={m.at} dir="ltr" className="num-tabular">{baghdadTime(m.at)}</time>
                  </p>
                  <div className={`rounded-lg px-3 py-2 text-sm leading-relaxed ${BUBBLE[m.speaker]}`}>
                    {m.attachments ? (
                      <p className="flex items-center gap-1.5 text-ink-secondary">
                        <Icon name="attach_file" className="text-[16px]" />
                        {fill(x.attachment, { kinds: m.attachments.map((k) => x.attachmentKinds[k] ?? k).join(listSep(locale)) })}
                      </p>
                    ) : (
                      <p dir="auto" className="whitespace-pre-wrap break-words">{m.body}</p>
                    )}
                  </div>
                  {m.tools.length > 0 && (
                    <div className={`mt-1 flex flex-wrap gap-1 ${mine ? "justify-end" : ""}`}>
                      {m.tools.map((u, i) => (
                        <Tag key={i} tone={u.ok ? "muted" : "danger"} icon={u.ok ? "check" : "error"}>
                          {x.tools[u.name] ?? u.name}: {u.ok ? x.toolDone : x.toolFailed}
                        </Tag>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ============================================================
// هياكل تحميل مركز الذكاء — بأبعاد ما سيظهر مكانها فلا تقفز الصفحة.
// كل هيكل يُعلن aria-busy ونصّاً لقارئ الشاشة يمرّره المستدعي بلغته.
// ============================================================

function Bar({ className = "" }: { className?: string }) {
  return <div className={`skeleton ${className}`} />;
}

function Busy({ label, className = "", children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div aria-busy="true" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

export function ThreadListSkeleton({ label, rows = 6 }: { label: string; rows?: number }) {
  return (
    <Busy label={label} className="dash-card divide-y divide-line overflow-hidden">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <Bar className={`h-4 ${i % 2 ? "w-28" : "w-36"}`} />
            <Bar className="h-3 w-14" />
          </div>
          <Bar className="mt-2 h-3 w-40" />
          <div className="mt-3 flex gap-1.5"><Bar className="h-6 w-24 !rounded-full" /></div>
        </div>
      ))}
    </Busy>
  );
}

const BUBBLES = [["start", "w-56"], ["end", "w-72"], ["start", "w-40"], ["end", "w-64"]] as const;

export function ConversationSkeleton({ label }: { label: string }) {
  return (
    <Busy label={label} className="dash-card overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div><Bar className="h-5 w-40" /><Bar className="mt-2 h-3 w-32" /></div>
        <Bar className="h-6 w-24 !rounded-full" />
      </div>
      <div className="min-h-[280px] space-y-4 bg-surface-subtle p-4">
        {BUBBLES.map(([side, w], i) => (
          <div key={i} className={`flex ${side === "end" ? "justify-end" : "justify-start"}`}>
            <div className="max-w-[85%]"><Bar className="mb-1.5 h-3 w-20" /><Bar className={`h-10 max-w-full ${w}`} /></div>
          </div>
        ))}
      </div>
      <div className="border-t border-line px-4 py-3"><Bar className="h-3 w-52" /><Bar className="mt-3 h-9 w-72 max-w-full" /></div>
    </Busy>
  );
}

export function CustomerSkeleton({ label }: { label: string }) {
  return (
    <Busy label={label} className="dash-card p-4">
      <Bar className="h-4 w-24" />
      <Bar className="mt-3 h-4 w-36" />
      <div className="mt-4 grid gap-x-6 gap-y-4 border-t border-line pt-4 sm:grid-cols-2 2xl:grid-cols-1">
        {Array.from({ length: 4 }, (_, i) => <div key={i}><Bar className="h-3 w-16" /><Bar className="mt-1.5 h-4 w-28" /></div>)}
      </div>
    </Busy>
  );
}

/** المحادثة وبطاقة العميل معاً — بنفس شبكة لوح المحادثة */
export function ThreadPaneSkeleton({ label }: { label: string }) {
  return (
    <div className={PANE_GRID}>
      <ConversationSkeleton label={label} />
      <CustomerSkeleton label={label} />
    </div>
  );
}

export function ActivitySkeleton({ label, rows = 8 }: { label: string; rows?: number }) {
  return (
    <Busy label={label} className="dash-card max-w-4xl divide-y divide-line overflow-hidden">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-start gap-3 px-4 py-3">
          <Bar className="h-8 w-8 shrink-0 !rounded-full" />
          <div className="flex-1"><Bar className="h-4 w-32" /><Bar className="mt-2 h-3 w-52 max-w-full" /></div>
          <Bar className="h-3 w-14" />
        </div>
      ))}
    </Busy>
  );
}

export function ChipsSkeleton() {
  return (
    <div aria-hidden="true" className="mb-4 flex flex-wrap gap-1.5">
      {["w-12", "w-24", "w-24", "w-20"].map((w, i) => <Bar key={i} className={`h-8 !rounded-full ${w}`} />)}
    </div>
  );
}

// شبكتا الصندوق — هنا لا في الصفحة، فلا يفترق الهيكل عن المحتوى.
// minmax(0,1fr): مقطع رسالةٍ طويل يُقتطع ولا يوسّع الشاشة
export const INBOX_GRID = "grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)]";
export const PANE_GRID = "grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-4 2xl:grid-cols-[minmax(0,1fr)_280px]";

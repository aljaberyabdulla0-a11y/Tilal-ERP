"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { browserPollerEnv, startVisibilityPoller } from "@/lib/visibility-poller";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";

// ============================================================
// شارة الرسائل غير المقروءة بجانب رابط «المحادثات».
// تُحدَّث لحظياً عند وصول رسالة، وكل 30 ثانية كخطة احتياطية،
// وعند التنقّل بين الصفحات (بعد قراءة محادثة يعود العدّاد للصفر).
// ============================================================
export default function ChatUnreadBadge() {
  const supabase = useMemo(() => createClient(), []);
  const pathname = usePathname();
  const [count, setCount] = useState(0);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("chat_unread_count");
    if (!error) setCount(Number(data ?? 0));
  }, [supabase]);

  useEffect(() => {
    load();

    const channel = supabase
      .channel(`chat-badge-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "messages" },
        () => load()
      )
      .subscribe();

    // F4: يتوقّف والصفحة مخفيّة، ونداءٌ واحد عند العودة إن فاتت دورة
    const stopPoll = startVisibilityPoller(load, 30000, browserPollerEnv());

    return () => {
      supabase.removeChannel(channel);
      stopPoll();
    };
  }, [supabase, load, pathname]);

  if (count <= 0) return null;

  return (
    // على الشريط الجانبي الداكن: حبّة نعناعية بنصّ داكن (التصميم المعتمد)
    <span className="ms-auto flex h-5 min-w-[20px] items-center justify-center rounded-full bg-brand-300 px-1.5 text-[11px] font-bold text-brand-900">
      {count > 99 ? "99+" : count}
    </span>
  );
}

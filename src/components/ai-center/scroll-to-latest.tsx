"use client";

import { useEffect, useRef } from "react";

// على الجوال تتمرّر المحادثة مع الصفحة نفسها (لا صندوق داخل صندوق)، فتُفتح
// على آخر رسالة من هنا. scroll-mb يترك مكان الزرّ العائم تحتها. وعلى الشاشة
// الكبيرة للرسائل صندوقها الذي يفتح على الأخيرة بلا JavaScript.
export default function ScrollToLatest() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!window.matchMedia("(min-width: 1024px)").matches) ref.current?.scrollIntoView({ block: "end" });
  }, []);
  return <div ref={ref} aria-hidden="true" className="scroll-mb-24 lg:hidden" />;
}

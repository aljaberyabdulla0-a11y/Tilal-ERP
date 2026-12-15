// المكوّنات الحقيقية الثلاثة (الجرس، عدّاد المحادثات، نافذة المحادثات) فوق العميل الوهمي
import { createRoot } from "react-dom/client";
import NotificationBell from "@/components/notification-bell";
import ChatUnreadBadge from "@/components/chat-unread-badge";
import ChatWidget from "@/components/chat-widget";

createRoot(document.getElementById("root")!).render(
  <>
    <NotificationBell />
    <span id="badge"><ChatUnreadBadge /></span>
    <ChatWidget myUserId="00000000-0000-4000-8000-000000000001" isAdmin={false} />
  </>
);

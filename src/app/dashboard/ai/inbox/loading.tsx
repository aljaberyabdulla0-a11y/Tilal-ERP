import { ChipsSkeleton, INBOX_GRID, ThreadListSkeleton } from "@/components/ai-center/skeletons";
import { AiPageHead } from "@/components/ai-center/ui";
import { aiText } from "@/lib/ai-center-i18n";
import { getLocale } from "@/lib/i18n/server";

export default function Loading() {
  const locale = getLocale();
  const x = aiText(locale);
  return (
    <>
      <AiPageHead title={x.inbox.title} sub={x.inbox.sub} locale={locale} />
      <ChipsSkeleton />
      <div className={INBOX_GRID}><ThreadListSkeleton label={x.loading} /></div>
    </>
  );
}

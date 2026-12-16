import { ActivitySkeleton, ChipsSkeleton } from "@/components/ai-center/skeletons";
import { AiPageHead } from "@/components/ai-center/ui";
import { aiText } from "@/lib/ai-center-i18n";
import { getLocale } from "@/lib/i18n/server";

export default function Loading() {
  const locale = getLocale();
  const x = aiText(locale);
  return (
    <>
      <AiPageHead title={x.activity.title} sub={x.activity.sub} locale={locale} />
      <ChipsSkeleton />
      <ActivitySkeleton label={x.loading} />
    </>
  );
}

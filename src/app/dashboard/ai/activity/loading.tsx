import { ActivitySkeleton, ChipsSkeleton } from "@/components/ai-center/skeletons";
import { AiPageHead } from "@/components/ai-center/ui";
import { aiText } from "@/lib/ai-center-i18n";
import { getLocale } from "@/lib/i18n/server";

export default function Loading() {
  const x = aiText(getLocale());
  return (
    <>
      <AiPageHead title={x.activity.title} sub={x.activity.sub} />
      <ChipsSkeleton />
      <ActivitySkeleton label={x.loading} />
    </>
  );
}

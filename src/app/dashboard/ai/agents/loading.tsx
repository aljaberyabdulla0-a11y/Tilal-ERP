import { SectionSkeleton } from "@/components/dashboard/skeleton";
import { AiPageHead } from "@/components/ai-center/ui";
import { aiText } from "@/lib/ai-center-i18n";
import { getLocale } from "@/lib/i18n/server";

export default function Loading() {
  const locale = getLocale();
  const x = aiText(locale);
  return (
    <>
      <AiPageHead title={x.agent.title} sub={x.agent.sub} locale={locale} />
      <SectionSkeleton height="h-60" />
      <SectionSkeleton height="h-72" />
    </>
  );
}

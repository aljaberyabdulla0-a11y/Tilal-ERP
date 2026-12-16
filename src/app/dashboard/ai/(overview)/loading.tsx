import { KpiSkeleton, SectionSkeleton } from "@/components/dashboard/skeleton";

export default function Loading() {
  return (
    <>
      <div className="skeleton mb-6 h-8 w-56" />
      <KpiSkeleton count={6} />
      <SectionSkeleton height="h-72" title={false} />
    </>
  );
}

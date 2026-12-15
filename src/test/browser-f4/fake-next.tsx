// بدائل next/navigation و next/link خارج Next (اختبار F4 في المتصفح)
import type { ReactNode } from "react";
export const useRouter = () => ({ push() {}, replace() {}, refresh() {}, prefetch() {} });
export const usePathname = () => "/dashboard";
export const useSearchParams = () => new URLSearchParams();
export default function Link({ href, children, ...rest }: { href: string; children?: ReactNode } & Record<string, unknown>) {
  return <a href={href} {...rest}>{children}</a>;
}

// بدائل Next/React لعُدّة القياس — تُحمَّل قبل أيّ وحدة من الكود.
import { vi } from "vitest";
import { fakeCache, fakeCookies } from "./request-ctx";

vi.mock("react", async (importOriginal) => {
  const r = await importOriginal<typeof import("react")>();
  return { ...r, default: { ...r, cache: fakeCache }, cache: fakeCache };
});

vi.mock("next/headers", () => ({
  cookies: () => fakeCookies(),
  headers: () => new Headers(),
  draftMode: () => ({ isEnabled: false }),
}));

vi.mock("next/navigation", async () => {
  const { NextControl } = await import("./control");
  return {
    redirect: (url: string) => { throw new NextControl("REDIRECT", url); },
    permanentRedirect: (url: string) => { throw new NextControl("REDIRECT", url); },
    notFound: () => { throw new NextControl("NOT_FOUND"); },
    usePathname: () => "/dashboard",
    useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {} }),
    useSearchParams: () => new URLSearchParams(),
  };
});

vi.mock("server-only", () => ({}));

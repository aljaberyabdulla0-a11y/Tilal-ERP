// Type-check only (tsconfig.edge.json): the parts of the Deno runtime the edge functions use.
// Not deployed (folders starting with "_" are not functions). On Supabase the real Deno types apply.
declare namespace Deno {
  const env: { get(key: string): string | undefined };
  function serve(handler: (req: Request) => Response | Promise<Response>): unknown;
}

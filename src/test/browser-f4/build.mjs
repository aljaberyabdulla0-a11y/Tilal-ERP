// يبني صفحة الاختبار: node src/test/browser-f4/build.mjs <outDir>
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const out = path.resolve(process.argv[2] ?? path.join(here, "out"));
fs.mkdirSync(out, { recursive: true });
const redirect = {
  "@/lib/supabase/client": path.join(here, "fake-supabase.ts"),
  "next/navigation": path.join(here, "fake-next.tsx"),
  "next/link": path.join(here, "fake-next.tsx"),
};
await esbuild.build({
  entryPoints: [path.join(here, "entry.tsx")],
  bundle: true, format: "iife", platform: "browser", jsx: "automatic",
  outfile: path.join(out, "app.js"),
  define: { "process.env.NODE_ENV": '"development"' },
  logLevel: "warning",
  plugins: [{
    name: "f4-aliases",
    setup(b) {
      b.onResolve({ filter: /^(@\/lib\/supabase\/client|next\/navigation|next\/link)$/ }, (a) => ({ path: redirect[a.path] }));
      b.onResolve({ filter: /^@\// }, async (a) => b.resolve("./" + a.path.slice(2), { resolveDir: path.join(root, "src"), kind: a.kind }));
    },
  }],
});
fs.writeFileSync(path.join(out, "index.html"), `<!doctype html><meta charset="utf-8"><title>F4</title><div id="root"></div><script src="app.js"></script>`);
console.log("built", out);

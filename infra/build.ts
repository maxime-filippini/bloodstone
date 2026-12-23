// Packages the engine host with the Rolldown plugins Alchemy uses to deploy one. The engine's Wasm
// must already be built: `pnpm run build` at the root orders the two.
import { fileURLToPath } from "node:url";
import cloudflare from "@alchemy.run/cloudflare-runtime/rolldown";
import { build } from "rolldown";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

await build({
  input: here("src/engine-host.ts"),
  plugins: cloudflare({ compatibilityDate: "2026-11-17" }),
  output: { dir: here("dist"), format: "esm", cleanDir: true },
});

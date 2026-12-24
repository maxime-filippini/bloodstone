// Writes the signatures the binding uses, from the built modules. Run it with
// `pnpm --filter @bloodstone/bindings run generate`, which builds them first.
import { readFile, writeFile } from "node:fs/promises";
import { readSignatures } from "./signatures.ts";

const engine = {
  header: import.meta.resolve("@bloodstone/engine/engine.h"),
  wasm: import.meta.resolve("@bloodstone/engine/engine.wasm"),
  source: new URL("src/generated.ts", import.meta.url).href,
  binding: "./binding.ts",
};
/** The module behind the tests, which no Worker loads. */
const probe = {
  header: new URL("dist/probe.h", import.meta.url).href,
  wasm: new URL("dist/probe.wasm", import.meta.url).href,
  source: new URL("test/probe/generated.ts", import.meta.url).href,
  binding: "../../src/binding.ts",
};
export const modules = { engine, probe };

export const generate = async ({ header, wasm, binding }: typeof engine) => {
  const signatures = readSignatures(
    await readFile(new URL(header), "utf8"),
    await readFile(new URL(wasm)),
  );
  return `// Generated from a built module. Do not edit: run \`pnpm --filter @bloodstone/bindings run generate\`.
import type { Signatures } from "${binding}";

export const signatures = ${JSON.stringify(signatures, null, 2)} as const satisfies Signatures;
`;
};

if (import.meta.main) {
  for (const module of Object.values(modules)) {
    await writeFile(new URL(module.source), await generate(module));
  }
}

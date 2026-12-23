import { readFile } from "node:fs/promises";
import { expect, test } from "vite-plus/test";

test("the packaged Worker imports the engine module built from this checkout", async () => {
  const entry = new URL("../dist/engine-host.js", import.meta.url);
  const wasm = /from "(.+\.wasm)"/.exec(await readFile(entry, "utf8"))?.[1];
  expect(wasm).toBeDefined();

  const packaged = await readFile(new URL(wasm!, entry));
  const built = await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm")));
  expect(packaged.equals(built)).toBe(true);
});

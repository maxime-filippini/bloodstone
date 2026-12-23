import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

const bloodstone = fileURLToPath(new URL("../dist/bloodstone", import.meta.url));
const isDateNative = (...date: [number, number, number]) => {
  const { status, stdout } = spawnSync(bloodstone, ["is-date", ...date.map(String)], {
    encoding: "utf8",
  });
  return { status, stdout };
};

const bytes = await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm")));
const { instance } = await WebAssembly.instantiate(bytes);
const engine = instance.exports as {
  __wasm_call_ctors(): void;
  is_calendar_date(year: number, month: number, day: number): number;
};
engine.__wasm_call_ctors();

test.each<[number, number, number, boolean]>([
  [2024, 2, 29, true],
  [2023, 2, 29, false],
  [2000, 2, 29, true],
  [1900, 2, 29, false],
  [2026, 4, 30, true],
  [2026, 4, 31, false],
  [2026, 13, 1, false],
  [0, 1, 1, false],
])("%i-%i-%i is a date: %s, in the native CLI and in Wasm", (year, month, day, valid) => {
  expect(isDateNative(year, month, day)).toEqual({
    status: valid ? 0 : 1,
    stdout: valid ? "valid\n" : "invalid\n",
  });
  expect(engine.is_calendar_date(year, month, day)).toBe(valid ? 1 : 0);
});

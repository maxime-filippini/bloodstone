import { readFile } from "node:fs/promises";
import { expect, test } from "vite-plus/test";

const bytes = await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm")));
const engine = await WebAssembly.compile(bytes);

test("the module needs nothing from its host", () => {
  expect(WebAssembly.Module.imports(engine)).toEqual([]);
});

test("the module exports its memory, the Blood runtime and the engine functions", () => {
  const exports = WebAssembly.Module.exports(engine).map(({ name }) => name);
  expect(exports.sort()).toEqual([
    "__blood_last_trap_ptr",
    "__wasm_call_ctors",
    "backtest_kupiec",
    "blood_alloc",
    "blood_free",
    "forecast_gaussian_ewma",
    "forecast_gaussian_ewma_columnar",
    "forecast_historical",
    "forecast_historical_columnar",
    "forecast_parquet_gaussian_ewma",
    "forecast_parquet_historical",
    "is_calendar_date",
    "memory",
    "read_parquet_json",
  ]);
});

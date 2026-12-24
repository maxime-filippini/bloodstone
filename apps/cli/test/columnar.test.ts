// Verifies native CLI (`bloodstone`) and Wasm (`engine.wasm`) produce byte-for-byte identical
// outputs when reading Parquet columns and running real VaR models on them.
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { afterAll, expect, test } from "vite-plus/test";

const bloodstone = fileURLToPath(new URL("../dist/bloodstone", import.meta.url));
const wasmBytes = await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm")));
const { instance } = await WebAssembly.instantiate(wasmBytes);
const exports = instance.exports as {
  memory: WebAssembly.Memory;
  __wasm_call_ctors(): void;
  blood_alloc(size: number, align: number): number;
  blood_free(pointer: number, size: number): void;
  read_parquet_json(fp: number, fl: number, np: number, nl: number, rp: number, rl: number): number;
  forecast_parquet_historical(
    fp: number,
    fl: number,
    c: number,
    w: number,
    rp: number,
    rl: number,
  ): number;
  forecast_parquet_gaussian_ewma(
    fp: number,
    fl: number,
    c: number,
    m: number,
    d: number,
    b: number,
    rp: number,
    rl: number,
  ): number;
};
exports.__wasm_call_ctors();

const allocCopy = (src: Uint8Array) => {
  const size = Math.max(src.byteLength, 1);
  const ptr = exports.blood_alloc(size, 16) >>> 0;
  new Uint8Array(exports.memory.buffer, ptr, src.byteLength).set(src);
  return { ptr, size };
};

const takeResult = (resPtr: number) => {
  const [ptr, len] = new Uint32Array(exports.memory.buffer, resPtr, 2);
  const out = Buffer.from(new Uint8Array(exports.memory.buffer, ptr!, len!).slice());
  exports.blood_free(ptr!, len!);
  return out;
};

const dir = await mkdtemp(join(tmpdir(), "bloodstone-cli-columnar-"));
const db = await DuckDBInstance.create();
const conn = await db.connect();

afterAll(async () => {
  conn.closeSync();
  db.closeSync();
  await rm(dir, { recursive: true, force: true });
});

test("native CLI and Wasm read Parquet columns and run Historical & EWMA VaR identically", async () => {
  const series = JSON.parse(
    await readFile(new URL("../../../fixtures/financial/series.json", import.meta.url), "utf8"),
  ) as { rows: { date: string; return: number | null }[] };
  const parquetPath = join(dir, "returns.parquet");
  const valuesSql = series.rows
    .map(
      (r, i) =>
        `('global-equity', DATE '${r.date}', ${r.return === null ? "NULL::DOUBLE" : `${r.return}::DOUBLE`}, ${r.return === null ? "'missing_quote'" : "NULL::VARCHAR"}, ${i})`,
    )
    .join(",\n");
  await conn.run(
    `COPY (SELECT portfolio, date, value, reasons FROM (VALUES ${valuesSql}) AS v(portfolio, date, value, reasons, ord) ORDER BY ord) TO '${parquetPath}' (FORMAT PARQUET, COMPRESSION SNAPPY)`,
  );
  const fileBytes = new Uint8Array(await readFile(parquetPath));

  // 1. Projected Parquet column read parity (native vs Wasm).
  const cliRead = spawnSync(bloodstone, ["read-parquet", parquetPath, "date", "value", "reasons"]);
  expect(cliRead.status).toBe(0);
  {
    const f = allocCopy(fileBytes);
    const n = allocCopy(new TextEncoder().encode(JSON.stringify(["date", "value", "reasons"])));
    const r = allocCopy(new Uint8Array(8));
    const status = exports.read_parquet_json(f.ptr, fileBytes.length, n.ptr, n.size, r.ptr, 2);
    expect(status).toBe(0);
    const wasmOut = takeResult(r.ptr);
    exports.blood_free(f.ptr, f.size);
    exports.blood_free(n.ptr, n.size);
    exports.blood_free(r.ptr, r.size);
    expect(cliRead.stdout.equals(wasmOut)).toBe(true);
  }

  // 2. Historical simulation VaR from Parquet parity (native vs Wasm, bit-for-bit binary).
  const cliHist = spawnSync(bloodstone, [
    "forecast-parquet",
    "historical",
    parquetPath,
    "0.99",
    "250",
  ]);
  expect(cliHist.status).toBe(0);
  {
    const f = allocCopy(fileBytes);
    const r = allocCopy(new Uint8Array(8));
    const status = exports.forecast_parquet_historical(
      f.ptr,
      fileBytes.length,
      0.99,
      250,
      r.ptr,
      2,
    );
    expect(status).toBe(0);
    const wasmOut = takeResult(r.ptr);
    exports.blood_free(f.ptr, f.size);
    exports.blood_free(r.ptr, r.size);
    expect(cliHist.stdout.equals(wasmOut)).toBe(true);
  }

  // 3. Gaussian EWMA VaR from Parquet parity (native vs Wasm, bit-for-bit binary).
  const cliEwma = spawnSync(bloodstone, [
    "forecast-parquet",
    "ewma",
    parquetPath,
    "0.99",
    "0.0",
    "0.94",
    "20",
  ]);
  expect(cliEwma.status).toBe(0);
  {
    const f = allocCopy(fileBytes);
    const r = allocCopy(new Uint8Array(8));
    const status = exports.forecast_parquet_gaussian_ewma(
      f.ptr,
      fileBytes.length,
      0.99,
      0.0,
      0.94,
      20,
      r.ptr,
      2,
    );
    expect(status).toBe(0);
    const wasmOut = takeResult(r.ptr);
    exports.blood_free(f.ptr, f.size);
    exports.blood_free(r.ptr, r.size);
    expect(cliEwma.stdout.equals(wasmOut)).toBe(true);
  }
});

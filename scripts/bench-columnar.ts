// Measures wall time and peak Wasm linear memory for row-based vs columnar VaR calculations
// (and end-to-end Parquet-to-VaR) on representative return series.
// Run after `pnpm run build`: `node scripts/bench-columnar.ts`
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DuckDBInstance } from "../packages/engine/node_modules/@duckdb/node-api/lib/duckdb.js";

type Slice = Uint8Array | Int32Array | Uint32Array | Float64Array;
type Arg = number | Slice;
type ExportFn = (...args: number[]) => number;

const wasmBytes = await readFile(new URL("../packages/engine/dist/engine.wasm", import.meta.url));
const module = await WebAssembly.compile(wasmBytes);

const startEngine = () => {
  const exports = new WebAssembly.Instance(module).exports as {
    memory: WebAssembly.Memory;
    __wasm_call_ctors(): void;
    blood_alloc(size: number, align: number): number;
    blood_free(pointer: number, size: number): void;
    [name: string]: unknown;
  };
  exports.__wasm_call_ctors();

  const call = (name: string, args: Arg[]) => {
    const buffers = args
      .filter((a): a is Slice => typeof a !== "number")
      .map((slice) => {
        const size = Math.max(slice.byteLength, 1);
        return { slice, size, pointer: exports.blood_alloc(size, 16) >>> 0 };
      });
    const raw = (s: Slice) => new Uint8Array(s.buffer, s.byteOffset, s.byteLength);
    const mem = (p: number, len: number) => new Uint8Array(exports.memory.buffer, p, len);
    for (const { slice, pointer } of buffers) mem(pointer, slice.byteLength).set(raw(slice));
    let next = 0;
    const status = (exports[name] as ExportFn)(
      ...args.flatMap((a) => (typeof a === "number" ? [a] : [buffers[next++]!.pointer, a.length])),
    );
    for (const { slice, pointer, size } of buffers) {
      raw(slice).set(mem(pointer, slice.byteLength));
      exports.blood_free(pointer, size);
    }
    return status;
  };

  const callBytes = (name: string, args: Arg[]) => {
    const result = new Uint32Array(2);
    const status = call(name, [...args, result]);
    if (status !== 0) throw new Error(`${name} failed with status ${status}`);
    const [pointer, length] = result as unknown as [number, number];
    exports.blood_free(pointer, length);
    return length;
  };

  return { call, callBytes, memoryBytes: () => exports.memory.buffer.byteLength };
};

const median = (xs: number[]) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};

const formatMiB = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;

const makeData = (n: number) => {
  const days = new Int32Array(n);
  const returns = new Float64Array(n);
  const present = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    days[i] = 5000 + i;
    if (i % 50 === 17) {
      returns[i] = Number.NaN;
      present[i] = 0;
    } else {
      // Deterministic pseudo-returns in roughly [-0.04, +0.04]
      returns[i] = (Math.sin(i * 0.173) + 0.5 * Math.cos(i * 0.419)) * 0.02;
      present[i] = 1;
    }
  }
  return { days, returns, present };
};

const dir = await mkdtemp(join(tmpdir(), "bloodstone-bench-"));
const db = await DuckDBInstance.create();
const conn = await db.connect();

try {
  const sizes = [5_000, 10_000, 50_000];
  const results: Record<string, string | number>[] = [];

  for (const n of sizes) {
    const iters = n >= 50_000 ? 15 : 40;
    const { days, returns, present } = makeData(n);
    const quantiles = new Float64Array(n);
    const reasons = new Uint8Array(n);

    // Generate a 4-column returns.parquet (portfolio, date, value, reasons) with Snappy.
    const parquetPath = join(dir, `returns_${n}.parquet`);
    await conn.run(`
      COPY (
        SELECT
          'global-equity' AS portfolio,
          DATE '1970-01-01' + (5000 + i)::INTEGER AS date,
          CASE WHEN i % 50 = 17 THEN NULL::DOUBLE ELSE (sin(i::DOUBLE * 0.173) + 0.5 * cos(i::DOUBLE * 0.419)) * 0.02 END AS value,
          CASE WHEN i % 50 = 17 THEN 'missing_quote' ELSE NULL::VARCHAR END AS reasons
        FROM range(${n}) t(i)
      ) TO '${parquetPath}' (FORMAT PARQUET, COMPRESSION SNAPPY)
    `);
    const parquetBytes = new Uint8Array(await readFile(parquetPath));

    const runCase = (label: string, fn: (eng: ReturnType<typeof startEngine>) => void) => {
      const eng = startEngine();
      fn(eng); // warmup + initial peak
      const times: number[] = [];
      for (let k = 0; k < iters; k++) {
        const t0 = performance.now();
        fn(eng);
        times.push(performance.now() - t0);
      }
      results.push({
        rows: n,
        case: label,
        median_ms: Number(median(times).toFixed(3)),
        peak_wasm_mem: formatMiB(eng.memoryBytes()),
        peak_bytes: eng.memoryBytes(),
        parquet_kib: label.includes("parquet")
          ? Number((parquetBytes.byteLength / 1024).toFixed(1))
          : "-",
      });
    };

    runCase("historical (row-based)", (eng) => {
      if (
        eng.call("forecast_historical", [days, returns, present, 0.99, 250, quantiles, reasons]) !==
        0
      ) {
        throw new Error("row historical failed");
      }
    });
    runCase("historical (columnar)", (eng) => {
      if (
        eng.call("forecast_historical_columnar", [
          days,
          returns,
          present,
          0.99,
          250,
          quantiles,
          reasons,
        ]) !== 0
      ) {
        throw new Error("col historical failed");
      }
    });
    runCase("historical (parquet -> columnar)", (eng) => {
      eng.callBytes("forecast_parquet_historical", [parquetBytes, 0.99, 250]);
    });

    runCase("ewma (row-based)", (eng) => {
      if (
        eng.call("forecast_gaussian_ewma", [
          days,
          returns,
          present,
          0.99,
          0.0,
          0.94,
          20,
          quantiles,
          reasons,
        ]) !== 0
      ) {
        throw new Error("row ewma failed");
      }
    });
    runCase("ewma (columnar)", (eng) => {
      if (
        eng.call("forecast_gaussian_ewma_columnar", [
          days,
          returns,
          present,
          0.99,
          0.0,
          0.94,
          20,
          quantiles,
          reasons,
        ]) !== 0
      ) {
        throw new Error("col ewma failed");
      }
    });
    runCase("ewma (parquet -> columnar)", (eng) => {
      eng.callBytes("forecast_parquet_gaussian_ewma", [parquetBytes, 0.99, 0.0, 0.94, 20]);
    });
  }

  console.table(results);
} finally {
  conn.closeSync();
  db.closeSync();
  await rm(dir, { recursive: true, force: true });
}

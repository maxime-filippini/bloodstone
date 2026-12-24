// Verifies columnar.parquet against DuckDB across types, nulls, codecs, Parquet V1/V2,
// multi-row-group files and column projection, then runs real VaR models on Parquet columns in Wasm.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { afterAll, describe, expect, test } from "vite-plus/test";

type Slice = Uint8Array | Int32Array | Uint32Array | Float64Array;
type Arg = number | Slice;
type ExportFn = (...args: number[]) => number;

const wasmBytes = await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm")));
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
    if (status !== 0) return { status, bytes: new Uint8Array() };
    const [pointer, length] = result as unknown as [number, number];
    const bytes = new Uint8Array(exports.memory.buffer, pointer, length).slice();
    exports.blood_free(pointer, length);
    return { status, bytes };
  };

  return { call, callBytes, memoryBytes: () => exports.memory.buffer.byteLength };
};

const engine = startEngine();
const utf8 = new TextEncoder();
const decodeUtf8 = new TextDecoder();

const dir = await mkdtemp(join(tmpdir(), "bloodstone-columnar-"));
const db = await DuckDBInstance.create();
const conn = await db.connect();

afterAll(async () => {
  conn.closeSync();
  db.closeSync();
  await rm(dir, { recursive: true, force: true });
});

let fileCounter = 0;
const writeParquet = async (sql: string, options = "FORMAT PARQUET") => {
  const path = join(dir, `t_${fileCounter++}.parquet`);
  await conn.run(`COPY (${sql}) TO '${path}' (${options})`);
  return { path, bytes: new Uint8Array(await readFile(path)) };
};

interface JsonColumn {
  name: string;
  type: string;
  nulls: number;
  values: (string | number | boolean | null)[];
}
interface JsonTable {
  rows: number;
  columns: JsonColumn[];
}

const readParquetWasm = (bytes: Uint8Array, names: string[]) => {
  const { status, bytes: out } = engine.callBytes("read_parquet_json", [
    bytes,
    utf8.encode(JSON.stringify(names)),
  ]);
  expect(status).toBe(0);
  return JSON.parse(decodeUtf8.decode(out)) as JsonTable;
};

const readParquetDuckDB = async (path: string, names: string[]) => {
  const select = names.map((n) => `"${n}"`).join(", ");
  const reader = await conn.runAndReadAll(`SELECT ${select} FROM read_parquet('${path}')`);
  const rows = reader.getRowObjectsJS();
  return {
    rows: rows.length,
    columns: names.map((name) =>
      rows.map((r) => {
        const v = r[name];
        if (v === null || v === undefined) return null;
        if (typeof v === "bigint") return Number(v);
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        if (typeof v === "object" && "days" in v) {
          return new Date((v as { days: number }).days * 86_400_000).toISOString().slice(0, 10);
        }
        return v;
      }),
    ),
  };
};

const decodeForecastBinary = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = view.getUint32(0, true);
  expect(bytes.byteLength).toBe(4 + n * 13);
  const days = new Int32Array(n);
  const quantiles = new Float64Array(n);
  const reasons = new Uint8Array(n);
  for (let i = 0; i < n; i++) days[i] = view.getInt32(4 + i * 4, true);
  for (let i = 0; i < n; i++) quantiles[i] = view.getFloat64(4 + n * 4 + i * 8, true);
  reasons.set(bytes.subarray(4 + n * 12));
  return { n, days, quantiles, reasons };
};

describe("columnar.parquet against DuckDB", () => {
  test.each([
    {
      label: "V1 uncompressed",
      options: "FORMAT PARQUET, PARQUET_VERSION V1, COMPRESSION UNCOMPRESSED",
    },
    { label: "V1 snappy", options: "FORMAT PARQUET, PARQUET_VERSION V1, COMPRESSION SNAPPY" },
    { label: "V1 zstd", options: "FORMAT PARQUET, PARQUET_VERSION V1, COMPRESSION ZSTD" },
    { label: "V1 gzip", options: "FORMAT PARQUET, PARQUET_VERSION V1, COMPRESSION GZIP" },
    { label: "V2 snappy", options: "FORMAT PARQUET, PARQUET_VERSION V2, COMPRESSION SNAPPY" },
    { label: "V2 zstd", options: "FORMAT PARQUET, PARQUET_VERSION V2, COMPRESSION ZSTD" },
  ])("all supported types with nulls ($label)", async ({ options }) => {
    const names = ["d", "x", "i64", "i32", "flag", "label"];
    const { path, bytes } = await writeParquet(
      `
      SELECT
        CASE WHEN i % 7 = 0 THEN NULL ELSE DATE '1969-12-25' + i::INTEGER END AS d,
        CASE WHEN i % 5 = 0 THEN NULL ELSE (i - 100)::DOUBLE / 1234.5 END AS x,
        CASE WHEN i % 11 = 0 THEN NULL ELSE (i::BIGINT - 50) * 1000000000 END AS i64,
        CASE WHEN i % 13 = 0 THEN NULL ELSE (i - 80)::INTEGER END AS i32,
        CASE WHEN i % 3 = 0 THEN NULL ELSE (i % 2 = 0) END AS flag,
        CASE WHEN i % 6 = 0 THEN NULL WHEN i % 6 = 1 THEN '' WHEN i % 6 = 2 THEN 'café-' || i::VARCHAR ELSE 'row_' || (i % 9)::VARCHAR END AS label
      FROM range(260) t(i)
      `,
      options,
    );
    const got = readParquetWasm(bytes, names);
    const want = await readParquetDuckDB(path, names);
    expect(got.rows).toBe(want.rows);
    expect(got.columns.map((c) => c.type)).toEqual([
      "date",
      "float64",
      "int64",
      "int32",
      "bool",
      "text",
    ]);
    for (let ci = 0; ci < names.length; ci++) {
      const col = got.columns[ci]!;
      const expected = want.columns[ci]!;
      expect(col.name).toBe(names[ci]);
      expect(col.nulls).toBe(expected.filter((v) => v === null).length);
      if (col.type === "float64") {
        expect(col.values.length).toBe(expected.length);
        for (let r = 0; r < expected.length; r++) {
          if (expected[r] === null) expect(col.values[r]).toBeNull();
          else expect(col.values[r]).toBeCloseTo(expected[r] as number, 14);
        }
      } else {
        expect(col.values).toEqual(expected);
      }
    }
  });

  test("empty file and all-null columns", async () => {
    const empty = await writeParquet("SELECT DATE '2026-01-01' AS d, 1.0::DOUBLE AS x WHERE false");
    const gotEmpty = readParquetWasm(empty.bytes, ["d", "x"]);
    expect(gotEmpty).toEqual({
      rows: 0,
      columns: [
        { name: "d", type: "date", nulls: 0, values: [] },
        { name: "x", type: "float64", nulls: 0, values: [] },
      ],
    });

    const allNull = await writeParquet(
      "SELECT NULL::DATE AS d, NULL::DOUBLE AS x, NULL::VARCHAR AS s FROM range(150)",
    );
    const gotNull = readParquetWasm(allNull.bytes, ["d", "x", "s"]);
    expect(gotNull.rows).toBe(150);
    for (const col of gotNull.columns) {
      expect(col.nulls).toBe(150);
      expect(col.values.every((v) => v === null)).toBe(true);
    }
  });

  test("multi-row-group file and column projection skipping unsupported columns", async () => {
    // Include TIMESTAMP and DECIMAL columns that columnar.parquet does not decode;
    // requesting only `date` and `value` must skip them completely.
    const { path, bytes } = await writeParquet(
      `
      SELECT
        'p1' AS portfolio,
        TIMESTAMP '2026-01-01 09:30:00' + INTERVAL (i) DAY AS ts,
        (i::DECIMAL(18, 4)) / 100 AS amount,
        DATE '2015-01-01' + i::INTEGER AS date,
        CASE WHEN i % 17 = 0 THEN NULL ELSE sin(i::DOUBLE) * 0.02 END AS value,
        CASE WHEN i % 17 = 0 THEN 'missing_quote' ELSE NULL END AS reasons
      FROM range(3500) t(i)
      `,
      "FORMAT PARQUET, COMPRESSION SNAPPY, ROW_GROUP_SIZE 1000",
    );
    const got = readParquetWasm(bytes, ["date", "value"]);
    const want = await readParquetDuckDB(path, ["date", "value"]);
    expect(got.rows).toBe(3500);
    expect(got.columns[0]!.values).toEqual(want.columns[0]);
    for (let i = 0; i < 3500; i++) {
      const w = want.columns[1]![i];
      const g = got.columns[1]!.values[i];
      if (w === null) expect(g).toBeNull();
      else expect(g).toBeCloseTo(w as number, 14);
    }
  });

  test("bad inputs return error statuses without trapping", () => {
    expect(
      engine.callBytes("read_parquet_json", [utf8.encode("not parquet"), utf8.encode('["a"]')])
        .status,
    ).toBe(20);
    expect(
      engine.callBytes("read_parquet_json", [utf8.encode("PAR1"), utf8.encode("not json")]).status,
    ).toBe(23);
  });
});

describe("real VaR calculations on Parquet columns in Wasm", () => {
  const readFixture = async <T>(name: string): Promise<T> =>
    JSON.parse(
      await readFile(new URL(`../../../fixtures/financial/${name}`, import.meta.url), "utf8"),
    ) as T;

  test("series.json Parquet matches pinned fixtures and row-based Wasm exports bit-for-bit", async () => {
    const series = await readFixture<{
      rows: {
        date: string;
        return: number | null;
        historical: number | null;
        ewma: number | null;
      }[];
    }>("series.json");
    const valuesSql = series.rows
      .map(
        (r, i) =>
          `('global-equity', DATE '${r.date}', ${r.return === null ? "NULL::DOUBLE" : `${r.return}::DOUBLE`}, ${r.return === null ? "'missing_quote'" : "NULL::VARCHAR"}, ${i})`,
      )
      .join(",\n");
    const { bytes } = await writeParquet(
      `SELECT portfolio, date, value, reasons FROM (VALUES ${valuesSql}) AS v(portfolio, date, value, reasons, ord) ORDER BY ord`,
      "FORMAT PARQUET, COMPRESSION ZSTD",
    );

    const hist = engine.callBytes("forecast_parquet_historical", [bytes, 0.99, 250]);
    expect(hist.status).toBe(0);
    const decodedHist = decodeForecastBinary(hist.bytes);
    expect(decodedHist.n).toBe(series.rows.length);

    const ewma = engine.callBytes("forecast_parquet_gaussian_ewma", [bytes, 0.99, 0.0, 0.94, 20]);
    expect(ewma.status).toBe(0);
    const decodedEwma = decodeForecastBinary(ewma.bytes);
    expect(decodedEwma.n).toBe(series.rows.length);

    // Compare against row-based Wasm exports bit-for-bit.
    const days = Int32Array.from(series.rows, (r) => Date.parse(r.date) / 86_400_000);
    const returns = Float64Array.from(series.rows, (r) => r.return ?? NaN);
    const present = Uint8Array.from(series.rows, (r) => (r.return === null ? 0 : 1));
    const rowQ = new Float64Array(days.length);
    const rowR = new Uint8Array(days.length);
    expect(
      engine.call("forecast_historical", [days, returns, present, 0.99, 250, rowQ, rowR]),
    ).toBe(0);
    expect(decodedHist.days).toEqual(days);
    expect(decodedHist.reasons).toEqual(rowR);
    for (let i = 0; i < days.length; i++) {
      if (rowR[i] === 0) expect(decodedHist.quantiles[i]).toBe(rowQ[i]);
      const want = series.rows[i]!.historical;
      if (want === null) expect(decodedHist.reasons[i]).not.toBe(0);
      else
        expect(Math.abs(decodedHist.quantiles[i]! - want)).toBeLessThanOrEqual(
          1e-10 * Math.abs(want),
        );
    }

    const rowEq = new Float64Array(days.length);
    const rowEr = new Uint8Array(days.length);
    expect(
      engine.call("forecast_gaussian_ewma", [
        days,
        returns,
        present,
        0.99,
        0.0,
        0.94,
        20,
        rowEq,
        rowEr,
      ]),
    ).toBe(0);
    expect(decodedEwma.days).toEqual(days);
    expect(decodedEwma.reasons).toEqual(rowEr);
    for (let i = 0; i < days.length; i++) {
      if (rowEr[i] === 0) expect(decodedEwma.quantiles[i]).toBe(rowEq[i]);
      const want = series.rows[i]!.ewma;
      if (want === null) expect(decodedEwma.reasons[i]).not.toBe(0);
      else
        expect(Math.abs(decodedEwma.quantiles[i]! - want)).toBeLessThanOrEqual(
          1e-10 * Math.abs(want),
        );
    }
  });

  test("columnar Wasm exports match row-based exports and keep memory flat across repeated runs", () => {
    const n = 10_000;
    const days = Int32Array.from({ length: n }, (_, i) => 10_000 + i);
    const returns = Float64Array.from({ length: n }, (_, i) =>
      i % 50 === 0 ? NaN : Math.sin(i * 0.13) * 0.025,
    );
    const present = Uint8Array.from({ length: n }, (_, i) => (i % 50 === 0 ? 0 : 1));

    const fresh = startEngine();
    const qRow = new Float64Array(n);
    const rRow = new Uint8Array(n);
    const qCol = new Float64Array(n);
    const rCol = new Uint8Array(n);

    expect(fresh.call("forecast_historical", [days, returns, present, 0.99, 250, qRow, rRow])).toBe(
      0,
    );
    expect(
      fresh.call("forecast_historical_columnar", [days, returns, present, 0.99, 250, qCol, rCol]),
    ).toBe(0);
    expect(rCol).toEqual(rRow);
    for (let i = 0; i < n; i++) {
      if (rRow[i] === 0) expect(qCol[i]).toBe(qRow[i]);
    }

    const memAfterFirst = fresh.memoryBytes();
    for (let k = 0; k < 10; k++) {
      expect(
        fresh.call("forecast_historical_columnar", [days, returns, present, 0.99, 250, qCol, rCol]),
      ).toBe(0);
    }
    expect(fresh.memoryBytes()).toBe(memAfterFirst);
    expect(memAfterFirst).toBeLessThan(8 * 1024 * 1024);
  });
});

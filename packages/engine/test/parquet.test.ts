// Writes the Parquet datasets of docs/DATASETS.md in Wasm and reads them back with DuckDB, which
// shares no code with the writer. The rows it returns must equal the JSON of the rows that went in.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { afterAll, describe, expect, test } from "vite-plus/test";

type Column = Uint8Array | Int32Array | Uint32Array | Float64Array;
type Argument = number | Column;
type Status = (...args: number[]) => number;

const module = await WebAssembly.compile(
  await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm"))),
);

const start = () => {
  const engine = new WebAssembly.Instance(module).exports as {
    memory: WebAssembly.Memory;
    __wasm_call_ctors(): void;
    blood_alloc(size: number, align: number): number;
    blood_free(pointer: number, size: number): void;
    [name: string]: unknown;
  };
  engine.__wasm_call_ctors();

  /** Copies every column in, calls the export, and copies the columns back out. */
  const call = (name: string, args: Argument[]) => {
    const columns = args
      .filter((arg) => typeof arg !== "number")
      .map((column) => {
        const size = Math.max(column.byteLength, 1);
        return { column, size, pointer: engine.blood_alloc(size, 16) >>> 0 };
      });
    const bytes = (pointer: number, length: number) =>
      new Uint8Array(engine.memory.buffer, pointer, length);
    const raw = (column: Column) =>
      new Uint8Array(column.buffer, column.byteOffset, column.byteLength);
    for (const { column, pointer } of columns) bytes(pointer, column.byteLength).set(raw(column));
    let next = 0;
    const status = (engine[name] as Status)(
      ...args.flatMap((arg) =>
        typeof arg === "number" ? [arg] : [columns[next++]!.pointer, arg.length],
      ),
    );
    for (const { column, pointer, size } of columns) {
      raw(column).set(bytes(pointer, column.byteLength));
      engine.blood_free(pointer, size);
    }
    return status;
  };

  /** Calls an export that answers with bytes. */
  const write = (name: string, args: Argument[], offset = 0, limit = WHOLE) => {
    const result = new Uint32Array(2);
    const status = call(name, [...args, offset, limit, result]);
    if (status !== 0) return { status, bytes: new Uint8Array() };
    const [pointer, length] = result as unknown as [number, number];
    const bytes = new Uint8Array(engine.memory.buffer, pointer, length).slice();
    engine.blood_free(pointer, length);
    return { status, bytes };
  };
  return { call, write, memory: () => engine.memory.buffer.byteLength };
};

const WHOLE = 2 ** 32 - 1;
const MIB = 2 ** 20;
const END_OF_FILE = 3;
const ROWS_PER_GROUP = 16_384;
const engine = start();

const DAY = 86_400_000;
const toDate = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const range = <T>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));

const historical = {
  _tag: "historical_simulation",
  confidence: 0.99,
  window: 250,
  interpolation: "linear",
};
const gaussian = { _tag: "gaussian_ewma", confidence: 0.99, mean: 0, decay: 0.94, backcast: 20 };
const header = {
  version: 1,
  run: "run-1",
  portfolio: "global-equity",
  policy: 1,
  base_currency: "USD",
  as_of: "2026-12-23",
  engine: "0.0.0+abc",
  models: [historical, gaussian],
};
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

// The rows as their JSON has them, and the columns that the exports take for the same rows.

const REASONS = [
  "missing_quote",
  "stale_quote",
  "missing_adjustment",
  "unexplained_adjustment",
  "missing_fx",
  "stale_fx",
  "nonpositive_start_value",
];
interface Return {
  day: number;
  value: number | null;
  reasons: number;
}
const returnRows = (rows: Return[], portfolio = header.portfolio) =>
  rows.map(({ day, value, reasons }) => ({
    portfolio,
    date: toDate(day),
    value,
    reasons: reasons === 0 ? null : REASONS.filter((_, i) => reasons & (1 << i)).join(","),
  }));
const returnColumns = (rows: Return[], about: object = header): Argument[] => [
  json(about),
  Int32Array.from(rows, ({ day }) => day),
  // What a withheld return holds must never be read, so make it a value that would be refused.
  Float64Array.from(rows, ({ value }) => value ?? NaN),
  Uint8Array.from(rows, ({ reasons }) => reasons),
];

/** Moves like a return, and uses every bit of a double. Every 97th is withheld. */
const syntheticReturns = (n: number, firstDay = 10_000): Return[] =>
  range(n, (i) =>
    i % 97 === 50
      ? { day: firstDay + i, value: null, reasons: 1 + (i % 127) }
      : { day: firstDay + i, value: Math.sin(i * i) / 37, reasons: 0 },
  );

/** The outputs of both models for some returns, one after the other. */
const forecastColumns = (rows: Return[], run = engine): Argument[] => {
  const n = rows.length;
  const [, days, values, reasons] = returnColumns(rows) as [Column, Column, Column, Column];
  const present = Uint8Array.from(reasons, (set) => (set === 0 ? 1 : 0));
  const quantiles = [new Float64Array(n), new Float64Array(n)] as const;
  const missing = [new Uint8Array(n), new Uint8Array(n)] as const;
  const series = [days, values, present];
  expect(
    run.call("forecast_historical", [...series, 0.99, 250, quantiles[0], missing[0]]) +
      run.call("forecast_gaussian_ewma", [
        ...series,
        ...[0.99, 0, 0.94, 20],
        quantiles[1],
        missing[1],
      ]),
  ).toBe(0);
  return [
    json(header),
    days,
    Float64Array.from([...quantiles[0], ...quantiles[1]]),
    Uint8Array.from([...missing[0], ...missing[1]]),
  ];
};
const MODELS = ["historical_simulation", "gaussian_ewma"];
const forecastRows = ([, days, quantiles, reasons]: Argument[]) => {
  const n = (days as Column).length;
  return range(2 * n, (row) => {
    const i = row % n;
    const reason = (reasons as Column)[row]!;
    return {
      portfolio: header.portfolio,
      model: MODELS[Math.floor(row / n)],
      origin: toDate((days as Column)[i]!),
      target: i + 1 < n ? toDate((days as Column)[i + 1]!) : null,
      quantile: reason === 0 ? (quantiles as Column)[row]! : null,
      reason: [null, "insufficient_history", "zero_volatility"][reason],
    };
  });
};

const directory = await mkdtemp(join(tmpdir(), "bloodstone-parquet-"));
const duckdb = await DuckDBInstance.create(":memory:", {
  threads: "1",
  memory_limit: "512MB",
  autoinstall_known_extensions: "false",
});
const connection = await duckdb.connect();
afterAll(async () => {
  connection.closeSync();
  duckdb.closeSync();
  await rm(directory, { recursive: true });
});

let files = 0;
/** Puts a file on the disk. The answer queries it, with `$` for its path. */
const save = async (bytes: Uint8Array) => {
  const path = join(directory, `${files++}.parquet`);
  await writeFile(path, bytes);
  return async (query: string) =>
    (await connection.runAndReadAll(query.replace("$", `'${path}'`))).getRowObjectsJson();
};
const written = (name: string, args: Argument[]) => {
  const { status, bytes } = engine.write(name, args);
  expect(status).toBe(0);
  return bytes;
};
const readBack = async (name: string, args: Argument[]) =>
  (await save(written(name, args)))("select * from read_parquet($)");

/** The rows as JSON text and back, so that both sides of a comparison are what JSON can say. */
const asJson = (rows: unknown) => JSON.parse(JSON.stringify(rows)) as unknown;

/** `actual` can hold a million values, for which a comparison of texts is much faster. */
const expectSameRows = (actual: unknown[], rows: unknown[]) => {
  expect(actual).toHaveLength(rows.length);
  if (JSON.stringify(actual) !== JSON.stringify(rows)) expect(actual).toEqual(asJson(rows));
};

describe("returns", () => {
  test("ordinary rows, with every reason and the limits of dates and numbers", async () => {
    const values = [0.1, -0.021, 0, 5e-324, -1.7976931348623157e308, 1 / 3, 2 ** -1022];
    const rows: Return[] = [
      ...values.map((value, i) => ({ day: -719_162 + i, value, reasons: 0 })),
      ...range(127, (i) => ({ day: -60 + i, value: null, reasons: i + 1 })),
      { day: 2_932_896, value: 0.25, reasons: 0 },
    ];
    expectSameRows(await readBack("write_returns", returnColumns(rows)), returnRows(rows));
  });

  test("a negative zero keeps its sign, which JSON would lose", async () => {
    const query = await save(
      written("write_returns", returnColumns([{ day: 0, value: -0, reasons: 0 }])),
    );
    expect(await query("select 1 / value as inverse, signbit(value) as sign from $")).toMatchObject(
      [{ sign: true }],
    );
  });

  // Around the bytes of the definition levels, and around the row groups.
  test.each([
    1,
    7,
    8,
    9,
    ROWS_PER_GROUP - 1,
    ROWS_PER_GROUP,
    ROWS_PER_GROUP + 1,
    2 * ROWS_PER_GROUP + 13,
  ])("%i rows", async (n) => {
    const rows = syntheticReturns(n, -5_000);
    const query = await save(written("write_returns", returnColumns(rows)));
    expectSameRows(await query("select * from read_parquet($)"), returnRows(rows));
    const groups = await query(
      "select distinct row_group_id, row_group_num_rows as n from parquet_metadata($) order by 1",
    );
    expect(groups.map((group) => Number(group["n"]))).toEqual(
      range(Math.ceil(n / ROWS_PER_GROUP), (i) => Math.min(ROWS_PER_GROUP, n - i * ROWS_PER_GROUP)),
    );
  });

  test("every return withheld, over two row groups", async () => {
    const rows = range(ROWS_PER_GROUP + 5, (day) => ({ day, value: null, reasons: 1 }));
    const actual = await readBack("write_returns", returnColumns(rows));
    expect(actual.every(({ value }) => value === null)).toBe(true);
    expectSameRows(actual, returnRows(rows));
  });

  test("text beyond ASCII", async () => {
    const portfolio = 'Größe 投資 \u{1f4c8} "\\ \u0001';
    const rows = syntheticReturns(60);
    const query = await save(
      written("write_returns", returnColumns(rows, { ...header, portfolio, run: "é" })),
    );
    expectSameRows(await query("select * from read_parquet($)"), returnRows(rows, portfolio));
    expect(
      await query("select decode(value) as value from parquet_kv_metadata($) order by all"),
    ).toEqual(expect.arrayContaining([{ value: portfolio }, { value: "é" }]));
  });
});

describe("forecasts", () => {
  test("warm-up nulls, a withheld return and a latest origin without a target", async () => {
    const columns = forecastColumns(syntheticReturns(400));
    const rows = forecastRows(columns);
    // The first quantiles need 250 and 20 valid returns, and three of the first 253 are withheld.
    expect(rows.filter(({ reason }) => reason === "insufficient_history")).toHaveLength(252 + 19);
    expect(rows.filter(({ target }) => target === null)).toHaveLength(2);
    expectSameRows(await readBack("write_forecasts", columns), rows);
  });

  test("no quantile at all, for either reason", async () => {
    const flat = range(100, (day) => ({ day, value: 0, reasons: 0 }));
    const columns = forecastColumns(flat);
    const actual = await readBack("write_forecasts", columns);
    expect(new Set(actual.map(({ quantile }) => quantile))).toEqual(new Set([null]));
    expect(new Set(actual.map(({ reason }) => reason))).toEqual(
      new Set(["insufficient_history", "zero_volatility"]),
    );
    expectSameRows(actual, forecastRows(columns));
  });

  test("models that meet inside a row group", async () => {
    const columns = forecastColumns(syntheticReturns(10_000));
    expectSameRows(await readBack("write_forecasts", columns), forecastRows(columns));
  });
});

describe("backtests", () => {
  /** What `backtest_kupiec` says of each model. */
  const summaries = (rows: Return[]) => {
    const n = rows.length;
    const [about, days, quantiles, missing] = forecastColumns(rows) as [
      Uint8Array,
      Int32Array,
      Float64Array,
      Uint8Array,
    ];
    const [, , values, reasons] = returnColumns(rows) as [Column, Column, Column, Column];
    const present = Uint8Array.from(reasons, (set) => (set === 0 ? 1 : 0));
    const counts = new Uint32Array(12);
    const statistics = new Float64Array(8).fill(NaN);
    const bounds = new Int32Array(4).fill(2 ** 31 - 1);
    for (const model of [0, 1]) {
      const [q, r] = [quantiles, missing].map((all) => all.slice(model * n, (model + 1) * n));
      const outputs = [
        counts.subarray(model * 6, model * 6 + 6),
        statistics.subarray(model * 4, model * 4 + 4),
        bounds.subarray(model * 2, model * 2 + 2),
      ];
      const series = [days, values, present, q!, r!, 0.99, 250, new Uint8Array(n)];
      expect(engine.call("backtest_kupiec", [...series, ...outputs])).toBe(0);
    }
    return { columns: [about, counts, statistics, bounds], counts, statistics, bounds };
  };
  const summaryRows = ({ counts, statistics, bounds }: ReturnType<typeof summaries>) =>
    MODELS.map((model, i) => {
      const compared = counts[i * 6]! > 0;
      const known = <T>(value: T) => (compared ? value : null);
      // DuckDB writes a 64-bit integer as text in JSON.
      const [comparisons, exceptions, withheld, history, volatility] = Array.from(
        counts.subarray(i * 6, i * 6 + 5),
        String,
      );
      return {
        portfolio: header.portfolio,
        model,
        comparisons,
        exceptions,
        return_withheld: withheld,
        insufficient_history: history,
        zero_volatility: volatility,
        expected_rate: statistics[i * 4],
        observed_rate: known(statistics[i * 4 + 1]),
        likelihood_ratio: known(statistics[i * 4 + 2]),
        p_value: known(statistics[i * 4 + 3]),
        first: known(compared && toDate(bounds[i * 2]!)),
        last: known(compared && toDate(bounds[i * 2 + 1]!)),
        diagnostic: [null, "no_comparisons", "small_sample"][counts[i * 6 + 5]!],
      };
    });

  test("one row for each model", async () => {
    const result = summaries(syntheticReturns(520));
    const rows = summaryRows(result);
    expect(rows.map(({ diagnostic }) => diagnostic)).toEqual([null, null]);
    expectSameRows(await readBack("write_backtests", result.columns), rows);
  });

  test("a small sample beside no comparisons, whose statistics are null", async () => {
    const result = summaries(syntheticReturns(100));
    const rows = summaryRows(result);
    expect(rows.map(({ diagnostic }) => diagnostic)).toEqual(["no_comparisons", "small_sample"]);
    expect(rows[0]).toMatchObject({ observed_rate: null, p_value: null, first: null, last: null });
    expectSameRows(await readBack("write_backtests", result.columns), rows);
  });
});

test("the exceptions of a backtest follow from the other two files", async () => {
  const returns = syntheticReturns(900);
  const forecasts = forecastColumns(returns);
  const [realized, estimated] = await Promise.all([
    save(written("write_returns", returnColumns(returns))),
    save(written("write_forecasts", forecasts)),
  ]);
  await realized("create table realized as from read_parquet($)");
  await estimated("create table estimated as from read_parquet($)");
  // As docs/DATASETS.md gives it.
  const rows = await connection.runAndReadAll(`
    select model, count(*) as comparisons, count(*) filter (value < quantile) as exceptions
    from realized join estimated on date = target
    where value is not null and quantile is not null
    group by model order by model desc`);
  const byHand = MODELS.map((model) => {
    const of = forecastRows(forecasts).filter((row) => row.model === model);
    const pairs = returns.slice(1).flatMap(({ value }, i) => {
      const quantile = of[i]!.quantile;
      return value === null || quantile === null ? [] : [value < quantile];
    });
    return {
      model,
      comparisons: String(pairs.length),
      exceptions: String(pairs.filter(Boolean).length),
    };
  });
  expect(rows.getRowObjectsJson()).toEqual(byHand);
});

// The columns of docs/DATASETS.md: name, physical type, converted and logical type, and
// whether it can be null.
const TEXT = ["BYTE_ARRAY", "UTF8", "StringType()"] as const;
const DATE = ["INT32", "DATE", "DateType()"] as const;
const schemas = {
  write_returns: [
    ["portfolio", ...TEXT, "REQUIRED"],
    ["date", ...DATE, "REQUIRED"],
    ["value", "DOUBLE", null, null, "OPTIONAL"],
    ["reasons", ...TEXT, "OPTIONAL"],
  ],
  write_forecasts: [
    ["portfolio", ...TEXT, "REQUIRED"],
    ["model", ...TEXT, "REQUIRED"],
    ["origin", ...DATE, "REQUIRED"],
    ["target", ...DATE, "OPTIONAL"],
    ["quantile", "DOUBLE", null, null, "OPTIONAL"],
    ["reason", ...TEXT, "OPTIONAL"],
  ],
  write_backtests: [
    ["portfolio", ...TEXT, "REQUIRED"],
    ["model", ...TEXT, "REQUIRED"],
    ["comparisons", "INT64", null, null, "REQUIRED"],
    ["exceptions", "INT64", null, null, "REQUIRED"],
    ["return_withheld", "INT64", null, null, "REQUIRED"],
    ["insufficient_history", "INT64", null, null, "REQUIRED"],
    ["zero_volatility", "INT64", null, null, "REQUIRED"],
    ["expected_rate", "DOUBLE", null, null, "REQUIRED"],
    ["observed_rate", "DOUBLE", null, null, "OPTIONAL"],
    ["likelihood_ratio", "DOUBLE", null, null, "OPTIONAL"],
    ["p_value", "DOUBLE", null, null, "OPTIONAL"],
    ["first", ...DATE, "OPTIONAL"],
    ["last", ...DATE, "OPTIONAL"],
    ["diagnostic", ...TEXT, "OPTIONAL"],
  ],
};
type Export = keyof typeof schemas;
const none: Record<Export, Argument[]> = {
  write_returns: returnColumns([], { ...header, models: [] }),
  write_forecasts: [json(header), new Int32Array(), new Float64Array(), new Uint8Array()],
  write_backtests: [
    json({ ...header, models: [] }),
    new Uint32Array(),
    new Float64Array(),
    new Int32Array(),
  ],
};

test.each(Object.keys(schemas) as Export[])(
  "%s: an empty file has the schema and the metadata",
  async (name) => {
    const query = await save(written(name, none[name]));
    expect(await query("select * from read_parquet($)")).toEqual([]);
    const columns = await query(
      "select name, type, converted_type, logical_type, repetition_type from parquet_schema($)",
    );
    expect(columns.slice(1).map((column) => Object.values(column))).toEqual(schemas[name]);

    const metadata = await query(
      "select decode(key) as k, decode(value) as v from parquet_kv_metadata($)",
    );
    const { version, run, portfolio, policy, base_currency, as_of } = header;
    const models = name === "write_forecasts" ? [historical, gaussian] : [];
    const entries = Object.fromEntries(metadata.map(({ k, v }) => [k, v])) as Record<
      string,
      string
    >;
    const { "bloodstone.models": described, ...rest } = entries;
    expect(described === undefined ? undefined : JSON.parse(described)).toEqual(
      name === "write_returns" ? undefined : models,
    );
    expect(rest).toEqual({
      "bloodstone.version": String(version),
      "bloodstone.run": run,
      "bloodstone.portfolio": portfolio,
      "bloodstone.policy": String(policy),
      "bloodstone.base_currency": base_currency,
      "bloodstone.as_of": as_of,
      "bloodstone.engine": header.engine,
    });
  },
);

test("the footer describes the pages", async () => {
  const n = ROWS_PER_GROUP + 100;
  const bytes = written("write_returns", returnColumns(syntheticReturns(n)));
  const query = await save(bytes);
  const chunks = await query("select * from parquet_metadata($) order by row_group_id, column_id");
  expect(chunks).toHaveLength(8);
  let at = 4;
  for (const [i, chunk] of chunks.entries()) {
    expect(chunk).toMatchObject({
      num_values: String(i < 4 ? ROWS_PER_GROUP : 100),
      compression: "UNCOMPRESSED",
      encodings: i % 4 < 2 ? "PLAIN" : expect.stringMatching(/^(PLAIN, RLE|RLE, PLAIN)$/),
      data_page_offset: String(at),
      total_compressed_size: chunk["total_uncompressed_size"],
      stats_null_count: null,
    });
    at += Number(chunk["total_compressed_size"]);
  }
  // The pages end where the footer starts.
  const end = new DataView(bytes.buffer).getUint32(bytes.length - 8, true);
  expect(at).toBe(bytes.length - 8 - end);
});

describe("refusals", () => {
  const good = syntheticReturns(5);
  const goodForecasts = (): Argument[] => [
    json(header),
    Int32Array.of(1, 2),
    Float64Array.of(-0.1, -0.2, -0.3, -0.4),
    new Uint8Array(4),
  ];
  const goodBacktests = (): Argument[] => [
    json(header),
    Uint32Array.of(300, 3, 0, 0, 0, 0, 300, 3, 0, 0, 0, 0),
    Float64Array.of(0.01, 0.01, 0, 1, 0.01, 0.01, 0, 1),
    Int32Array.of(1, 300, 1, 300),
  ];
  const changed = (rows: Argument[], at: number, value: Argument) => rows.with(at, value);
  const text = (value: string) => new TextEncoder().encode(value);

  test.each<[string, number, Export, Argument[]]>([
    ["a header that is not JSON", 4, "write_returns", changed(returnColumns(good), 0, text("{"))],
    ["no header", 4, "write_returns", changed(returnColumns(good), 0, new Uint8Array())],
    [
      "a header that is not UTF-8",
      4,
      "write_returns",
      changed(returnColumns(good), 0, Uint8Array.of(0x7b, 0x22, 0xff, 0x22)),
    ],
    ["another version", 4, "write_returns", returnColumns(good, { ...header, version: 2 })],
    [
      "an empty portfolio",
      4,
      "write_forecasts",
      changed(goodForecasts(), 0, json({ ...header, portfolio: "" })),
    ],
    [
      "an impossible cutoff",
      4,
      "write_backtests",
      changed(goodBacktests(), 0, json({ ...header, as_of: "2026-02-30" })),
    ],
    [
      "fewer returns than days",
      5,
      "write_returns",
      changed(returnColumns(good), 2, new Float64Array(4)),
    ],
    [
      "fewer reasons than days",
      5,
      "write_returns",
      changed(returnColumns(good), 3, new Uint8Array(4)),
    ],
    [
      "the rows of one model for two",
      5,
      "write_forecasts",
      changed(goodForecasts(), 2, new Float64Array(2)),
    ],
    [
      "the counts of one model for two",
      5,
      "write_backtests",
      changed(goodBacktests(), 1, new Uint32Array(6)),
    ],
    [
      "an unknown return reason",
      6,
      "write_returns",
      returnColumns([{ day: 1, value: null, reasons: 128 }]),
    ],
    [
      "an unknown forecast reason",
      6,
      "write_forecasts",
      changed(goodForecasts(), 3, Uint8Array.of(0, 0, 3, 0)),
    ],
    [
      "an unknown diagnostic",
      6,
      "write_backtests",
      changed(goodBacktests(), 1, new Uint32Array(12).fill(3)),
    ],
    [
      "two models of one kind",
      7,
      "write_forecasts",
      changed(goodForecasts(), 0, json({ ...header, models: [gaussian, gaussian] })),
    ],
    ["a repeated date", 8, "write_returns", returnColumns([good[0]!, good[0]!])],
    ["dates in reverse", 8, "write_forecasts", changed(goodForecasts(), 1, Int32Array.of(2, 1))],
    [
      "a date before year 1",
      9,
      "write_returns",
      returnColumns([{ day: -719_163, value: 0, reasons: 0 }]),
    ],
    [
      "the largest day",
      9,
      "write_forecasts",
      changed(goodForecasts(), 1, Int32Array.of(1, 2 ** 31 - 1)),
    ],
    [
      "the smallest day",
      9,
      "write_returns",
      returnColumns([{ day: -(2 ** 31), value: 0, reasons: 0 }]),
    ],
    [
      "a return that is not a number",
      10,
      "write_returns",
      returnColumns([{ day: 1, value: NaN, reasons: 0 }]),
    ],
    [
      "an infinite quantile",
      10,
      "write_forecasts",
      changed(goodForecasts(), 2, Float64Array.of(0, 0, 0, Infinity)),
    ],
    [
      "an infinite ratio",
      10,
      "write_backtests",
      changed(goodBacktests(), 2, new Float64Array(8).fill(Infinity)),
    ],
  ])("%s has status %i", (_, status, name, args) => {
    expect(engine.write(name, args)).toMatchObject({ status, bytes: { length: 0 } });
  });

  test("a file too large for the format is refused before it is written", () => {
    const small = start();
    const rows = syntheticReturns(ROWS_PER_GROUP);
    // One page would hold this name 16,384 times, which is over 2 GiB.
    const about = { ...header, portfolio: "x".repeat(132_000) };
    expect(small.write("write_returns", returnColumns(rows, about)).status).toBe(11);
    expect(small.memory()).toBeLessThan(4 * MIB);
  });

  test("a wrong result slot is refused", () => {
    expect(
      engine.call("write_returns", [...returnColumns(good), 0, WHOLE, new Uint32Array(1)]),
    ).toBe(1);
  });

  test("a refusal leaves nothing behind", () => {
    const small = start();
    const rows = syntheticReturns(20_000);
    const bad = returnColumns([...rows.slice(0, -1), rows[0]!]);
    small.write("write_returns", returnColumns(rows));
    small.write("write_returns", bad);
    const before = small.memory();
    for (let i = 0; i < 20; i++) {
      expect(small.write("write_returns", bad).status).toBe(8);
      expect(small.write("write_returns", returnColumns(rows)).status).toBe(0);
    }
    expect(small.memory()).toBe(before);
  });
});

/** Takes a file in parts, as a host does. */
const inParts = (run: ReturnType<typeof start>, name: Export, args: Argument[], limit: number) => {
  const parts: Uint8Array[] = [];
  for (let offset = 0; ; offset += limit) {
    const { status, bytes } = run.write(name, args, offset, limit);
    if (status === END_OF_FILE) return Buffer.concat(parts);
    expect(status).toBe(0);
    parts.push(bytes);
  }
};

describe("parts and memory", () => {
  test("parts add up to the file, whatever their size", () => {
    const args = returnColumns(syntheticReturns(ROWS_PER_GROUP + 50));
    const whole = written("write_returns", args);
    // The last two end exactly with the file, and one byte before its end.
    for (const limit of [100_000, 65_536, whole.length, whole.length - 1]) {
      expect(inParts(engine, "write_returns", args, limit).equals(whole)).toBe(true);
    }
    expect(engine.write("write_returns", args, whole.length).status).toBe(END_OF_FILE);
    expect(engine.write("write_returns", args, 0, 0).status).toBe(END_OF_FILE);
  });

  // From 15 entries on, the footer writes the length of a list in another way.
  test("a file of 16 row groups, taken in parts", async () => {
    const rows = syntheticReturns(15 * ROWS_PER_GROUP + 1, 0);
    const query = await save(inParts(engine, "write_returns", returnColumns(rows), MIB));
    expect(
      await query("select count(distinct row_group_id) as n from parquet_metadata($)"),
    ).toEqual([{ n: "16" }]);
    expectSameRows(await query("select * from read_parquet($)"), returnRows(rows));
  });

  // The linear memory never shrinks, so its size after a call is its peak. The bounds are the
  // figures of docs/DATASETS.md, in MiB.
  test.each<[Export, number, number, number]>([
    ["write_returns", 10_000, WHOLE, 2],
    ["write_forecasts", 2_500, WHOLE, 2],
    ["write_forecasts", 10_000, WHOLE, 4],
    ["write_forecasts", 150_000, WHOLE, 40],
    ["write_forecasts", 150_000, MIB, 24],
  ])("%s for %i dates, at most %i bytes at a time, within %i MiB", (name, n, limit, bound) => {
    const rows = syntheticReturns(n, 0);
    const args = name === "write_returns" ? returnColumns(rows) : forecastColumns(rows);
    const run = start();
    inParts(run, name, args, limit);
    expect(run.memory()).toBeLessThanOrEqual(bound * MIB);
  });
});

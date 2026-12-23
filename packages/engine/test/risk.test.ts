import { readFile } from "node:fs/promises";
import { expect, test } from "vite-plus/test";

type Column = Uint8Array | Int32Array | Uint32Array | Float64Array;
type Status = (...args: number[]) => number;

const { instance } = await WebAssembly.instantiate(
  await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm"))),
);
const engine = instance.exports as {
  memory: WebAssembly.Memory;
  __wasm_call_ctors(): void;
  blood_alloc(size: number, align: number): number;
  blood_free(pointer: number, size: number): void;
  forecast_historical: Status;
  forecast_gaussian_ewma: Status;
  backtest_kupiec: Status;
};
engine.__wasm_call_ctors();

/** Copies every column in, calls the export, and copies the columns back out. */
const call = (run: Status, args: (number | Column)[]) => {
  const columns = args
    .filter((arg) => typeof arg !== "number")
    .map((column) => ({
      column,
      // An empty column still needs a pointer that is not null.
      size: Math.max(column.byteLength, 1),
      pointer: engine.blood_alloc(Math.max(column.byteLength, 1), 16) >>> 0,
    }));
  const bytes = (pointer: number, length: number) =>
    new Uint8Array(engine.memory.buffer, pointer, length);
  for (const { column, pointer } of columns) {
    expect(pointer).not.toBe(0);
    bytes(pointer, column.byteLength).set(new Uint8Array(column.buffer));
  }
  let next = 0;
  const status = run(
    ...args.flatMap((arg) =>
      typeof arg === "number" ? [arg] : [columns[next++]!.pointer, arg.length],
    ),
  );
  for (const { column, pointer, size } of columns) {
    new Uint8Array(column.buffer).set(bytes(pointer, column.byteLength));
    engine.blood_free(pointer, size);
  }
  return status;
};

type Returns = (number | null)[];
type Model =
  | { type: "historical"; confidence: number; window: number }
  | {
      type: "gaussian_ewma";
      confidence: number;
      mean: number;
      decay: number;
      backcast: number;
    };

const DAY = 86_400_000;
const toDay = (date: string) => Date.parse(date) / DAY;
const toDate = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const consecutive = (n: number) => Array.from({ length: n }, (_, i) => 19_000 + i);

const series = (days: number[], returns: Returns) => [
  Int32Array.from(days),
  // A withheld value must never be read, so make it one that would be refused.
  Float64Array.from(returns, (value) => value ?? NaN),
  Uint8Array.from(returns, (value) => (value === null ? 0 : 1)),
];

const forecast = (model: Model, days: number[], returns: Returns) => {
  const thresholds = new Float64Array(returns.length);
  const reasons = new Uint8Array(returns.length);
  const status =
    model.type === "historical"
      ? call(engine.forecast_historical, [
          ...series(days, returns),
          model.confidence,
          model.window,
          thresholds,
          reasons,
        ])
      : call(engine.forecast_gaussian_ewma, [
          ...series(days, returns),
          model.confidence,
          model.mean,
          model.decay,
          model.backcast,
          thresholds,
          reasons,
        ]);
  return { status, thresholds, reasons };
};

const OUTCOMES = ["within", "exception", "withheld", "insufficient_history", "zero_volatility"];
const DIAGNOSTICS = [null, "no_comparisons", "small_sample"];

const backtest = (
  confidence: number,
  days: number[],
  returns: Returns,
  thresholds: Float64Array,
  reasons: Uint8Array,
) => {
  const outcomes = new Uint8Array(returns.length);
  const counts = new Uint32Array(6);
  const statistics = new Float64Array(4).fill(NaN);
  const bounds = new Int32Array(2);
  const status = call(engine.backtest_kupiec, [
    ...series(days, returns),
    thresholds,
    reasons,
    confidence,
    250,
    outcomes,
    counts,
    statistics,
    bounds,
  ]);
  expect(status).toBe(0);
  const known = (value: number) => (Number.isNaN(value) ? null : value);
  return {
    outcomes: Array.from(outcomes, (code) => OUTCOMES[code]),
    comparisons: counts[0]!,
    exceptions: counts[1]!,
    excluded: {
      return_withheld: counts[2]!,
      insufficient_history: counts[3]!,
      zero_volatility: counts[4]!,
    },
    diagnostic: DIAGNOSTICS[counts[5]!] as string | null,
    expectedRate: statistics[0]!,
    observedRate: known(statistics[1]!),
    likelihoodRatio: known(statistics[2]!),
    pValue: known(statistics[3]!),
    first: toDate(bounds[0]!),
    last: toDate(bounds[1]!),
  };
};

interface Kupiec {
  comparisons: number;
  exceptions: number;
  expectedRate: number;
  observedRate: number | null;
  likelihoodRatio: number | null;
  pValue: number | null;
  diagnostic: string | null;
}
type ModelId = "historical" | "ewma";

const read = async <T>(name: string): Promise<T> =>
  JSON.parse(
    await readFile(new URL(`../../../fixtures/financial/${name}`, import.meta.url), "utf8"),
  ) as T;
const policy = await read<{ models: (Model & { id: ModelId })[] }>("policy.json");
const risk = await read<{
  forecasts: {
    id: string;
    model: Model;
    returns: Returns;
    thresholds: Returns;
    exceptions: (boolean | null)[];
    excluded: Record<string, number>;
  }[];
  kupiec: (Kupiec & { id: string; confidence: number })[];
}>("risk.json");
const dated = await read<{
  rows: ({ date: string; return: number | null } & Record<ModelId, number | null>)[];
  backtests: Record<
    ModelId,
    Kupiec & { excluded: Record<string, number>; first: string; last: string }
  >;
}>("series.json");
const tailLib = await read<{
  dates: string[];
  series: ({ ewmaMean: number; returns: number[] } & Record<
    ModelId,
    { thresholds: Returns; kupiec: Kupiec }
  >)[];
}>("tail-lib.json");
const oracles = await read<{
  historical: { id: string; model: Model; returns: Returns; thresholds: Returns; kupiec: Kupiec }[];
  gaussianEwma: {
    id: string;
    model: Model;
    returns: Returns;
    thresholds: Returns;
    kupiec: Kupiec;
  }[];
  kupiec: (Kupiec & { id: string; confidence: number })[];
}>("oracles.json");

const near = (got: number | null, want: number | null, tolerance: number) => {
  if (got === null || want === null) return expect(got).toBe(want);
  expect(Math.abs(got - want)).toBeLessThanOrEqual(tolerance);
};

const expectThresholds = (got: ReturnType<typeof forecast>, want: Returns) => {
  expect(got.status).toBe(0);
  expect(Array.from(got.reasons, (reason) => reason !== 0)).toEqual(
    want.map((value) => value === null),
  );
  want.forEach((value, i) => {
    if (value !== null) near(got.thresholds[i]!, value, 1e-10 * Math.abs(value));
  });
};

const expectKupiec = (got: Kupiec, want: Kupiec) => {
  expect(got.comparisons).toBe(want.comparisons);
  expect(got.exceptions).toBe(want.exceptions);
  expect(got.diagnostic).toBe(want.diagnostic);
  near(got.expectedRate, want.expectedRate, 1e-15);
  near(got.observedRate, want.observedRate, 1e-15);
  near(got.likelihoodRatio, want.likelihoodRatio, 1e-10);
  near(got.pValue, want.pValue, want.likelihoodRatio === 0 ? 1e-5 : 1e-10);
};

test.each(risk.forecasts)("$id", ({ model, returns, thresholds, exceptions, excluded }) => {
  const days = consecutive(returns.length);
  const got = forecast(model, days, returns);
  expectThresholds(got, thresholds);
  const result = backtest(model.confidence, days, returns, got.thresholds, got.reasons);
  expect(
    result.outcomes.map((o) => (o === "exception" ? true : o === "within" ? false : null)),
  ).toEqual(exceptions);
  expect(result.excluded).toEqual(excluded);
});

test.each(risk.kupiec)("Kupiec: $id", (want) => {
  // The first date has no prior threshold, so it adds no comparison.
  const returns = [
    0,
    ...Array.from({ length: want.comparisons }, (_, i) => -(i < want.exceptions)),
  ];
  const n = returns.length;
  const got = backtest(
    want.confidence,
    consecutive(n),
    returns,
    new Float64Array(n).fill(-0.5),
    new Uint8Array(n),
  );
  expectKupiec(got, want);
});

test.each(policy.models)("the dated series with the $id model", ({ id, ...model }) => {
  const days = dated.rows.map((row) => toDay(row.date));
  const returns = dated.rows.map((row) => row.return);
  const got = forecast(model, days, returns);
  expectThresholds(
    got,
    dated.rows.map((row) => row[id]),
  );
  const { excluded, first, last, ...kupiec } = dated.backtests[id];
  const result = backtest(model.confidence, days, returns, got.thresholds, got.reasons);
  expectKupiec(result, kupiec);
  expect(result).toMatchObject({ excluded, first, last });

  // Later returns never change an earlier forecast.
  for (const length of [1, 20, 250, 251, 300]) {
    const prefix = forecast(model, days.slice(0, length), returns.slice(0, length));
    expect(prefix.thresholds).toEqual(got.thresholds.slice(0, length));
    expect(prefix.reasons).toEqual(got.reasons.slice(0, length));
  }
});

test.each([0, 1])("tail-lib series %i", (index) => {
  const { returns, ewmaMean, ...expected } = tailLib.series[index]!;
  const days = tailLib.dates.map(toDay);
  for (const { id, ...model } of policy.models) {
    const got = forecast(
      model.type === "gaussian_ewma" ? { ...model, mean: ewmaMean } : model,
      days,
      returns,
    );
    expectThresholds(got, expected[id].thresholds);
    expectKupiec(
      backtest(model.confidence, days, returns, got.thresholds, got.reasons),
      expected[id].kupiec,
    );
  }
});

const expectKupiecStrict = (got: Kupiec, want: Kupiec) => {
  expect(got.comparisons).toBe(want.comparisons);
  expect(got.exceptions).toBe(want.exceptions);
  expect(got.diagnostic).toBe(want.diagnostic);
  near(got.expectedRate, want.expectedRate, 1e-15);
  near(got.observedRate, want.observedRate, 1e-15);
  if (want.likelihoodRatio === null) expect(got.likelihoodRatio).toBeNull();
  else
    near(
      got.likelihoodRatio,
      want.likelihoodRatio,
      1e-12 * Math.max(1, Math.abs(want.likelihoodRatio)),
    );
  if (want.pValue === null) expect(got.pValue).toBeNull();
  else {
    const tol =
      want.pValue === 0
        ? 0
        : Math.max(1e-12 * Math.abs(want.pValue), want.pValue > 1e-3 ? 1e-13 : 0);
    near(got.pValue, want.pValue, tol);
  }
};

test.each(oracles.historical)(
  "oracle historical: $id",
  ({ model, returns, thresholds, kupiec }) => {
    const days = consecutive(returns.length);
    const got = forecast(model, days, returns);
    expectThresholds(got, thresholds);
    expectKupiecStrict(
      backtest(model.confidence, days, returns, got.thresholds, got.reasons),
      kupiec,
    );
  },
);

test.each(oracles.gaussianEwma)(
  "oracle gaussian EWMA (arch): $id",
  ({ model, returns, thresholds, kupiec }) => {
    const days = consecutive(returns.length);
    const got = forecast(model, days, returns);
    expectThresholds(got, thresholds);
    expectKupiecStrict(
      backtest(model.confidence, days, returns, got.thresholds, got.reasons),
      kupiec,
    );
  },
);

test.each(oracles.kupiec.filter((c) => c.comparisons <= 10_000))("oracle Kupiec: $id", (want) => {
  const returns = [
    0,
    ...Array.from({ length: want.comparisons }, (_, i) => -(i < want.exceptions)),
  ];
  const n = returns.length;
  const got = backtest(
    want.confidence,
    consecutive(n),
    returns,
    new Float64Array(n).fill(-0.5),
    new Uint8Array(n),
  );
  expectKupiecStrict(got, want);
});

test("bad input returns a code instead of trapping", () => {
  const model = { type: "historical", confidence: 0.99, window: 2 } as const;
  const [days, returns] = [consecutive(2), [0.01, 0.02]];
  expect(forecast({ ...model, confidence: 1 }, days, returns).status).toBe(3);
  expect(forecast({ ...model, window: 0 }, days, returns).status).toBe(4);
  expect(forecast(model, [2, 1], returns).status).toBe(8);
  expect(forecast(model, days, [0.01, Infinity]).status).toBe(9);
  expect(
    forecast(
      { type: "gaussian_ewma", confidence: 0.99, mean: 0, decay: 0.94, backcast: 1 },
      [19_000],
      [1e200],
    ).status,
  ).toBe(11);
  expect(forecast(model, [1], returns).status).toBe(1);
  // The instance still works afterwards, and an empty series is not an error.
  expect(forecast(model, days, returns).status).toBe(0);
  expect(forecast(model, [], []).status).toBe(0);
});

import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { Effect, Exit } from "effect";
import { rolldown } from "rolldown";
import { expect, test } from "vite-plus/test";
import * as generated from "../src/generated.ts";
import {
  CanonicalRows,
  fromJson,
  Job,
  JobResult,
  NormalizationReport,
  NormalizationRequest,
  PlanRequest,
  PlanResult,
  ReturnsRequest,
  ReturnsResult,
  toJson,
} from "../src/index.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const contracts = (args: string[], input = "") => {
  const { status, stdout, stderr } = spawnSync(here("../dist/contracts"), args, {
    encoding: "utf8",
    input,
  });
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return stdout;
};

const schemas = {
  job: Job,
  job_result: JobResult,
  normalization_request: NormalizationRequest,
  normalization_report: NormalizationReport,
  canonical_rows: CanonicalRows,
  plan_request: PlanRequest,
  plan_result: PlanResult,
  returns_request: ReturnsRequest,
  returns_result: ReturnsResult,
};
type Name = keyof typeof schemas;

/** Each side reads one line of JSON and writes it again. `undefined` means that it refused. */
const throughBlood = (name: Name, text: string) => {
  const answer = contracts(["echo", name], text).trimEnd();
  return answer.startsWith("!") ? undefined : answer;
};
const throughTypeScript = (name: Name, text: string) => {
  const schema = schemas[name] as typeof Job;
  const exit = Effect.runSyncExit(Effect.flatMap(fromJson(schema)(text), toJson(schema)));
  return Exit.isSuccess(exit) ? exit.value : undefined;
};

const security = (quantity: unknown) => ({ _tag: "security", asset: "ALFA", quantity });
const cash = (amount: unknown, currency = "EUR") => ({ _tag: "cash", currency, amount });
const historical = {
  _tag: "historical_simulation",
  confidence: 0.99,
  window: 250,
  interpolation: "linear",
};
const gaussian = {
  _tag: "gaussian_ewma",
  confidence: 0.99,
  mean: -0.0001,
  decay: 0.94,
  backcast: 20,
};
const job = {
  version: 1,
  run: "run-1",
  portfolio: "two-security-week",
  policy: 1,
  base_currency: "USD",
  as_of: "2024-03-11",
  planned_at: "2024-03-12T06:00:00.000Z",
  snapshots: [{ date: "2024-03-04", holdings: [security("10"), cash("500")] }],
  models: [historical, gaussian],
};
const holding = (value: unknown) => ({
  ...job,
  snapshots: [{ date: "2024-03-04", holdings: [value] }],
});
const forecasts = [
  { origin: "2024-03-08", target: "2024-03-11", quantile: { _tag: "value", value: -0.021 } },
  {
    origin: "2024-03-11",
    target: null,
    quantile: { _tag: "missing", reason: "insufficient_history" },
  },
];
const result = {
  version: 1,
  run: "run-1",
  portfolio: "two-security-week",
  engine: "0.0.0+abc",
  finished_at: "2024-03-12T06:00:01.250Z",
  outcome: { _tag: "complete", forecasts: [{ model: gaussian, forecasts }] },
};
const failed = (error: unknown) => ({ ...result, outcome: { _tag: "failed", error } });
const value = (quantile: unknown) => ({
  ...result,
  outcome: {
    _tag: "complete",
    forecasts: [{ model: historical, forecasts: [{ ...forecasts[0], quantile }] }],
  },
});

const calendar = { first: "2024-01-01", last: "2024-12-31", closures: ["2024-03-07"] };
const catalog = {
  assets: [{ asset: "ALFA", market: "SOUTH", currency: "EUR" }],
  markets: [{ market: "SOUTH", calendar }],
};
const pair = { base: "EUR", quote: "USD" };
const fxSeries = { _tag: "fx_rates", ...pair };
const snapshots = [{ date: "2024-03-04", holdings: [security("10"), cash("500")] }];
const planRequest = {
  version: 1,
  policy: 1,
  as_of: "2024-03-11",
  portfolios: [{ portfolio: "week", base_currency: "USD", start: null, snapshots }],
  catalog: { ...catalog, fx: calendar, pairs: [pair] },
};
const plan = {
  version: 1,
  portfolio: "week",
  policy: 1,
  base_currency: "USD",
  start: "2024-03-04",
  as_of: "2024-03-11",
  snapshots,
  ...catalog,
  fx: calendar,
  conversions: [{ currency: "EUR", pair, inverted: false }],
};
const series = [{ _tag: "prices", asset: "ALFA" }, { _tag: "splits", asset: "ALFA" }, fxSeries];
const planResult = {
  version: 1,
  outcome: {
    _tag: "planned",
    series,
    portfolios: [
      { _tag: "planned", plan: { ...plan, fx: null } },
      { _tag: "refused", portfolio: "empty", error: { _tag: "no_snapshot" } },
    ],
  },
};
const quoteRow = { date: "2024-03-04", close: 100, adjusted_close: null };
const returnsRequest = {
  version: 1,
  plans: [plan],
  prices: [{ asset: "ALFA", rows: [quoteRow, { ...quoteRow, adjusted_close: 99.5 }] }],
  splits: [{ asset: "ALFA", rows: [{ date: "2024-03-05", ratio: 1.5 }] }],
  rates: [{ pair, rows: [{ date: "2024-03-04", rate: 1.1 }] }],
};
const withClose = (close: unknown) => ({
  ...returnsRequest,
  prices: [{ asset: "ALFA", rows: [{ ...quoteRow, close }] }],
});
const returnsResult = {
  version: 1,
  outcome: {
    _tag: "valued",
    portfolios: [
      {
        _tag: "valued",
        valuation: {
          portfolio: "week",
          policy: 1,
          base_currency: "USD",
          as_of: "2024-03-11",
          base_date: "2024-03-04",
          returns: [
            {
              start_date: "2024-03-04",
              end_date: "2024-03-05",
              value: { _tag: "value", value: -0.01 },
            },
            {
              start_date: "2024-03-05",
              end_date: "2024-03-06",
              value: { _tag: "withheld", reasons: ["stale_quote"] },
            },
          ],
          coverage: {
            first: "2024-03-05",
            last: "2024-03-05",
            valid: 1,
            withheld: 1,
            reasons: [{ reason: "stale_quote", returns: 1 }],
          },
          series: [
            {
              series: series[0],
              rows: 0,
              first: null,
              last: null,
              on_closed_days: 1,
              carried: 2,
              unexplained: ["2024-03-06"],
              gaps: [{ reason: "stale_quote", dates: 1, first: "2024-03-06", last: "2024-03-06" }],
            },
          ],
        },
      },
      {
        _tag: "refused",
        portfolio: "late",
        error: { _tag: "missing_series", series: series[2] },
      },
    ],
  },
};
const request = {
  version: 1,
  policy: 1,
  provider: "eodhd",
  series: fxSeries,
  as_of: "2024-03-08",
};
const report = (outcome: unknown) => ({ ...request, outcome });
const summary = {
  rows: 4,
  accepted: 1,
  rejected: 2,
  after_cutoff: 1,
  rejected_by_reason: {
    invalid_date: 1,
    missing_close: 0,
    invalid_close: 1,
    invalid_field: 0,
    invalid_ratio: 0,
    duplicate_date: 0,
    conflicting_date: 0,
  },
  rejections: [
    { index: 0, reason: "invalid_date" },
    { index: 2, reason: "invalid_close" },
  ],
};
const canonical = (observations: unknown) => ({ version: 1, provider: "eodhd", observations });
const price = {
  date: "2024-03-04",
  open: null,
  high: 1.7976931348623157e308,
  low: 5e-324,
  close: 100.25,
  adjusted_close: null,
  volume: 0,
};
const priced = (fields: object) =>
  canonical({ _tag: "prices", asset: "ALFA", rows: [{ ...price, ...fields }] });
const without = (record: object, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));

test.each<[string, Name, unknown]>([
  ["a job", "job", job],
  ["a job without snapshots or models", "job", { ...job, snapshots: [], models: [] }],
  ["text outside ASCII", "job", { ...job, run: 'é "\\ \u0001 \u{1f4c8}' }],
  ["a leap day", "job", { ...job, as_of: "2024-02-29" }],
  [
    "the first and last dates",
    "job",
    { ...job, as_of: "0001-01-01", planned_at: "9999-12-31T23:59:59.999Z" },
  ],
  ["a quantity beyond 2^53", "job", holding(security("9007199254740993"))],
  ["the largest quantity", "job", holding(security("9223372036854775807"))],
  ["the smallest quantity", "job", holding(security("-9223372036854775808"))],
  [
    "an amount with more digits than a number holds",
    "job",
    holding(cash("-12345678901234567890.10")),
  ],
  ["the largest integer", "job", { ...job, policy: 4294967295 }],
  ["a result", "job_result", result],
  [
    "the largest and smallest fractions",
    "job_result",
    value({ _tag: "value", value: -1.7976931348623157e308 }),
  ],
  ["a subnormal fraction", "job_result", value({ _tag: "value", value: 5e-324 })],
  ["a tagged error", "job_result", failed({ _tag: "missing_route", asset: "ALFA" })],
  ["a tagged error without fields", "job_result", failed({ _tag: "engine_trap" })],
  ["a request", "normalization_request", request],
  ["a report", "normalization_report", report({ _tag: "accepted", summary })],
  [
    "a report on a document that was not read",
    "normalization_report",
    report({ _tag: "unreadable_document", problem: { _tag: "invalid_json", offset: 12 } }),
  ],
  ["canonical prices", "canonical_rows", priced({})],
  [
    "canonical rates",
    "canonical_rows",
    canonical({ ...fxSeries, rows: [{ date: "2024-03-04", rate: 1.1 }] }),
  ],
  [
    "canonical splits",
    "canonical_rows",
    canonical({ _tag: "splits", asset: "ALFA", rows: [{ date: "2024-03-05", ratio: 0.1 }] }),
  ],
  ["a request for plans", "plan_request", planRequest],
  ["a set of plans", "plan_result", planResult],
  ["a request for returns", "returns_request", returnsRequest],
  ["the largest price", "returns_request", withClose(1.7976931348623157e308)],
  ["a set of returns", "returns_result", returnsResult],
])("%s survives both directions", (_, name, contract) => {
  const fromBlood = throughBlood(name, JSON.stringify(contract));
  expect(fromBlood).toBeDefined();
  const back = throughTypeScript(name, fromBlood!);
  expect(back).toBeDefined();
  expect(JSON.parse(fromBlood!)).toEqual(contract);
  expect(JSON.parse(back!)).toEqual(contract);
  expect(throughBlood(name, back!)).toBe(fromBlood);
});

test.each<[string, Name, unknown]>([
  ["an unknown version", "job", { ...job, version: 2 }],
  ["a missing field", "job", without(job, "as_of")],
  ["a missing list", "job", without(job, "models")],
  ["an unknown field", "job", { ...job, extra: 1 }],
  ["an unknown field in a variant", "job", { ...job, models: [{ ...historical, extra: 1 }] }],
  ["a null where none is allowed", "job", { ...job, run: null }],
  ["empty text", "job", { ...job, run: "" }],
  ["an unknown variant", "job", { ...job, models: [{ ...historical, _tag: "garch" }] }],
  ["a variant without its tag", "job", { ...job, models: [without(historical, "_tag")] }],
  [
    "the fields of another variant",
    "job",
    { ...job, models: [{ ...gaussian, _tag: "historical_simulation" }] },
  ],
  [
    "an unknown plain variant",
    "job",
    { ...job, models: [{ ...historical, interpolation: "cubic" }] },
  ],
  ["an unknown error", "job_result", failed({ _tag: "other" })],
  ["a day that does not exist", "job", { ...job, as_of: "2023-02-29" }],
  ["a month that does not exist", "job", { ...job, as_of: "2024-13-01" }],
  ["the year zero", "job", { ...job, as_of: "0000-01-01" }],
  ["a date with a time", "job", { ...job, as_of: "2024-03-11T00:00:00.000Z" }],
  [
    "an invalid date in a nullable field",
    "job_result",
    {
      ...result,
      outcome: {
        _tag: "complete",
        forecasts: [{ model: gaussian, forecasts: [{ ...forecasts[1], target: "2024-02-30" }] }],
      },
    },
  ],
  ["an instant with an offset", "job", { ...job, planned_at: "2024-03-12T06:00:00.000+01:00" }],
  ["an instant without milliseconds", "job", { ...job, planned_at: "2024-03-12T06:00:00Z" }],
  ["an hour that does not exist", "job", { ...job, planned_at: "2024-03-12T24:00:00.000Z" }],
  ["a leap second", "job", { ...job, planned_at: "2016-12-31T23:59:60.000Z" }],
  ["a quantity past 64 bits", "job", holding(security("9223372036854775808"))],
  ["a negative quantity past 64 bits", "job", holding(security("-9223372036854775809"))],
  ["a quantity written as a number", "job", holding(security(10))],
  ["a fractional quantity", "job", holding(security("1.5"))],
  ["a quantity with a leading zero", "job", holding(security("010"))],
  ["a negative zero quantity", "job", holding(security("-0"))],
  ["an empty quantity", "job", holding(security(""))],
  ["a sign without digits", "job", holding(security("-"))],
  ["an amount with an exponent", "job", holding(cash("1e3"))],
  ["an amount without a whole part", "job", holding(cash(".5"))],
  ["an amount without decimals after the point", "job", holding(cash("1."))],
  ["an amount with a line break", "job", holding(cash("1\n"))],
  ["a lowercase currency", "job", holding(cash("1", "eur"))],
  ["a confidence of one", "job", { ...job, models: [{ ...historical, confidence: 1 }] }],
  ["a window of zero", "job", { ...job, models: [{ ...historical, window: 0 }] }],
  ["a negative window", "job", { ...job, models: [{ ...historical, window: -1 }] }],
  ["an integer past 32 bits", "job", { ...job, policy: 4294967296 }],
  ["a fraction where an integer belongs", "job", { ...job, policy: 1.5 }],
  ["an unknown provider", "normalization_request", { ...request, provider: "other" }],
  [
    "a pair without a quote currency",
    "normalization_request",
    { ...request, series: without(fxSeries, "quote") },
  ],
  [
    "an unknown reason",
    "normalization_report",
    report({
      _tag: "accepted",
      summary: { ...summary, rejections: [{ index: 0, reason: "other" }] },
    }),
  ],
  ["a zero price", "canonical_rows", priced({ close: 0 })],
  ["a zero price in a nullable field", "canonical_rows", priced({ open: 0 })],
  ["a missing close", "canonical_rows", priced({ close: null })],
  ["a negative volume", "canonical_rows", priced({ volume: -1 })],
  ["a price of zero", "returns_request", withClose(0)],
  ["a negative price", "returns_request", withClose(-1)],
  ["a price written as text", "returns_request", withClose("100")],
  ["a price that is missing", "returns_request", withClose(undefined)],
])("%s is refused by both sides", (_, name, contract) => {
  const text = JSON.stringify(contract);
  expect(throughBlood(name, text)).toBeUndefined();
  expect(throughTypeScript(name, text)).toBeUndefined();
});

test.each(["NaN", "Infinity", "-Infinity", "1e999", "null"])(
  "%s is refused by both sides as a number",
  (number) => {
    const text = JSON.stringify(value({ _tag: "value", value: 0.5 })).replace("0.5", number);
    expect(throughBlood("job_result", text)).toBeUndefined();
    expect(throughTypeScript("job_result", text)).toBeUndefined();
  },
);

test.each([NaN, Infinity, -Infinity])("TypeScript does not write %s", (number) => {
  const contract = value({ _tag: "value", value: number }) as unknown as JobResult;
  expect(Exit.isFailure(Effect.runSyncExit(toJson(JobResult)(contract)))).toBe(true);
});

// docs/CONTRACTS.md lists these. A change here is a change to that list.
const text = JSON.stringify(job);
test.each<[string, Name, string, { blood: boolean; typeScript: boolean }]>([
  ["a repeated key", "job", text.replace("{", '{"version":1,'), { blood: false, typeScript: true }],
  [
    "an integer with a fraction part",
    "job",
    text.replace('"policy":1', '"policy":1.0'),
    { blood: false, typeScript: true },
  ],
  [
    "a missing nullable field",
    "job_result",
    JSON.stringify(result).replace('"target":null,', ""),
    { blood: true, typeScript: false },
  ],
])("only one side refuses %s", (_, name, input, accepted) => {
  expect({
    blood: throughBlood(name, input) !== undefined,
    typeScript: throughTypeScript(name, input) !== undefined,
  }).toEqual(accepted);
});

test("Blood replaces half of a surrogate pair, which UTF-8 cannot hold", () => {
  const input = text.replace("run-1", "\\ud800");
  expect(JSON.parse(throughBlood("job", input)!)).toEqual({ ...job, run: "\ufffd" });
  expect(JSON.parse(throughTypeScript("job", input)!)).toEqual({ ...job, run: "\ud800" });
});

test("the committed schemas are the ones Blood generates", async () => {
  // To update them: pnpm --filter @bloodstone/contracts run generate
  expect(await readFile(here("../src/generated.ts"), "utf8")).toBe(contracts(["generate"]));
});

// Asking the compiler takes about two seconds, so only CI does. To run it here, set `CI=true`.
test.runIf(process.env.CI)(
  "every Wire type in the package is generated",
  { timeout: 60_000 },
  () => {
    // The compiler knows each implementation of a trait. It names this one `contracts.Wire_for_Job`.
    const { status, stdout, stderr } = spawnSync(
      here("../../../scripts/blood.sh"),
      ["show", "--callers", "--kind", "impls", "contracts.Wire", "--json"],
      { encoding: "utf8" },
    );
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    const { callers } = JSON.parse(stdout) as { callers: { name: string }[] };
    const prefix = "contracts.Wire_for_";
    const derived = callers.flatMap(({ name }) =>
      name.startsWith(prefix) ? [name.slice(prefix.length)] : [],
    );
    // One that is missing here belongs in `declarations` in blood/main.blood.
    expect(Object.keys(generated).sort()).toEqual(derived.sort());
  },
);

test("the package loads with nothing but the language, without Wasm or a platform", async () => {
  const bundle = await rolldown({
    input: here("../src/index.ts"),
    platform: "neutral",
    resolve: { mainFields: ["module", "main"] },
  });
  const { output } = await bundle.generate({ format: "iife", name: "contracts" });
  const [chunk] = output;
  expect(output).toHaveLength(1);
  expect(chunk.imports).toEqual([]);
  expect(
    chunk.moduleIds.filter(
      (id) => !/[\\/]packages[\\/]contracts[\\/]src[\\/]|[\\/]effect[\\/]/.test(id),
    ),
  ).toEqual([]);

  // A new context has the ECMAScript globals only: no `process`, `fetch` or `caches`.
  const loaded = runInNewContext(
    `delete globalThis.WebAssembly; ${chunk.code}; Object.keys(contracts)`,
  ) as string[];
  expect(loaded).toEqual(expect.arrayContaining(["Job", "JobResult", "fromJson", "toJson"]));
});

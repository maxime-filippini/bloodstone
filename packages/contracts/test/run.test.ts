// The records of a run, through both languages. `contracts.test.ts` covers the rules they share
// with every contract.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Effect, Exit, type Schema } from "effect";
import { expect, test } from "vite-plus/test";
import {
  AttemptOutput,
  fromJson,
  InputManifest,
  LatestRun,
  RunManifest,
  RunPlan,
  RunState,
  toJson,
} from "../src/index.ts";

const schemas = {
  run_plan: RunPlan,
  input_manifest: InputManifest,
  attempt_output: AttemptOutput,
  run_manifest: RunManifest,
  latest_run: LatestRun,
  run_state: RunState,
};
type Name = keyof typeof schemas;

/** One line of JSON in, one line out. `undefined` means that the language refused it. */
const throughBlood = (name: Name, text: string) => {
  const program = fileURLToPath(new URL("../dist/contracts", import.meta.url));
  const { status, stdout } = spawnSync(program, ["echo", name], { encoding: "utf8", input: text });
  expect(status).toBe(0);
  return stdout.startsWith("!") ? undefined : stdout.trimEnd();
};
const throughTypeScript = (name: Name, text: string) => {
  const schema = schemas[name] as unknown as Schema.Codec<unknown, unknown>;
  const exit = Effect.runSyncExit(Effect.flatMap(fromJson(schema)(text), toJson(schema)));
  return Exit.isSuccess(exit) ? exit.value : undefined;
};

const digest = "0123456789abcdef".repeat(4);
const at = "2024-03-12T06:00:00.000Z";
const object = { key: "runs/run-1/plan.json", digest, bytes: 10 };
const series = { provider: "eodhd", kind: "fx", subject: "EUR/USD" };
const failure = { kind: "data", reason: "missing_symbol" };
const output = {
  version: 1,
  attempt: "a-1",
  artifacts: [
    {
      name: "rows.json",
      object,
      media_type: "application/json",
      created_at: at,
      rows: 5,
      first: "2024-03-04",
      last: "2024-03-11",
    },
    {
      name: "report.html",
      object,
      media_type: "text/html",
      created_at: at,
      rows: 0,
      first: null,
      last: null,
    },
  ],
  counts: { rows: 6, accepted: 5, rejected: 1, after_cutoff: 0 },
};
const plan = {
  version: 1,
  run: "run-1",
  sequence: 1,
  trigger: { _tag: "scheduled", at },
  planned_at: at,
  start: "2024-03-04",
  as_of: "2024-03-11",
  catalog_revision: "7",
  policy: 1,
  engine: "0.0.0+abc",
  assets: [{ asset: "ALFA", currency: "EUR", calendar: "SOUTH" }],
  calendars: [
    { name: "SOUTH", start: "2024-01-01", end: "2024-12-31", closures: ["2024-03-07"] },
    { name: "FX", start: "2024-01-01", end: "2024-12-31", closures: [] },
  ],
  fx_calendar: "FX",
  series: [{ series, symbol: "EURUSD.FOREX" }],
  portfolios: [
    {
      job: {
        version: 1,
        run: "run-1",
        portfolio: "mixed",
        policy: 1,
        base_currency: "USD",
        as_of: "2024-03-11",
        planned_at: at,
        snapshots: [],
        models: [],
      },
      series: [series],
    },
  ],
  outputs: [{ step: "compute", name: "forecasts.json" }],
};
const inputs = {
  version: 1,
  run: "run-1",
  as_of: "2024-03-11",
  inputs: [
    {
      series,
      outcome: {
        _tag: "stored",
        document: object,
        media_type: "application/json",
        received_at: at,
      },
    },
    { series, outcome: { _tag: "failed", failure } },
  ],
};
const manifest = {
  version: 1,
  run: "run-1",
  sequence: 1,
  trigger: { _tag: "replay", of: "run-0" },
  start: "2024-03-04",
  as_of: "2024-03-11",
  policy: 1,
  engine: "0.0.0+abc",
  catalog_revision: "7",
  planned_at: at,
  finished_at: at,
  completeness: "partial",
  plan: object,
  inputs: object,
  series: [{ series, outcome: { _tag: "accepted", output } }],
  portfolios: [{ portfolio: "mixed", outcome: { _tag: "failed", step: "compute", failure } }],
};
const latest = {
  version: 1,
  run: "run-1",
  sequence: 4294967295,
  as_of: "2024-03-11",
  manifest: object,
  promoted_at: at,
};
const counts = {
  portfolios: 2,
  failed_portfolios: 1,
  series: 3,
  failed_series: 1,
  rejected_rows: 4,
};
const state = (status: unknown) => ({
  version: 1,
  run: "run-1",
  sequence: 1,
  trigger: { _tag: "manual" },
  created_at: at,
  as_of: null,
  status,
});

test.each<[string, Name, unknown]>([
  ["a plan", "run_plan", plan],
  ["an input manifest", "input_manifest", inputs],
  ["the output of an attempt", "attempt_output", output],
  ["an output without counts", "attempt_output", { ...output, counts: null }],
  ["a run manifest", "run_manifest", manifest],
  ["the latest pointer", "latest_run", latest],
  ["a queued run", "run_state", state({ _tag: "queued" })],
  ["a running run", "run_state", state({ _tag: "running", started_at: at })],
  [
    "a complete run",
    "run_state",
    state({ _tag: "complete", finished_at: at, counts, manifest: object }),
  ],
  ["a failed run", "run_state", state({ _tag: "failed", finished_at: at, failure })],
])("%s survives both directions", (_, name, contract) => {
  const text = JSON.stringify(contract);
  const fromBlood = throughBlood(name, text);
  const fromTypeScript = throughTypeScript(name, text);
  expect(JSON.parse(fromBlood ?? "null")).toEqual(contract);
  expect(JSON.parse(fromTypeScript ?? "null")).toEqual(contract);
});

test.each<[string, Name, unknown]>([
  ...Object.entries({
    run_plan: plan,
    input_manifest: inputs,
    attempt_output: output,
    run_manifest: manifest,
    latest_run: latest,
    run_state: state({ _tag: "queued" }),
  }).map(([name, value]): [string, Name, unknown] => [
    `an unknown version of ${name}`,
    name as Name,
    { ...value, version: 2 },
  ]),
  ["a digest in capitals", "latest_run", withDigest(digest.toUpperCase())],
  ["a short digest", "latest_run", withDigest(digest.slice(1))],
  ["a digest with a line break", "latest_run", withDigest(`${digest.slice(1)}\n`)],
  ...["", "Missing", "1st", "missing symbol", "https://x", "a".repeat(65), "missing\n"].map(
    (reason): [string, Name, unknown] => [
      `the reason ${JSON.stringify(reason).slice(0, 20)}`,
      "run_state",
      state({ _tag: "failed", finished_at: at, failure: { ...failure, reason } }),
    ],
  ),
])("%s is refused by both sides", (_, name, contract) => {
  const text = JSON.stringify(contract);
  expect(throughBlood(name, text)).toBeUndefined();
  expect(throughTypeScript(name, text)).toBeUndefined();
});

function withDigest(value: string) {
  return { ...latest, manifest: { ...object, digest: value } };
}

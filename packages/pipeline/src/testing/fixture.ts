// A synthetic run from request to publication, in the order a Workflow does it. Running it again
// is what a Workflow does after a crash, so every part of it must be safe to repeat.
import type { Failure, RowCounts, RunPlan, SeriesKey } from "@bloodstone/contracts";
import { Effect } from "effect";
import { StepFailed } from "../errors.ts";
import { seriesSubject } from "../keys.ts";
import { publish } from "../publication.ts";
import { type FrozenRun, freeze, type RunRequest, start } from "../runs.ts";
import { acquire, canonicalize, commitInputs, compute, giveUp, perform } from "../steps.ts";

export const engine = "0.0.0+synthetic";
export const stage = "test";
export const defaultCutoff = "2024-03-11";

export const alfa: SeriesKey = { provider: "eodhd", kind: "prices", subject: "ALFA" };
export const beta: SeriesKey = { provider: "eodhd", kind: "prices", subject: "BETA" };
export const eurUsd: SeriesKey = { provider: "eodhd", kind: "fx", subject: "EUR/USD" };

/** Needs both securities and the currency pair. */
export const mixed = "mixed";
/** Needs only BETA, so it survives a failure of the others. */
export const domestic = "domestic";

export const scheduled = (at = "2024-03-12T06:00:00.000Z"): RunRequest => ({
  _tag: "scheduled",
  at,
});
export const manual = (key: string, caller = "operator"): RunRequest => ({
  _tag: "manual",
  caller,
  key,
});
export const replay = (of: string, key: string, caller = "operator"): RunRequest => ({
  _tag: "replay",
  caller,
  key,
  of,
});

export const planFor = (
  { run, sequence, trigger }: Pick<RunPlan, "run" | "sequence" | "trigger">,
  as_of = defaultCutoff,
): RunPlan => {
  const planned_at = "2024-03-12T06:00:00.000Z";
  const portfolio = (name: string, series: ReadonlyArray<SeriesKey>) => ({
    job: {
      version: 1 as const,
      run,
      portfolio: name,
      policy: 1,
      base_currency: "USD",
      as_of,
      planned_at,
      snapshots: [
        {
          date: "2024-03-04",
          holdings: series
            .filter(({ kind }) => kind === "prices")
            .map(({ subject }) => ({ _tag: "security" as const, asset: subject, quantity: "10" })),
        },
      ],
      models: [
        {
          _tag: "historical_simulation" as const,
          confidence: 0.99,
          window: 250,
          interpolation: "linear" as const,
        },
      ],
    },
    series,
  });
  const calendar = (name: string, closures: ReadonlyArray<string> = []) => ({
    name,
    start: "2024-01-01",
    end: "2024-12-31",
    closures,
  });
  return {
    version: 1,
    run,
    sequence,
    trigger,
    planned_at,
    start: "2024-03-04",
    as_of,
    catalog_revision: "1",
    policy: 1,
    engine,
    assets: [
      { asset: "ALFA", currency: "EUR", calendar: "SOUTH" },
      { asset: "BETA", currency: "USD", calendar: "NORTH" },
    ],
    calendars: [calendar("NORTH"), calendar("SOUTH", ["2024-03-07"]), calendar("FX")],
    fx_calendar: "FX",
    series: [
      { series: alfa, symbol: "ALFA.SO" },
      { series: beta, symbol: "BETA.NO" },
      { series: eurUsd, symbol: "EURUSD.FOREX" },
    ],
    portfolios: [portfolio(mixed, [alfa, beta, eurUsd]), portfolio(domestic, [beta])],
    outputs: [
      { step: "canonicalize", name: "rows.json" },
      { step: "compute", name: "forecasts.json" },
      { step: "compute", name: "backtests.json" },
    ],
  };
};

export const counts: RowCounts = { rows: 6, accepted: 5, rejected: 1, after_cutoff: 0 };

/** A file with synthetic contents. The dates are those of the plan. */
export const file = (name: string, text: string, as_of = defaultCutoff) => ({
  name,
  bytes: new TextEncoder().encode(JSON.stringify({ synthetic: text })),
  mediaType: "application/json",
  rows: counts.accepted,
  first: "2024-03-04",
  last: as_of,
});

export interface Scenario {
  readonly request?: RunRequest;
  readonly as_of?: string;
  /** Series that the provider never delivers, by subject. */
  readonly missing?: Readonly<Record<string, Failure>>;
}

export const begin = Effect.fnUntraced(function* (scenario: Scenario = {}) {
  const { state } = yield* start({ stage, request: scenario.request ?? scheduled() });
  return yield* freeze(planFor(state, scenario.as_of));
});

/** Every step before publication. */
export const work = Effect.fnUntraced(function* (frozen: FrozenRun, scenario: Scenario = {}) {
  const { series, portfolios, trigger, as_of } = frozen.value;
  if (trigger._tag !== "replay") {
    for (const { series: key } of series) {
      const failure = scenario.missing?.[key.subject];
      const operation = acquire(key);
      yield* perform(frozen, engine, operation, (write) =>
        failure !== undefined
          ? Effect.fail(new StepFailed(failure))
          : Effect.as(write(file("body", `raw ${seriesSubject(key)}`, as_of)), null),
      ).pipe(
        Effect.catchTag("StepFailed", ({ kind, reason }) =>
          giveUp(frozen, operation, { kind, reason }),
        ),
      );
    }
  }
  const inputs = yield* commitInputs(frozen);
  const canonical = new Map(
    yield* Effect.forEach(inputs.value.inputs, ({ series: key, outcome }) =>
      Effect.gen(function* () {
        if (outcome._tag === "failed") return [seriesSubject(key), undefined] as const;
        const settled = yield* perform(
          frozen,
          engine,
          canonicalize(key, outcome.document),
          (write) =>
            Effect.as(write(file("rows.json", `rows ${seriesSubject(key)}`, as_of)), counts),
        );
        return [
          seriesSubject(key),
          settled._tag === "accepted" ? settled.output : undefined,
        ] as const;
      }),
    ),
  );
  for (const { job, series: needed } of portfolios) {
    const outputs = needed.flatMap((key) => canonical.get(seriesSubject(key)) ?? []);
    if (outputs.length < needed.length) continue;
    yield* perform(frozen, engine, compute(job.portfolio, outputs), (write) =>
      Effect.gen(function* () {
        yield* write(file("forecasts.json", `forecasts ${job.portfolio}`, as_of));
        yield* write(file("backtests.json", `backtests ${job.portfolio}`, as_of));
        return null;
      }),
    );
  }
});

/** The whole run. */
export const execute = Effect.fnUntraced(function* (scenario: Scenario = {}) {
  const frozen = yield* begin(scenario);
  yield* work(frozen, scenario);
  return yield* publish(frozen);
});

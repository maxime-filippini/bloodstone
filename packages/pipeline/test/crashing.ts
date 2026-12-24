// Stops the process on each side of every write, and then does what an operator or a Workflow
// would do next. Whatever the point, the run must end as if nothing had happened.
import { Effect, Exit } from "effect";
import { expect } from "vite-plus/test";
import { Publication, Runs, type StorageError } from "../src/index.ts";
import { type Call, type Intercept, makeStorage } from "../src/testing/doubles.ts";
import { execute, manual, type Scenario } from "../src/testing/fixture.ts";

type Side = "before" | "after";

/** Stops everything at one write. `after` is also a reply that got lost. */
export const crashing = () => {
  const writes: Array<Call> = [];
  let crash: { readonly at: number; readonly side: Side } | undefined;
  const intercept: Intercept = <A>(call: Call, effect: Effect.Effect<A, StorageError>) => {
    if (!call.writes) return effect;
    const index = writes.push(call) - 1;
    if (crash?.at !== index) return effect;
    const stop = Effect.die(new Error("the process stopped"));
    return crash.side === "before" ? stop : Effect.andThen(effect, stop);
  };
  return {
    writes,
    intercept,
    plan: (at: number, side: Side) => {
      writes.length = 0;
      crash = { at, side };
    },
    clear: () => {
      writes.length = 0;
      crash = undefined;
    },
  };
};

const older: Scenario = { request: manual("older"), as_of: "2024-03-08" };
const partial: Scenario = { missing: { ALFA: { kind: "data", reason: "missing_symbol" } } };

/** What a reader and an operator can see at the end. */
export const visible = Effect.gen(function* () {
  const runs = yield* Runs.list({ limit: 10 });
  const latest = yield* Publication.latest();
  return {
    runs: runs.map(({ run, status, sequence }) => ({ run, sequence, status })),
    steps: (yield* Effect.forEach(runs, ({ run }) => Runs.steps(run))).map((steps) =>
      steps.map(({ step, subject, status }) => `${step} ${subject} ${status._tag}`).sort(),
    ),
    latest: latest?.run,
  };
});

/** The same thing without what depends on which attempt won. */
export const outcome = (seen: Effect.Success<typeof visible>) => ({
  ...seen,
  runs: seen.runs.map(({ status, ...run }) => ({
    ...run,
    status: status._tag,
    counts: "counts" in status ? status.counts : undefined,
  })),
});

/** How many writes the scenario makes on top of an older published run. */
const measure = (scenario: Scenario) =>
  Effect.gen(function* () {
    const crash = crashing();
    const { layer } = makeStorage(crash);
    return yield* Effect.gen(function* () {
      yield* execute(older);
      crash.clear();
      yield* execute(scenario);
      return { writes: crash.writes.length, expected: outcome(yield* visible) };
    }).pipe(Effect.provide(layer));
  });

/** Runs `recover` after a crash at every write of the scenario. */
export const everywhere = <E, R>(
  scenario: Scenario,
  recover: (context: {
    readonly storage: ReturnType<typeof makeStorage>;
    readonly expected: ReturnType<typeof outcome>;
    readonly point: string;
  }) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    const { writes, expected } = yield* measure(scenario);
    expect(writes).toBeGreaterThan(20);
    for (let at = 0; at < writes; at++) {
      // All points take several seconds, so only CI tries them all. The last ones publish.
      if (!process.env["CI"] && at % 10 !== 0 && at < writes - 4) continue;
      for (const side of ["before", "after"] as const) {
        const crash = crashing();
        const storage = makeStorage(crash);
        yield* Effect.gen(function* () {
          yield* execute(older);
          crash.plan(at, side);
          const exit = yield* Effect.exit(execute(scenario));
          expect(Exit.hasDies(exit)).toBe(true);
          const call = crash.writes.at(-1)!;
          crash.clear();
          const point = `${side} write ${at}, ${call.operation} ${call.target}`;
          yield* recover({ storage, expected, point });
        }).pipe(Effect.provide(storage.layer));
      }
    }
  });

/** Enough for all points on a slow machine. */
export const timeout = 60_000;

export const scenarios: ReadonlyArray<[string, Scenario]> = [
  ["a complete run", {}],
  ["a partial run", partial],
];

import type { RunPlan } from "@bloodstone/contracts";
import { it } from "@effect/vitest";
import { Effect, Exit, type Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vite-plus/test";
import { ObjectStore, Publication, Runs, SqlStore, StepFailed, Steps } from "../src/index.ts";
import { inputsKey, isAttemptFile, planKey, runOfKey, segment } from "../src/keys.ts";
import { digestOfText } from "../src/records.ts";
import { makeStorage } from "../src/testing/doubles.ts";
import {
  alfa,
  begin,
  beta,
  domestic,
  engine,
  eurUsd,
  execute,
  file,
  manual,
  mixed,
  planFor,
  replay,
  scheduled,
  stage,
  work,
} from "../src/testing/fixture.ts";

/** One test on fresh storage. */
const run = <A, E>(
  effect: (storage: ReturnType<typeof makeStorage>) => Effect.Effect<A, E, ObjectStore | SqlStore>,
) =>
  Effect.suspend(() => {
    const storage = makeStorage();
    return Effect.provide(effect(storage), storage.layer as Layer.Layer<ObjectStore | SqlStore>);
  });

const start = (request: Runs.RunRequest, parameters?: string) =>
  Runs.start({ stage, request, ...(parameters !== undefined && { parameters }) });

describe("starting a run", () => {
  it.effect("a repeated request finds the run it already started", () =>
    run(() =>
      Effect.gen(function* () {
        const first = yield* start(scheduled());
        const second = yield* start(scheduled());
        expect(first.created).toBe(true);
        expect(second).toEqual({ state: first.state, created: false });
        expect(first.state).toMatchObject({ sequence: 1, status: { _tag: "queued" } });
        expect(first.state.run).toMatch(/^[\w-]{1,100}$/);
      }),
    ),
  );

  it.effect("the stage, the instant, the caller and the key each make another run", () =>
    run(() =>
      Effect.gen(function* () {
        const started = [
          yield* start(scheduled()),
          yield* start(scheduled("2024-03-13T06:00:00.000Z")),
          yield* Runs.start({ stage: "other", request: scheduled() }),
          yield* start(manual("a")),
          yield* start(manual("b")),
          yield* start(manual("a", "someone else")),
        ];
        expect(started.every(({ created }) => created)).toBe(true);
        expect(started.map(({ state }) => state.sequence)).toEqual([1, 2, 3, 4, 5, 6]);
        const page = yield* Runs.list({ limit: 2, before: 5 });
        expect(page.map(({ sequence }) => sequence)).toEqual([4, 3]);
      }),
    ),
  );

  it.effect("one key cannot ask for two things", () =>
    run(() =>
      Effect.gen(function* () {
        const { run } = yield* execute();
        yield* start(manual("key"), "a");
        expect(yield* Effect.flip(start(manual("key"), "b"))).toMatchObject({
          _tag: "RequestConflict",
        });
        expect(yield* Effect.flip(start(replay(run, "key"), "a"))).toMatchObject({
          _tag: "RequestConflict",
        });
      }),
    ),
  );

  it.effect("a replay needs a run that recorded its inputs", () =>
    run(() =>
      Effect.gen(function* () {
        expect(yield* Effect.flip(start(replay("nothing", "key")))).toMatchObject({
          _tag: "RunNotFound",
          run: "nothing",
        });
        expect(yield* Effect.flip(Runs.get("nothing"))).toMatchObject({ _tag: "RunNotFound" });
      }),
    ),
  );
});

describe("the plan", () => {
  it.effect("the first one stands, even if a retry computes another", () =>
    run(({ objects }) =>
      Effect.gen(function* () {
        const { state } = yield* start(scheduled());
        const first = yield* Runs.freeze(planFor(state));
        const bytes = objects.get(planKey(state.run))!.object.bytes;
        const second = yield* Runs.freeze({ ...planFor(state), catalog_revision: "2" });
        expect(second.value).toEqual(first.value);
        expect(second.ref).toEqual(first.ref);
        expect(objects.get(planKey(state.run))!.object.bytes).toEqual(bytes);
        expect((yield* Runs.open(state.run)).ref).toEqual(first.ref);
        expect(yield* Runs.get(state.run)).toMatchObject({
          as_of: "2024-03-11",
          status: { _tag: "running" },
        });
      }),
    ),
  );

  it.effect.each<[string, (plan: RunPlan) => RunPlan]>([
    ["names another run", (plan) => ({ ...plan, sequence: 9 })],
    ["starts after its cutoff", (plan) => ({ ...plan, start: "2024-03-12" })],
    ["repeats a series", (plan) => ({ ...plan, series: [...plan.series, plan.series[0]!] })],
    ["leaves out a series", (plan) => ({ ...plan, series: plan.series.slice(1) })],
    ["has a series nobody needs", (plan) => ({ ...plan, portfolios: plan.portfolios.slice(1) })],
    ["has no portfolio", (plan) => ({ ...plan, portfolios: [], series: [] })],
    ["expects no output", (plan) => ({ ...plan, outputs: plan.outputs.slice(0, 1) })],
    ["has jobs with another cutoff", (plan) => ({ ...plan, as_of: "2024-03-12" })],
  ])("is refused if it %s", ([, change]) =>
    run(({ objects }) =>
      Effect.gen(function* () {
        const { state } = yield* start(scheduled());
        const error = yield* Effect.flip(Runs.freeze(change(planFor(state))));
        expect(error).toMatchObject({ _tag: "PlanRejected" });
        expect(objects.size).toBe(0);
      }),
    ),
  );
});

describe("attempts", () => {
  const forecasts = (text: string) => file("forecasts.json", text);

  it.effect("a stale attempt gets the winner's outcome and changes nothing", () =>
    run(({ objects }) =>
      Effect.gen(function* () {
        const frozen = yield* begin();
        const operation = Steps.compute(domestic, []);
        // The second attempt starts and finishes while the first one is still working.
        let winner: Steps.Settled | undefined;
        const stale = yield* Steps.perform(frozen, engine, operation, (write) =>
          Effect.gen(function* () {
            winner = yield* Steps.perform(frozen, engine, operation, (write) =>
              Effect.as(write(forecasts("second")), null),
            ).pipe(Effect.orDie);
            yield* write(forecasts("first"));
            return null;
          }),
        );
        expect(stale).toEqual(winner);
        const accepted = stale._tag === "accepted" ? stale.output : undefined;
        expect(accepted?.attempt).toMatch(/-2$/);
        // Both files exist, each under its own attempt.
        const files = [...objects.keys()].filter(isAttemptFile);
        expect(files).toHaveLength(2);
        const bytes = yield* Publication.read(accepted!.artifacts[0]!);
        expect(new TextDecoder().decode(bytes)).toContain("second");
        expect(yield* Runs.steps(frozen.value.run)).toMatchObject([
          { attempts: 2, status: { _tag: "accepted", attempt: accepted!.attempt } },
        ]);
      }),
    ),
  );

  it.effect("a settled step is not done again", () =>
    run(() =>
      Effect.gen(function* () {
        const frozen = yield* begin();
        const operation = Steps.compute(domestic, []);
        const first = yield* Steps.perform(frozen, engine, operation, (write) =>
          Effect.as(write(forecasts("once")), null),
        );
        const second = yield* Steps.perform(frozen, engine, operation, () =>
          Effect.die("must not run"),
        );
        expect(second).toEqual(first);
      }),
    ),
  );

  it.effect("a failed attempt leaves the step open until someone gives up", () =>
    run(() =>
      Effect.gen(function* () {
        const frozen = yield* begin();
        const operation = Steps.acquire(alfa);
        const failure = { kind: "system", reason: "provider_timeout" } as const;
        const attempt = Steps.perform(frozen, engine, operation, () =>
          Effect.fail(new StepFailed(failure)),
        );
        expect(yield* Effect.flip(attempt)).toMatchObject({ reason: "provider_timeout" });
        expect(yield* Effect.flip(attempt)).toMatchObject({ reason: "provider_timeout" });
        expect(yield* Runs.steps(frozen.value.run)).toMatchObject([
          { attempts: 2, status: { _tag: "running" } },
        ]);
        const settled = yield* Steps.giveUp(frozen, operation, failure);
        expect(settled).toEqual({ _tag: "failed", step: "acquire", failure });
        // A late success does not reopen it.
        const late = yield* Steps.perform(frozen, engine, operation, () => Effect.die("late"));
        expect(late).toEqual(settled);
      }),
    ),
  );

  it.effect("a reason with a URL in it never reaches storage", () =>
    run(({ database }) =>
      Effect.gen(function* () {
        const frozen = yield* begin();
        const failure = { kind: "system", reason: "https://provider.example?token=x" } as const;
        const exits: ReadonlyArray<Exit.Exit<unknown, unknown>> = [
          yield* Effect.exit(
            Steps.perform(frozen, engine, Steps.acquire(alfa), () =>
              Effect.suspend(() => Effect.fail(new StepFailed(failure))),
            ),
          ),
          yield* Effect.exit(Steps.giveUp(frozen, Steps.acquire(beta), failure)),
          yield* Effect.exit(Publication.fail(frozen.value.run, failure)),
        ];
        expect(exits.map(Exit.hasDies)).toEqual([true, true, true]);
        const stored = ["runs", "run_steps", "run_attempts"].map((table) =>
          database.prepare(`select * from ${table}`).all(),
        );
        expect(JSON.stringify(stored)).not.toContain("provider.example");
      }),
    ),
  );

  it.effect("other inputs or another engine build cannot continue a step", () =>
    run(() =>
      Effect.gen(function* () {
        const frozen = yield* begin();
        const nothing = () => Effect.succeed(null);
        const read = (digest: string) => Steps.canonicalize(beta, { digest });
        yield* Steps.perform(frozen, engine, read("a"), nothing);
        expect(yield* Effect.flip(Steps.perform(frozen, engine, read("b"), nothing))).toMatchObject(
          { _tag: "StepConflict" },
        );
        expect(
          yield* Effect.flip(Steps.perform(frozen, "other", read("a"), nothing)),
        ).toMatchObject({ _tag: "EngineMismatch", planned: engine, actual: "other" });
      }),
    ),
  );

  it.effect("a run that has failed takes no more work", () =>
    run(() =>
      Effect.gen(function* () {
        const frozen = yield* begin();
        const { run } = frozen.value;
        yield* Publication.fail(run, { kind: "system", reason: "cancelled" });
        const operation = Steps.acquire(alfa);
        const attempts = [
          Steps.perform(frozen, engine, operation, () => Effect.succeed(null)),
          Steps.giveUp(frozen, operation, { kind: "data", reason: "late" }),
          Runs.freeze(frozen.value),
          Publication.publish(frozen),
        ];
        for (const attempt of attempts) {
          expect(yield* Effect.flip(attempt as Effect.Effect<unknown, unknown>)).toMatchObject({
            _tag: "RunClosed",
          });
        }
        expect(yield* Runs.steps(run)).toEqual([]);
      }),
    ),
  );

  it.effect("each stored provider answer keeps its own key", () =>
    run(({ objects }) =>
      Effect.gen(function* () {
        const frozen = yield* begin();
        const body = (text: string) => ({ ...file("body", text) });
        yield* Steps.perform(frozen, engine, Steps.acquire(eurUsd), (write) =>
          Effect.gen(function* () {
            // The provider revised its history between two attempts.
            yield* Steps.perform(frozen, engine, Steps.acquire(eurUsd), (write) =>
              Effect.as(write(body("revised")), null),
            ).pipe(Effect.orDie);
            yield* write(body("original"));
            return null;
          }),
        );
        const keys = [...objects.keys()].filter(isAttemptFile);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toMatch(/\/raw\/eodhd\/fx\/EUR%2FUSD\/[0-9a-f]{64}\.json$/);
      }),
    ),
  );
});

describe("inputs", () => {
  it.effect("wait for every series", () =>
    run(() =>
      Effect.gen(function* () {
        const frozen = yield* begin();
        expect(yield* Effect.flip(Steps.commitInputs(frozen))).toMatchObject({
          _tag: "NotPublishable",
          problems: [
            "eodhd/prices/ALFA has no document",
            "eodhd/prices/BETA has no document",
            "eodhd/fx/EUR%2FUSD has no document",
          ],
        });
      }),
    ),
  );

  it.effect("a replay reads the documents and failures of the original, without fetching", () =>
    run(({ objects }) =>
      Effect.gen(function* () {
        const missing = { ALFA: { kind: "data", reason: "missing_symbol" } } as const;
        const original = yield* execute({ missing });
        yield* TestClock.adjust("1 day");
        const again = yield* execute({ request: replay(original.run, "again") });
        const twice = yield* execute({ request: replay(again.run, "twice") });
        const read = (run: string) =>
          JSON.parse(new TextDecoder().decode(objects.get(inputsKey(run))!.object.bytes)) as {
            inputs: unknown;
          };
        expect(read(again.run).inputs).toEqual(read(original.run).inputs);
        expect(read(twice.run).inputs).toEqual(read(original.run).inputs);
        expect(again.status).toMatchObject({ _tag: "partial" });
        expect((yield* Runs.steps(again.run)).some(({ step }) => step === "acquire")).toBe(false);
        const raw = [...objects.keys()].filter((key) => key.includes("/raw/"));
        expect(new Set(raw.map(runOfKey))).toEqual(new Set([original.run]));
      }),
    ),
  );
});

it.effect("a run records what each step came to", () =>
  run(() =>
    Effect.gen(function* () {
      const frozen = yield* begin();
      yield* work(frozen);
      const steps = yield* Runs.steps(frozen.value.run);
      expect(steps.map(({ step, subject }) => `${step} ${subject}`).sort()).toEqual([
        "acquire eodhd/fx/EUR%2FUSD",
        "acquire eodhd/prices/ALFA",
        "acquire eodhd/prices/BETA",
        "canonicalize eodhd/fx/EUR%2FUSD",
        "canonicalize eodhd/prices/ALFA",
        "canonicalize eodhd/prices/BETA",
        `compute ${domestic}`,
        `compute ${mixed}`,
      ]);
      expect(steps.every(({ status }) => status._tag === "accepted")).toBe(true);
    }),
  ),
);

it("a name cannot reach into another key", () => {
  expect(segment("../x")).toBe("%2E%2E%2Fx");
  expect(segment("..")).toBe("%2E%2E");
  expect(runOfKey(planKey("a/b"))).toBe("a/b");
  expect(isAttemptFile(planKey("raw"))).toBe(false);
});

it.effect("identities differ by subject, inputs and plan, and ignore the order of inputs", () =>
  run(() =>
    Effect.gen(function* () {
      const frozen = yield* begin();
      const other = yield* begin({ request: manual("other") });
      const operation = (inputs: ReadonlyArray<string>, subject = mixed) => ({
        ...Steps.compute(subject, []),
        inputs,
      });
      const a = yield* digestOfText("a");
      const b = yield* digestOfText("b");
      const base = yield* Steps.identify(frozen, operation([a, b]));
      expect(yield* Steps.identify(frozen, operation([b, a]))).toBe(base);
      expect(
        new Set([
          base,
          yield* Steps.identify(frozen, operation([a])),
          yield* Steps.identify(frozen, operation([a, b], domestic)),
          yield* Steps.identify(other, operation([a, b])),
          yield* Steps.identify(
            { ...frozen, value: { ...frozen.value, engine: "next" } },
            operation([a, b]),
          ),
        ]).size,
      ).toBe(5);
    }),
  ),
);

import type { AttemptOutput, InputManifest, LatestRun, RunManifest } from "@bloodstone/contracts";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vite-plus/test";
import { ObjectStore, Publication, Runs, type StorageError, Steps } from "../src/index.ts";
import { inputsKey, isAttemptFile, latestKey, manifestKey } from "../src/keys.ts";
import { type Call, type Intercept, makeStorage } from "../src/testing/doubles.ts";
import {
  begin,
  beta,
  counts,
  domestic,
  engine,
  execute,
  file,
  manual,
  mixed,
  replay,
  scheduled,
  work,
} from "../src/testing/fixture.ts";

type Storage = ReturnType<typeof makeStorage>;

const recordAt = <A>(storage: Storage, key: string) =>
  JSON.parse(new TextDecoder().decode(storage.objects.get(key)!.object.bytes)) as A;
const pointer = (storage: Storage) => recordAt<LatestRun>(storage, latestKey);

const on = <A, E, R>(storage: Storage, effect: Effect.Effect<A, E, R>) =>
  Effect.provide(effect, storage.layer);

/** Storage that runs `intruder` once, just before the first call that `matches`. */
const interrupted = (matches: (call: Call) => boolean) => {
  let intruder: Effect.Effect<unknown, unknown> | undefined;
  const intercept: Intercept = <A>(call: Call, effect: Effect.Effect<A, StorageError>) => {
    if (intruder === undefined || !matches(call)) return effect;
    const first = intruder;
    intruder = undefined;
    return Effect.andThen(Effect.orDie(first), effect);
  };
  const storage = makeStorage({ intercept });
  return { storage, insert: (effect: Effect.Effect<unknown, unknown>) => (intruder = effect) };
};

describe("a published run", () => {
  it.effect("describes every series and portfolio, and becomes the latest one", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const { run, status } = yield* execute();
        expect(status).toMatchObject({
          _tag: "complete",
          counts: {
            portfolios: 2,
            failed_portfolios: 0,
            series: 3,
            failed_series: 0,
            rejected_rows: 3,
          },
        });
        const manifest = yield* Publication.manifest();
        expect(manifest).toMatchObject({ run, completeness: "complete", engine });
        expect(manifest.portfolios.map(({ portfolio }) => portfolio)).toEqual([mixed, domestic]);
        expect(pointer(storage)).toMatchObject({ run, as_of: "2024-03-11", sequence: 1 });
        const { outcome } = manifest.portfolios[0]!;
        const files = outcome._tag === "accepted" ? outcome.output.artifacts : [];
        expect(files.map(({ name }) => name)).toEqual(["forecasts.json", "backtests.json"]);
        expect(new TextDecoder().decode(yield* Publication.read(files[0]!))).toContain(mixed);
      }),
    );
  });

  it.effect("a partial one stays readable by ID and never becomes the latest", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const missing = { ALFA: { kind: "system", reason: "provider_timeout" } } as const;
        const { run, status } = yield* execute({ missing });
        expect(status).toMatchObject({
          _tag: "partial",
          counts: { portfolios: 2, failed_portfolios: 1, series: 3, failed_series: 1 },
        });
        const manifest = yield* Publication.manifest(run);
        expect(manifest.portfolios).toMatchObject([
          { portfolio: mixed, outcome: { _tag: "failed", step: "acquire", failure: missing.ALFA } },
          { portfolio: domestic, outcome: { _tag: "accepted" } },
        ]);
        expect(yield* Publication.latest()).toBeUndefined();
        expect(yield* Effect.flip(Publication.manifest())).toMatchObject({ _tag: "RunNotFound" });
      }),
    );
  });

  it.effect("one without any result fails and has no manifest", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const missing = { BETA: { kind: "data", reason: "missing_symbol" } } as const;
        const { run, status } = yield* execute({ missing });
        expect(status).toMatchObject({
          _tag: "failed",
          failure: { kind: "data", reason: "no_usable_portfolio" },
        });
        expect(storage.objects.has(manifestKey(run))).toBe(false);
      }),
    );
  });
});

describe("verification", () => {
  /** Publishes a run after `damage`, which must refuse it. */
  const refuses = (
    problem: RegExp,
    damage: (storage: Storage, run: string) => void,
    prepare = work as (frozen: Runs.FrozenRun) => ReturnType<typeof work>,
  ) => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const frozen = yield* begin();
        yield* prepare(frozen);
        damage(storage, frozen.value.run);
        const error = yield* Effect.flip(Publication.publish(frozen));
        expect(error).toMatchObject({ _tag: "NotPublishable" });
        expect("problems" in error ? error.problems.join("\n") : "").toMatch(problem);
        expect(storage.objects.has(manifestKey(frozen.value.run))).toBe(false);
        expect(storage.objects.has(latestKey)).toBe(false);
      }),
    );
  };
  const keyWith = (storage: Storage, part: string) =>
    [...storage.objects.keys()].find((key) => key.includes(part))!;
  /** Changes the recorded output of the winning attempt at one step. */
  const editOutput = (
    storage: Storage,
    step: string,
    edit: (output: AttemptOutput) => AttemptOutput,
  ) => {
    const row = storage.database
      .prepare(
        `select a.id, a.output from run_attempts a join run_steps s on s.attempt = a.id
         where s.step = ? limit 1`,
      )
      .get(step) as { id: string; output: string };
    storage.database
      .prepare("update run_attempts set output = ? where id = ?")
      .run(JSON.stringify(edit(JSON.parse(row.output) as AttemptOutput)), row.id);
  };
  const editFile =
    (step: string, change: Partial<AttemptOutput["artifacts"][number]>) => (storage: Storage) =>
      editOutput(storage, step, (output) => ({
        ...output,
        artifacts: output.artifacts.map((artifact, index) =>
          index === 0 ? { ...artifact, ...change } : artifact,
        ),
      }));

  it.effect.each<[string, RegExp, (storage: Storage, run: string) => void]>([
    [
      "a provider document is gone",
      /raw.* is missing/,
      (storage) => storage.objects.delete(keyWith(storage, "/raw/")),
    ],
    [
      "a result has other bytes",
      /derived.* has other contents/,
      (storage) => {
        const key = keyWith(storage, "/derived/");
        const held = storage.objects.get(key)!;
        storage.objects.set(key, { ...held, object: { ...held.object, digest: "0".repeat(64) } });
      },
    ],
    [
      "a portfolio was not computed",
      /compute mixed has not finished/,
      ({ database }) =>
        database.exec("update run_steps set status = 'running' where subject = 'mixed'"),
    ],
    [
      "a step was not planned",
      /compute extra was not planned/,
      ({ database }) =>
        database.exec(
          `insert into run_steps select 'x', run, step, 'extra', status, started_at, finished_at,
             attempt, failure_kind, failure_reason from run_steps where subject = 'mixed'`,
        ),
    ],
    [
      "a step read other inputs",
      /compute mixed read other inputs/,
      ({ database }) => {
        database.exec("pragma foreign_keys = off");
        database.exec("update run_steps set id = 'x' where subject = 'mixed'");
      },
    ],
    ["a file has another name", /wrote \[other/, editFile("compute", { name: "other.json" })],
    ["rows lie past the cutoff", /dates outside/, editFile("compute", { last: "2024-03-12" })],
    ["results start too early", /dates outside/, editFile("compute", { first: "2024-03-01" })],
    ["only one date is known", /unclear dates/, editFile("compute", { last: null })],
    ["a file lost rows", /do not add up/, editFile("canonicalize", { rows: 4 })],
    [
      "rows are unaccounted for",
      /do not add up/,
      (storage) =>
        editOutput(storage, "canonicalize", (output) => ({
          ...output,
          counts: { ...counts, rejected: 0 },
        })),
    ],
    [
      "a file belongs to another attempt",
      /misplaced rows.json/,
      (storage) =>
        editOutput(storage, "canonicalize", (output) => ({ ...output, attempt: "other" })),
    ],
  ])("refuses to publish if %s", ([, problem, damage]) => refuses(problem, damage));

  it.effect("refuses to publish without inputs", () =>
    refuses(
      /no input manifest/,
      () => {},
      () => Effect.void as never,
    ),
  );

  it.effect("refuses inputs that are not the planned series", () =>
    refuses(/not the planned series/, (storage, run) => {
      const held = storage.objects.get(inputsKey(run))!;
      const inputs = recordAt<InputManifest>(storage, inputsKey(run));
      const bytes = new TextEncoder().encode(
        JSON.stringify({ ...inputs, inputs: inputs.inputs.slice(1) }),
      );
      storage.objects.set(inputsKey(run), { ...held, object: { ...held.object, bytes } });
    }),
  );
});

describe("the latest run", () => {
  it.effect("is the one with the last cutoff, whatever order they finish in", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const cutoffs = ["2024-03-07", "2024-03-11", "2024-03-08"];
        const runs = yield* Effect.forEach(cutoffs, (as_of, index) =>
          begin({ request: manual(`${index}`), as_of }),
        );
        yield* Effect.forEach(runs, (frozen) => work(frozen, { as_of: frozen.value.as_of }));
        for (const index of [1, 2, 0]) {
          const { status } = yield* Publication.publish(runs[index]!);
          expect(status._tag).toBe("complete");
          expect(pointer(storage).run).toBe(runs[1]!.value.run);
        }
      }),
    );
  });

  it.effect("is the later request if two have the same cutoff", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const early = yield* begin({ request: scheduled() });
        const late = yield* begin({ request: manual("late") });
        yield* work(early);
        yield* work(late);
        yield* Publication.publish(late);
        yield* Publication.publish(early);
        expect(pointer(storage).run).toBe(late.value.run);
        // Publishing again changes nothing, not even the time.
        const before = storage.objects.get(latestKey);
        yield* TestClock.adjust("1 hour");
        yield* Publication.publish(late);
        expect(storage.objects.get(latestKey)).toBe(before);
      }),
    );
  });

  it.effect("is not moved by a replay or a partial run with a later cutoff", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const { run } = yield* execute();
        const again = yield* execute({ request: replay(run, "again"), as_of: "2024-03-12" });
        expect(again.status._tag).toBe("complete");
        const partial = yield* execute({
          request: manual("partial"),
          as_of: "2024-03-13",
          missing: { ALFA: { kind: "data", reason: "missing_symbol" } },
        });
        expect(partial.status._tag).toBe("partial");
        expect(pointer(storage).run).toBe(run);
      }),
    );
  });

  // The intruder publishes between the reader's look at the pointer and its write.
  it.effect.each<[string, string, string, boolean, "create" | "replace"]>([
    ["an older run lost to a newer one", "2024-03-08", "2024-03-12", false, "replace"],
    ["a newer run lost to an older one", "2024-03-12", "2024-03-08", true, "replace"],
    ["an older first run", "2024-03-08", "2024-03-12", false, "create"],
    ["a newer first run", "2024-03-12", "2024-03-08", true, "create"],
  ])("survives a competing write: %s", ([, slowCutoff, fastCutoff, slowWins, operation]) => {
    const { storage, insert } = interrupted(
      (call) => call.operation === operation && call.target === latestKey,
    );
    return on(
      storage,
      Effect.gen(function* () {
        if (operation === "replace") {
          yield* execute({ request: manual("before"), as_of: "2024-03-07" });
        }
        const slow = yield* begin({ request: manual("slow"), as_of: slowCutoff });
        const fast = yield* begin({ request: manual("fast"), as_of: fastCutoff });
        yield* work(slow, { as_of: slowCutoff });
        yield* work(fast, { as_of: fastCutoff });
        insert(on(storage, Publication.publish(fast)));
        yield* Publication.publish(slow);
        expect(pointer(storage).run).toBe((slowWins ? slow : fast).value.run);
        for (const { value } of [slow, fast]) {
          expect((yield* Runs.get(value.run)).status._tag).toBe("complete");
        }
      }),
    );
  });

  it.effect("is not overwritten if the pointer cannot be read", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const { run } = yield* execute({ as_of: "2024-03-08" });
        const held = storage.objects.get(latestKey)!;
        const bytes = new TextEncoder().encode(JSON.stringify({ ...pointer(storage), version: 2 }));
        storage.objects.set(latestKey, { ...held, object: { ...held.object, bytes } });
        expect(yield* Effect.flip(execute({ request: manual("next") }))).toMatchObject({
          _tag: "InvalidRecord",
          key: latestKey,
        });
        expect(pointer(storage).run).toBe(run);
      }),
    );
  });
});

describe("duplicate dispatch", () => {
  it.effect("two Workflows of one run publish one manifest", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const states = yield* Effect.all([execute(), execute(), execute()], {
          concurrency: "unbounded",
        });
        expect(new Set(states.map((state) => JSON.stringify(state))).size).toBe(1);
        const steps = yield* Runs.steps(states[0].run);
        expect(steps).toHaveLength(8);
        expect(steps.every(({ status }) => status._tag === "accepted")).toBe(true);
      }),
    );
  });

  it.effect("the first manifest stands", () => {
    const { storage, insert } = interrupted(
      (call) => call.operation === "create" && call.target.endsWith("/manifest.json"),
    );
    return on(
      storage,
      Effect.gen(function* () {
        const frozen = yield* begin();
        yield* work(frozen);
        let first: unknown;
        insert(
          Effect.gen(function* () {
            first = yield* on(storage, Publication.publish(frozen));
            yield* TestClock.adjust("1 hour");
          }),
        );
        expect(yield* Publication.publish(frozen)).toEqual(first);
      }),
    );
  });
});

describe("reconciliation", () => {
  const forget = ({ database }: Storage) =>
    database.exec("delete from run_attempts; delete from run_steps; delete from runs");

  it.effect("restores runs that the database lost, and the order of new ones", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const first = yield* execute();
        const second = yield* execute({ request: replay(first.run, "again") });
        forget(storage);
        const { repaired } = yield* Publication.reconcile();
        expect(repaired.sort()).toEqual([first.run, second.run].sort());
        for (const before of [first, second]) {
          const after = yield* Runs.get(before.run);
          expect({ ...after, created_at: "" }).toEqual({ ...before, created_at: "" });
        }
        const next = yield* Runs.start({ stage: "test", request: manual("next") });
        expect(next.state.sequence).toBe(3);
      }),
    );
  });

  it.effect("believes the manifest over a run marked as failed", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const { run, status } = yield* execute();
        // The Workflow published, but its completion was lost and someone declared it failed.
        const stands = yield* Publication.fail(run, { kind: "system", reason: "timed_out" });
        expect(stands.status).toEqual(status);
        storage.database.exec(
          "update runs set status = 'failed', failure_kind = 'system', failure_reason = 'x'",
        );
        expect((yield* Publication.reconcile()).repaired).toEqual([run]);
        expect((yield* Runs.get(run)).status).toEqual(status);
      }),
    );
  });

  it.effect("goes past a manifest it cannot read", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const broken = yield* execute();
        const whole = yield* execute({ request: manual("whole") });
        const key = manifestKey(broken.run);
        const held = storage.objects.get(key)!;
        const bytes = new TextEncoder().encode("{}");
        storage.objects.set(key, { ...held, object: { ...held.object, bytes } });
        storage.database.exec("update runs set status = 'running'");
        expect(yield* Publication.reconcile()).toEqual({
          repaired: [whole.run],
          unreadable: [key],
        });
      }),
    );
  });

  it.effect("looks at every page of the listing", () => {
    const storage = makeStorage({ pageSize: 2 });
    return on(
      storage,
      Effect.gen(function* () {
        for (const key of ["a", "b", "c", "d", "e"]) yield* execute({ request: manual(key) });
        storage.database.exec("update runs set status = 'running'");
        expect((yield* Publication.reconcile()).repaired).toHaveLength(5);
      }),
    );
  });
});

describe("reading", () => {
  it.effect("notices a damaged file and a manifest that is not the promoted one", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const { run } = yield* execute();
        const key = [...storage.objects.keys()].find(isAttemptFile)!;
        const held = storage.objects.get(key)!;
        const ref = { key, digest: held.object.digest, bytes: held.object.bytes.length };
        expect(yield* Publication.read({ object: ref })).toEqual(held.object.bytes);
        expect(
          yield* Effect.flip(Publication.read({ object: { ...ref, digest: "0".repeat(64) } })),
        ).toMatchObject({ problem: "wrong checksum" });

        const manifest = storage.objects.get(manifestKey(run))!;
        const edited = { ...recordAt<RunManifest>(storage, manifestKey(run)), engine: "other" };
        const bytes = new TextEncoder().encode(JSON.stringify(edited));
        storage.objects.set(manifestKey(run), {
          ...manifest,
          object: { ...manifest.object, bytes },
        });
        expect(yield* Effect.flip(Publication.manifest())).toMatchObject({
          _tag: "InvalidRecord",
        });
      }),
    );
  });

  it.effect("the store has no way to overwrite or delete", () =>
    on(
      makeStorage(),
      Effect.gen(function* () {
        const objects = yield* ObjectStore;
        expect(Object.keys(objects).sort()).toEqual(["create", "get", "head", "list", "replace"]);
      }),
    ),
  );

  it.effect("an accepted file cannot be replaced by a late write to its key", () => {
    const storage = makeStorage();
    return on(
      storage,
      Effect.gen(function* () {
        const frozen = yield* begin();
        const operation = Steps.canonicalize(beta, { digest: "a" });
        const error = yield* Effect.flip(
          Steps.perform(frozen, engine, operation, (write) =>
            Effect.gen(function* () {
              yield* write(file("rows.json", "first"));
              yield* write(file("rows.json", "second"));
              return counts;
            }),
          ),
        );
        expect(error).toMatchObject({ _tag: "InvalidRecord", problem: "taken by other contents" });
      }),
    );
  });
});

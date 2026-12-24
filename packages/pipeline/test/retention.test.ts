import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vite-plus/test";
import {
  type ObjectStore,
  Publication,
  Retention,
  type Runs,
  type SqlStore,
  Steps,
} from "../src/index.ts";
import { inputsKey, isAttemptFile, manifestKey, runOfKey } from "../src/keys.ts";
import { makeStorage } from "../src/testing/doubles.ts";
import {
  alfa,
  begin,
  engine,
  execute,
  file,
  manual,
  replay,
  work,
} from "../src/testing/fixture.ts";

type Storage = ReturnType<typeof makeStorage>;

const test = <A, E>(
  name: string,
  effect: (storage: Storage) => Effect.Effect<A, E, ObjectStore | SqlStore>,
) =>
  it.effect(name, () => {
    const storage = makeStorage({ pageSize: 3 });
    return Effect.provide(effect(storage), storage.layer);
  });

const month = "31 days";

/** Writes a provider document whose attempt loses, and returns its key. */
const loseAttempt = (frozen: Runs.FrozenRun) =>
  Effect.gen(function* () {
    let lost = "";
    yield* Steps.perform(frozen, engine, Steps.acquire(alfa), (write) =>
      Effect.gen(function* () {
        lost = (yield* write(file("body", "lost"))).object.key;
        yield* Effect.orDie(
          Steps.perform(frozen, engine, Steps.acquire(alfa), (write) =>
            Effect.as(write(file("body", "raw eodhd/prices/ALFA")), null),
          ),
        );
        return null;
      }),
    );
    return lost;
  });

test("collects only the files of attempts that lost, once they are old enough", () =>
  Effect.gen(function* () {
    const frozen = yield* begin();
    const lost = yield* loseAttempt(frozen);
    yield* work(frozen);
    yield* Publication.publish(frozen);

    expect(yield* Retention.collectable()).toEqual([]);
    yield* TestClock.adjust("29 days");
    expect(yield* Retention.collectable()).toEqual([]);
    expect(yield* Retention.collectable({ minimumAgeDays: 7 })).toEqual([lost]);
    yield* TestClock.adjust("2 days");
    expect(yield* Retention.collectable()).toEqual([lost]);
  }));

test("keeps every file of a run that is still going", ({ database }) =>
  Effect.gen(function* () {
    const frozen = yield* begin();
    yield* loseAttempt(frozen);
    yield* TestClock.adjust(month);
    expect(yield* Retention.collectable()).toEqual([]);
    // Nor does it touch a run that the database does not know.
    database.exec("delete from run_attempts; delete from run_steps; delete from runs");
    expect(yield* Retention.collectable()).toEqual([]);
  }));

test("keeps the inputs that a replay reads, even if the original run failed", ({ objects }) =>
  Effect.gen(function* () {
    const frozen = yield* begin();
    yield* work(frozen);
    const { run } = frozen.value;
    yield* Publication.fail(run, { kind: "system", reason: "cancelled" });
    const again = yield* execute({ request: replay(run, "again") });
    yield* TestClock.adjust(month);

    const collected = yield* Retention.collectable();
    // The failed run published nothing, so its own results go. The replay's results and the
    // documents that both of them name stay.
    expect(collected.length).toBeGreaterThan(0);
    expect(collected.every((key) => runOfKey(key) === run && !key.includes("/raw/"))).toBe(true);
    for (const key of collected) objects.delete(key);
    const manifest = yield* Publication.manifest(again.run);
    for (const { outcome } of [...manifest.series, ...manifest.portfolios]) {
      if (outcome._tag !== "accepted") throw new Error("the replay has a result for everything");
      yield* Effect.forEach(outcome.output.artifacts, Publication.read);
    }
    // And another replay still works.
    const third = yield* execute({ request: replay(again.run, "third") });
    expect(third.status._tag).toBe("complete");
  }));

test("keeps everything that a manifest names", ({ objects }) =>
  Effect.gen(function* () {
    yield* execute();
    yield* execute({
      request: manual("partial"),
      missing: { ALFA: { kind: "data", reason: "missing_symbol" } },
    });
    yield* TestClock.adjust(month);
    expect([...objects.keys()].filter(isAttemptFile).length).toBeGreaterThan(10);
    expect(yield* Retention.collectable()).toEqual([]);
  }));

for (const [name, keyOf] of [
  ["run", manifestKey],
  ["input", inputsKey],
] as const) {
  test(`collects nothing if one ${name} manifest cannot be read`, ({ objects }) =>
    Effect.gen(function* () {
      const frozen = yield* begin();
      yield* loseAttempt(frozen);
      yield* work(frozen);
      const { run } = yield* Publication.publish(frozen);
      yield* TestClock.adjust(month);
      const held = objects.get(keyOf(run))!;
      const bytes = new TextEncoder().encode('{"version":2}');
      objects.set(keyOf(run), { ...held, object: { ...held.object, bytes } });
      expect(yield* Effect.flip(Retention.collectable())).toMatchObject({
        _tag: "InvalidRecord",
        key: keyOf(run),
      });
    }));
}

// What the run store relies on, asked of storage itself. Each probe returns plain data, so that a
// test can run it on the doubles and on real R2 and D1 and compare the answers. The probes share
// one bucket and database, in this order.
import { Clock, Effect, Exit } from "effect";
import { digestOfText } from "../records.ts";
import { latest, publish, reconcile } from "../publication.ts";
import { list, start, steps } from "../runs.ts";
import { commitInputs, compute, giveUp, perform } from "../steps.ts";
import { type NewObject, ObjectStore, sql, SqlStore } from "../storage.ts";
import * as fixture from "./fixture.ts";

const object = (text: string): Effect.Effect<NewObject> =>
  Effect.map(digestOfText(text), (digest) => ({
    bytes: new TextEncoder().encode(text),
    digest,
    mediaType: "text/plain",
  }));

const textAt = Effect.fnUntraced(function* (key: string) {
  const objects = yield* ObjectStore;
  const found = yield* objects.get(key);
  return found && new TextDecoder().decode(found.bytes);
});

const unbounded = { concurrency: "unbounded" } as const;
const count = (answers: ReadonlyArray<boolean>) => answers.filter(Boolean).length;

const conditionalWrites = Effect.gen(function* () {
  const objects = yield* ObjectStore;
  const key = "probe/conditional";
  const missing = yield* objects.replace(key, "0".repeat(32), yield* object("missing"));
  const created = yield* objects.create(key, yield* object("first"));
  const again = yield* objects.create(key, yield* object("second"));
  const first = (yield* objects.get(key))!;
  const replaced = yield* objects.replace(key, first.etag, yield* object("third"));
  const stale = yield* objects.replace(key, first.etag, yield* object("fourth"));
  return {
    missing,
    created,
    again,
    replaced,
    stale,
    text: yield* textAt(key),
    head: yield* objects.head(key),
    absent: [yield* objects.get("probe/none"), yield* objects.head("probe/none")].length,
  };
});

/** Many writers at once. Which one wins may differ, but only one may. */
const racingWrites = Effect.gen(function* () {
  const objects = yield* ObjectStore;
  const key = "probe/race";
  const writers = Array.from({ length: 8 }, (_, index) => `writer ${index}`);
  const created = yield* Effect.forEach(
    writers,
    (text) => Effect.flatMap(object(text), (value) => objects.create(key, value)),
    unbounded,
  );
  const { etag } = (yield* objects.get(key))!;
  const replaced = yield* Effect.forEach(
    writers,
    (text) => Effect.flatMap(object(`${text} again`), (value) => objects.replace(key, etag, value)),
    unbounded,
  );
  const winner = replaced.indexOf(true);
  return {
    created: count(created),
    replaced: count(replaced),
    winnerStands: (yield* textAt(key)) === `writer ${winner} again`,
  };
});

const wrongChecksum = Effect.gen(function* () {
  const objects = yield* ObjectStore;
  const key = "probe/checksum";
  const value = { ...(yield* object("right")), bytes: new TextEncoder().encode("wrong") };
  const exit = yield* Effect.exit(objects.create(key, value));
  return { refused: Exit.isFailure(exit), stored: (yield* objects.head(key)) !== undefined };
});

const listing = Effect.gen(function* () {
  const objects = yield* ObjectStore;
  for (const key of ["b/2", "a", "b/1", "c/d/e"]) {
    yield* objects.create(`probe/list/${key}`, yield* object(key));
  }
  const all = yield* objects.list({ prefix: "probe/list/" });
  const grouped = yield* objects.list({ prefix: "probe/list/", delimiter: "/" });
  return {
    all: all.objects.map(({ key }) => key),
    grouped: [grouped.objects.map(({ key }) => key), grouped.prefixes],
    dated: all.objects.every(({ uploadedAt }) => uploadedAt > 0),
    cursors: [all.cursor === undefined, grouped.cursor === undefined],
  };
});

const insertRun = (id: string, sequence: number) =>
  sql(
    `insert into runs (id, sequence, trigger_kind, request, status, created_at)
     values (?, ?, 'manual', '', 'failed', '2024-01-01T00:00:00.000Z') returning id`,
    id,
    sequence,
  );

const transactions = Effect.gen(function* () {
  const database = yield* SqlStore;
  const good = yield* database.batch([
    insertRun("probe-1", 0),
    sql("select id, sequence, started_at from runs where id = ?", "probe-1"),
    sql("update runs set sequence = 0 where id = ?", "nothing"),
  ]);
  // The first statement works and the second does not, so neither may count.
  const repeated = yield* Effect.exit(
    database.batch([insertRun("probe-2", 0), insertRun("probe-1", 0)]),
  );
  const orphan = yield* Effect.exit(
    database.batch([
      sql(
        `insert into run_steps (id, run, step, subject, status, started_at)
         values ('probe', 'nobody', 'compute', 'x', 'running', '')`,
      ),
    ]),
  );
  const [left] = yield* database.batch([sql("select id from runs order by id")]);
  return {
    good,
    repeated: Exit.isFailure(repeated),
    orphan: Exit.isFailure(orphan),
    left,
  };
});

const duplicateStarts = Effect.gen(function* () {
  const answers = yield* Effect.replicateEffect(
    start({ stage: fixture.stage, request: fixture.manual("probe") }),
    8,
    unbounded,
  );
  return {
    created: count(answers.map(({ created }) => created)),
    runs: new Set(answers.map(({ state }) => state.run)).size,
    sequences: new Set(answers.map(({ state }) => state.sequence)).size,
  };
});

/** Four attempts write at once, and all of them learn about the same winner. */
const racingAttempts = Effect.gen(function* () {
  const frozen = yield* fixture.begin({ request: fixture.manual("racing attempts") });
  const operation = compute(fixture.domestic, []);
  const outcomes = yield* Effect.forEach(
    [1, 2, 3, 4],
    (index) =>
      perform(frozen, fixture.engine, operation, (write) =>
        Effect.as(write(fixture.file("forecasts.json", `attempt ${index}`)), null),
      ),
    unbounded,
  );
  const late = yield* giveUp(frozen, operation, { kind: "system", reason: "too_late" });
  const [state] = yield* steps(frozen.value.run);
  return {
    winners: new Set(outcomes.map((outcome) => JSON.stringify(outcome))).size,
    late: late._tag,
    status: state?.status._tag,
  };
});

/** Runs that finish at the same time and in the wrong order. */
const racingPublications = Effect.gen(function* () {
  const cutoffs = ["2024-03-08", "2024-03-11", "2024-03-07", "2024-03-11"];
  const frozen = yield* Effect.forEach(cutoffs, (as_of, index) =>
    Effect.tap(fixture.begin({ request: fixture.manual(`racing ${index}`), as_of }), (run) =>
      fixture.work(run, { as_of }),
    ),
  );
  const states = yield* Effect.forEach(
    frozen.flatMap((run) => [run, run]),
    publish,
    unbounded,
  );
  return {
    statuses: states.map(({ status }) => status._tag),
    latestIsNewest: (yield* latest())?.run === frozen[3]?.value.run,
  };
});

const lifecycle = Effect.gen(function* () {
  const complete = yield* fixture.execute({ as_of: "2024-03-12" });
  const partial = yield* fixture.execute({
    request: fixture.manual("partial"),
    as_of: "2024-03-13",
    missing: { ALFA: { kind: "data", reason: "missing_symbol" } },
  });
  const replayed = yield* fixture.execute({
    request: fixture.replay(complete.run, "replay"),
    as_of: "2024-03-14",
  });
  const again = yield* commitInputs(yield* fixture.begin({ as_of: "2024-03-12" }));
  // Lost by the database, and restored from the manifest.
  const database = yield* SqlStore;
  yield* database.batch([
    sql("update runs set status = 'running', finished_at = null where id = ?", complete.run),
  ]);
  const { repaired, unreadable } = yield* reconcile();
  return {
    states: [complete, partial, replayed],
    inputs: again.value,
    latest: yield* latest(),
    repaired: repaired.length,
    unreadable,
    runs: yield* list({ limit: 3 }),
    steps: yield* steps(partial.run),
  };
});

const probes = {
  conditionalWrites,
  racingWrites,
  wrongChecksum,
  listing,
  transactions,
  duplicateStarts,
  racingAttempts,
  racingPublications,
  lifecycle,
};

/** Stands still, so that two executions write the same bytes. */
const fixedTime = Date.parse("2024-03-12T06:00:00.000Z");

/** The answer of every probe, as JSON would carry it. */
export const runProbes = Effect.gen(function* () {
  const answers: Record<string, unknown> = {};
  for (const [name, probe] of Object.entries(probes)) answers[name] = yield* probe;
  return JSON.parse(JSON.stringify(answers)) as Record<string, unknown>;
}).pipe(
  Effect.updateService(Clock.Clock, (clock) =>
    Object.assign(Object.create(clock) as Clock.Clock, {
      currentTimeMillisUnsafe: () => fixedTime,
      currentTimeMillis: Effect.succeed(fixedTime),
    }),
  ),
);

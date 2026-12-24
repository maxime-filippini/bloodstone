// The steps of a run and their attempts. Several attempts may race, and one of them wins.
import {
  type Artifact,
  AttemptOutput,
  Failure,
  fromJson,
  InputManifest,
  type InputOutcome,
  type RowCounts,
  type SeriesInput,
  type SeriesKey,
  type Step,
  type StepOutcome,
  toJson,
} from "@bloodstone/contracts";
import { Effect } from "effect";
import {
  EngineMismatch,
  InvalidRecord,
  NotPublishable,
  RunClosed,
  StepConflict,
  StepFailed,
} from "./errors.ts";
import {
  canonicalPrefix,
  derivedPrefix,
  inputsKey,
  rawKey,
  segment,
  seriesSubject,
} from "./keys.ts";
import { check, commitRecord, digestOf, digestOfText, now, readRecord } from "./records.ts";
import { failureOf, type FrozenRun } from "./runs.ts";
import { ObjectStore, type Row, sql, SqlStore, type StorageError } from "./storage.ts";

/** One step for one subject. The inputs are digests of everything it reads besides the plan. */
export interface Operation {
  readonly step: Step;
  readonly subject: string;
  readonly inputs: ReadonlyArray<string>;
  readonly keyOf: (run: string, attempt: string, name: string, digest: string) => string;
}

export const acquire = (series: SeriesKey): Operation => ({
  step: "acquire",
  subject: seriesSubject(series),
  inputs: [],
  // The body names itself, because the provider may answer a second attempt differently.
  keyOf: (run, _attempt, _name, digest) => rawKey(run, series, digest),
});

export const canonicalize = (
  series: SeriesKey,
  document: { readonly digest: string },
): Operation => ({
  step: "canonicalize",
  subject: seriesSubject(series),
  inputs: [document.digest],
  keyOf: (run, attempt, name) => canonicalPrefix(run, series, attempt) + segment(name),
});

/** `canonical` is the output of `canonicalize` for each series that the portfolio needs. */
export const compute = (portfolio: string, canonical: ReadonlyArray<AttemptOutput>): Operation => ({
  step: "compute",
  subject: segment(portfolio),
  inputs: canonical.flatMap(({ artifacts }) => artifacts.map(({ object }) => object.digest)),
  keyOf: (run, attempt, name) => derivedPrefix(run, portfolio, attempt) + segment(name),
});

/** Equal only for the same frozen inputs, engine build, settings and subject. */
export const identify = (run: FrozenRun, { step, subject, inputs }: Operation) =>
  digestOfText(
    JSON.stringify([run.ref.digest, run.value.engine, step, subject, inputs.toSorted()]),
  );

export interface NewArtifact {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  /** For a provider document, when it was received. Now by default. */
  readonly createdAt?: string;
  readonly rows?: number;
  readonly first?: string | null;
  readonly last?: string | null;
}

export type Write = (
  artifact: NewArtifact,
) => Effect.Effect<Artifact, StorageError | InvalidRecord, ObjectStore>;

/** What a settled step came to. It never changes. */
export type Settled = StepOutcome;

const writer =
  (run: string, operation: Operation, attempt: string, written: Array<Artifact>): Write =>
  (artifact) =>
    Effect.gen(function* () {
      const objects = yield* ObjectStore;
      const { name, bytes, mediaType } = artifact;
      const digest = yield* digestOf(bytes);
      const key = operation.keyOf(run, attempt, name, digest);
      if (!(yield* objects.create(key, { bytes, digest, mediaType }))) {
        // An earlier try of this write may have succeeded without an answer.
        const existing = yield* objects.head(key);
        if (existing?.digest !== digest) {
          return yield* new InvalidRecord({ key, problem: "taken by other contents" });
        }
      }
      const record: Artifact = {
        name,
        object: { key, digest, bytes: bytes.length },
        media_type: mediaType,
        created_at: artifact.createdAt ?? (yield* now),
        rows: artifact.rows ?? 0,
        first: artifact.first ?? null,
        last: artifact.last ?? null,
      };
      written.push(record);
      return record;
    });

const selectStep = (run: string, { step, subject }: Operation) =>
  sql(
    `select run_steps.*, output from run_steps left join run_attempts on run_attempts.id = attempt
     where run = ? and step = ? and subject = ?`,
    run,
    step,
    subject,
  );

/** The outcome in a row of `run_steps` joined to its winning attempt, unless it is running. */
export const outcomeOf = (row: Row): Effect.Effect<Settled | undefined> =>
  Effect.gen(function* () {
    switch (row["status"]) {
      case "accepted": {
        const output = yield* Effect.orDie(fromJson(AttemptOutput)(row["output"]));
        return { _tag: "accepted", output };
      }
      case "failed":
        return {
          _tag: "failed",
          step: row["step"] as Step,
          failure: failureOf(row) as Failure,
        };
      default:
        return undefined;
    }
  });

/** The step's own row, which must exist and have this identity. */
const checkStep = (run: string, operation: Operation, id: string, row: Row | undefined) =>
  Effect.gen(function* () {
    if (row === undefined) return yield* new RunClosed({ run });
    if (row["id"] !== id) {
      return yield* new StepConflict({ step: operation.step, subject: operation.subject });
    }
    return yield* outcomeOf(row);
  });

const openStep = (run: string, { step, subject }: Operation, id: string, time: string) =>
  sql(
    `insert into run_steps (id, run, step, subject, status, started_at)
     select ?, id, ?, ?, 'running', ? from runs where id = ? and status = 'running'
     on conflict do nothing`,
    id,
    step,
    subject,
    time,
    run,
  );

/**
 * Does one step once. A step that is already settled returns its outcome without doing `work`.
 * Otherwise this is a new attempt with keys of its own. The first attempt to finish wins, and any
 * other gets the winner's outcome back, so its own files are never referenced.
 *
 * `work` writes its files with `write` and returns the row counts, or null. If it fails, the step
 * stays open for another attempt. Call `giveUp` when there will be none.
 */
export const perform = Effect.fn("Steps.perform")(function* <R>(
  frozen: FrozenRun,
  /** The build that is about to do the work. */
  engine: string,
  operation: Operation,
  work: (
    write: Write,
  ) => Effect.Effect<RowCounts | null, StepFailed | StorageError | InvalidRecord, R>,
) {
  const database = yield* SqlStore;
  const { run, engine: planned } = frozen.value;
  if (engine !== planned) return yield* new EngineMismatch({ planned, actual: engine });
  const id = yield* identify(frozen, operation);
  const started = yield* now;

  const [, [attempt] = [], [row] = []] = yield* database.batch([
    openStep(run, operation, id, started),
    sql(
      `insert into run_attempts (id, step_id, number, status, started_at)
       select substr(s.id, 1, 16) || '-' || n.next, s.id, n.next, 'running', ?
       from run_steps s join runs r on r.id = s.run,
         (select coalesce(max(number), 0) + 1 as next from run_attempts where step_id = ?) n
       where s.id = ? and s.status = 'running' and r.status = 'running'
       returning id`,
      started,
      id,
      id,
    ),
    selectStep(run, operation),
  ]);
  const settled = yield* checkStep(run, operation, id, row);
  if (settled !== undefined) return settled;
  if (attempt === undefined) return yield* new RunClosed({ run });

  const attemptId = String(attempt["id"]);
  const artifacts: Array<Artifact> = [];
  const counts = yield* work(writer(run, operation, attemptId, artifacts)).pipe(
    Effect.tapError((error) =>
      error instanceof StepFailed ? recordFailure(attemptId, error) : Effect.void,
    ),
  );
  const output = yield* Effect.orDie(
    toJson(AttemptOutput)({ version: 1, attempt: attemptId, artifacts, counts }),
  );
  return yield* accept(run, operation, id, attemptId, output);
});

const recordFailure = (attempt: string, { kind, reason }: StepFailed) =>
  Effect.gen(function* () {
    const database = yield* SqlStore;
    yield* database.batch([
      sql(
        `update run_attempts set status = 'failed', finished_at = ?, failure_kind = ?,
           failure_reason = ? where id = ? and status = 'running'`,
        yield* now,
        kind,
        reason,
        attempt,
      ),
    ]);
  });

/** Closes every attempt that is still open at a step that has settled. */
const supersede = (id: string, time: string) =>
  sql(
    `update run_attempts set status = 'superseded', finished_at = ?
     where step_id = ? and status = 'running'
       and (select status from run_steps where id = step_id) <> 'running'`,
    time,
    id,
  );

const accept = (run: string, operation: Operation, id: string, attempt: string, output: string) =>
  Effect.gen(function* () {
    const database = yield* SqlStore;
    const time = yield* now;
    const [, , , [row] = []] = yield* database.batch([
      // The one place where a winner is chosen. It changes nothing once the step is settled.
      sql(
        `update run_steps set status = 'accepted', attempt = ?, finished_at = ?
         where id = ? and status = 'running'
           and exists (select 1 from runs where id = run and status = 'running')`,
        attempt,
        time,
        id,
      ),
      sql(
        `update run_attempts set status = 'accepted', finished_at = ?, output = ?
         where id = ? and status = 'running'
           and id = (select attempt from run_steps where id = step_id)`,
        time,
        output,
        attempt,
      ),
      supersede(id, time),
      selectStep(run, operation),
    ]);
    const settled = yield* checkStep(run, operation, id, row);
    return settled ?? (yield* new RunClosed({ run }));
  });

/**
 * Records that a step has no result and will not be tried again. If an attempt has won in the
 * meantime, its outcome stands.
 */
export const giveUp = Effect.fn("Steps.giveUp")(function* (
  frozen: FrozenRun,
  operation: Operation,
  failure: Failure,
) {
  const database = yield* SqlStore;
  const { run } = frozen.value;
  yield* check(Failure, failure);
  const id = yield* identify(frozen, operation);
  const time = yield* now;
  const [, , , [row] = []] = yield* database.batch([
    openStep(run, operation, id, time),
    sql(
      `update run_steps set status = 'failed', finished_at = ?, failure_kind = ?, failure_reason = ?
       where id = ? and status = 'running'
         and exists (select 1 from runs where id = run and status = 'running')`,
      time,
      failure.kind,
      failure.reason,
      id,
    ),
    supersede(id, time),
    selectStep(run, operation),
  ]);
  const settled = yield* checkStep(run, operation, id, row);
  return settled ?? (yield* new RunClosed({ run }));
});

/**
 * Stores what the run will read, once every `acquire` step has settled. A replay does not fetch:
 * its inputs are the documents and failures that the original run recorded.
 */
export const commitInputs = Effect.fn("Steps.commitInputs")(function* (frozen: FrozenRun) {
  const { run, as_of, trigger, series } = frozen.value;
  const existing = yield* readRecord(InputManifest, inputsKey(run));
  if (existing !== undefined) return existing;

  const known: ReadonlyMap<string, InputOutcome> =
    trigger._tag === "replay" ? yield* inputsOf(trigger.of) : yield* acquired(run);
  const inputs: Array<SeriesInput> = [];
  const problems: Array<string> = [];
  for (const { series: key } of series) {
    const outcome = known.get(seriesSubject(key));
    if (outcome === undefined) problems.push(`${seriesSubject(key)} has no document`);
    else inputs.push({ series: key, outcome });
  }
  if (problems.length > 0) return yield* new NotPublishable({ run, problems });
  return yield* commitRecord(InputManifest, inputsKey(run), { version: 1, run, as_of, inputs });
});

const inputsOf = (run: string) =>
  Effect.gen(function* () {
    const original = yield* readRecord(InputManifest, inputsKey(run));
    return new Map(
      original?.value.inputs.map(({ series, outcome }) => [seriesSubject(series), outcome]),
    );
  });

const acquired = (run: string) =>
  Effect.gen(function* () {
    const outcomes = new Map<string, InputOutcome>();
    for (const { row, outcome } of yield* settledSteps(run)) {
      if (row["step"] !== "acquire" || outcome === undefined) continue;
      if (outcome._tag === "failed") {
        outcomes.set(String(row["subject"]), { _tag: "failed", failure: outcome.failure });
        continue;
      }
      const [document, ...others] = outcome.output.artifacts;
      if (document === undefined || others.length > 0) continue;
      outcomes.set(String(row["subject"]), {
        _tag: "stored",
        document: document.object,
        media_type: document.media_type,
        received_at: document.created_at,
      });
    }
    return outcomes;
  });

/** Every step of the run with its outcome. A step that is still running has none. */
export const settledSteps = (run: string) =>
  Effect.gen(function* () {
    const database = yield* SqlStore;
    const [rows = []] = yield* database.batch([
      sql(
        `select run_steps.*, output from run_steps
         left join run_attempts on run_attempts.id = attempt where run = ?`,
        run,
      ),
    ]);
    return yield* Effect.forEach(rows, (row) =>
      Effect.map(outcomeOf(row), (outcome) => ({ row, outcome })),
    );
  });

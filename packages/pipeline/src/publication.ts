// How a run becomes visible. The order is fixed: the manifest, the latest pointer, the database.
// Each write is safe to repeat, so whoever finds an unfinished publication can finish it.
import {
  type Artifact,
  Failure,
  InputManifest,
  LatestRun,
  type ObjectRef,
  type PortfolioResult,
  type RunCounts,
  RunManifest,
  type SeriesResult,
  type StepOutcome,
} from "@bloodstone/contracts";
import { Effect } from "effect";
import { InvalidRecord, NotPublishable, RunClosed, RunNotFound } from "./errors.ts";
import {
  derivedPrefix,
  canonicalPrefix,
  inputsKey,
  latestKey,
  manifestKey,
  rawKey,
  runOfKey,
  runsPrefix,
  segment,
  seriesSubject,
} from "./keys.ts";
import {
  check,
  commitRecord,
  encodeRecord,
  now,
  readObject,
  readRecord,
  type Stored,
} from "./records.ts";
import { type FrozenRun, get } from "./runs.ts";
import { canonicalize, compute, identify, type Operation, settledSteps } from "./steps.ts";
import { ObjectStore, sql, SqlStore } from "./storage.ts";

/** A Worker keeps six connections open at a time. */
const concurrency = 6;

type Order = Pick<LatestRun, "as_of" | "sequence" | "run">;

/** Whether `a` comes after `b`: by cutoff, then by request. The ID only makes the order total. */
export const isNewer = (a: Order, b: Order): boolean => {
  if (a.as_of !== b.as_of) return a.as_of > b.as_of;
  if (a.sequence !== b.sequence) return a.sequence > b.sequence;
  return a.run > b.run;
};

/** Reads everything the plan asks for and either describes it or says what is wrong. */
const verify = Effect.fn("verify")(function* (frozen: FrozenRun) {
  const plan = frozen.value;
  const { run } = plan;
  const objects = yield* ObjectStore;
  const problems: Array<string> = [];
  const inputs = yield* readRecord(InputManifest, inputsKey(run));
  if (inputs === undefined) {
    return yield* new NotPublishable({ run, problems: ["there is no input manifest"] });
  }

  const steps = new Map(
    (yield* settledSteps(run)).map(({ row, outcome }) => [
      `${row["step"]} ${row["subject"]}`,
      { id: row["id"], outcome },
    ]),
  );
  /** Takes the step out, so that what stays at the end was not planned. */
  const outcomeOf = Effect.fnUntraced(function* (operation: Operation) {
    const name = `${operation.step} ${operation.subject}`;
    const step = steps.get(name);
    steps.delete(name);
    if (step?.outcome === undefined) {
      problems.push(`${name} has not finished`);
    } else if (step.id !== (yield* identify(frozen, operation))) {
      problems.push(`${name} read other inputs`);
    }
    return step?.outcome;
  });

  const references: Array<ObjectRef> = [];
  const checkFiles = (
    operation: Operation,
    artifacts: ReadonlyArray<Artifact>,
    prefix: string,
    start: string,
  ) => {
    const name = `${operation.step} ${operation.subject}`;
    const expected = plan.outputs.flatMap(({ step, name }) =>
      step === operation.step ? [name] : [],
    );
    const written = artifacts.map(({ name }) => name);
    if (expected.toSorted().join("\n") !== written.toSorted().join("\n")) {
      problems.push(`${name} wrote [${written.join(", ")}], not [${expected.join(", ")}]`);
    }
    for (const { name: file, object, rows, first, last } of artifacts) {
      if (object.key !== prefix + segment(file)) problems.push(`${name} misplaced ${file}`);
      if ((first === null) !== (last === null) || (first !== null && rows === 0)) {
        problems.push(`${name} has unclear dates in ${file}`);
      }
      if (first !== null && last !== null && (first > last || first < start || last > plan.as_of)) {
        problems.push(`${name} has dates outside the run in ${file}`);
      }
      references.push(object);
    }
  };

  const acquired = new Map(
    inputs.value.inputs.map(({ series, outcome }) => [seriesSubject(series), outcome]),
  );
  if (acquired.size !== plan.series.length) problems.push("the inputs are not the planned series");
  const series: Array<SeriesResult> = [];
  const bySubject = new Map<string, StepOutcome>();
  for (const { series: key } of plan.series) {
    const subject = seriesSubject(key);
    steps.delete(`acquire ${subject}`);
    const input = acquired.get(subject);
    if (input === undefined) {
      problems.push(`${subject} is not in the inputs`);
      continue;
    }
    let outcome: StepOutcome | undefined;
    if (input._tag === "failed") {
      outcome = { _tag: "failed", step: "acquire", failure: input.failure };
    } else {
      const { document } = input;
      const owner = plan.trigger._tag === "replay" ? runOfKey(document.key) : run;
      if (owner === undefined || document.key !== rawKey(owner, key, document.digest)) {
        problems.push(`${subject} has a misplaced document`);
      }
      references.push(document);
      const operation = canonicalize(key, document);
      outcome = yield* outcomeOf(operation);
      if (outcome?._tag === "accepted") {
        const { artifacts, attempt, counts } = outcome.output;
        // Quotes from before the start are needed too, to carry one over a closed first day.
        checkFiles(operation, artifacts, canonicalPrefix(run, key, attempt), "");
        const dated = artifacts.filter(({ first }) => first !== null);
        if (
          counts === null ||
          counts.rows !== counts.accepted + counts.rejected + counts.after_cutoff ||
          dated.some(({ rows }) => rows !== counts.accepted) ||
          (dated.length === 0 && counts.accepted > 0)
        ) {
          problems.push(`${subject} has row counts that do not add up`);
        } else if (counts.accepted === 0 && key.kind !== "splits") {
          problems.push(`${subject} was accepted without rows`);
        }
      }
    }
    if (outcome === undefined) continue;
    bySubject.set(subject, outcome);
    series.push({ series: key, outcome });
  }

  const portfolios: Array<PortfolioResult> = [];
  for (const { job, series: needed } of plan.portfolios) {
    const { portfolio } = job;
    const outcomes = needed.flatMap((key) => bySubject.get(seriesSubject(key)) ?? []);
    const failed = outcomes.find((outcome) => outcome._tag === "failed");
    const operation = compute(
      portfolio,
      outcomes.flatMap((outcome) => (outcome._tag === "accepted" ? [outcome.output] : [])),
    );
    if (failed !== undefined && !steps.has(`compute ${operation.subject}`)) {
      // Nobody tried: a series it needs has failed.
      portfolios.push({ portfolio, outcome: failed });
      continue;
    }
    const outcome = yield* outcomeOf(operation);
    if (outcome?._tag === "accepted") {
      if (failed !== undefined) problems.push(`${portfolio} has results without all its series`);
      const { artifacts, attempt } = outcome.output;
      checkFiles(operation, artifacts, derivedPrefix(run, portfolio, attempt), plan.start);
    }
    if (outcome !== undefined) portfolios.push({ portfolio, outcome });
  }
  for (const name of steps.keys()) problems.push(`${name} was not planned`);

  yield* Effect.forEach(
    references,
    Effect.fnUntraced(function* ({ key, digest, bytes }) {
      const found = yield* objects.head(key);
      if (found === undefined) problems.push(`${key} is missing`);
      else if (found.digest !== digest || found.bytes !== bytes) {
        problems.push(`${key} has other contents`);
      }
    }),
    { concurrency, discard: true },
  );
  if (problems.length > 0) return yield* new NotPublishable({ run, problems });
  return { inputs: inputs.ref, series, portfolios };
});

/**
 * Verifies and publishes a run whose steps have all settled, and returns where it stands. Calling
 * it again finishes a publication that was interrupted. A run without any result fails instead.
 */
export const publish = Effect.fn("Publication.publish")(function* (frozen: FrozenRun) {
  const plan = frozen.value;
  const { run } = plan;
  const existing = yield* readRecord(RunManifest, manifestKey(run));
  if (existing !== undefined) return yield* finish(existing);

  const { status } = yield* get(run);
  if (status._tag !== "running") return yield* new RunClosed({ run });
  const { inputs, series, portfolios } = yield* verify(frozen);
  const failures = portfolios.flatMap(({ outcome }) =>
    outcome._tag === "failed" ? [outcome.failure] : [],
  );
  if (failures.length === portfolios.length) {
    const kind = failures.some((failure) => failure.kind === "system") ? "system" : "data";
    return yield* fail(run, { kind, reason: "no_usable_portfolio" });
  }
  const manifest = yield* commitRecord(RunManifest, manifestKey(run), {
    version: 1,
    run,
    sequence: plan.sequence,
    trigger: plan.trigger,
    start: plan.start,
    as_of: plan.as_of,
    policy: plan.policy,
    engine: plan.engine,
    catalog_revision: plan.catalog_revision,
    planned_at: plan.planned_at,
    finished_at: yield* now,
    completeness: failures.length === 0 ? "complete" : "partial",
    plan: frozen.ref,
    inputs,
    series,
    portfolios,
  });
  return yield* finish(manifest);
});

const finish = (manifest: Stored<RunManifest>) =>
  Effect.gen(function* () {
    yield* promote(manifest);
    yield* recordResult(manifest);
    return yield* get(manifest.value.run);
  });

/** Points latest at the run, unless it is not eligible or a newer one is already there. */
const promote = (manifest: Stored<RunManifest>) =>
  Effect.gen(function* () {
    const { run, sequence, as_of, completeness, trigger } = manifest.value;
    if (completeness !== "complete" || trigger._tag === "replay") return;
    const objects = yield* ObjectStore;
    // Losing a write means that another run won it, so this loop ends.
    while (true) {
      const current = yield* readRecord(LatestRun, latestKey);
      if (current !== undefined && !isNewer(manifest.value, current.value)) return;
      const pointer = yield* encodeRecord(LatestRun, {
        version: 1,
        run,
        sequence,
        as_of,
        manifest: manifest.ref,
        promoted_at: yield* now,
      });
      const written = yield* current === undefined
        ? objects.create(latestKey, pointer)
        : objects.replace(latestKey, current.etag, pointer);
      if (written) return;
    }
  });

const countsOf = ({ series, portfolios }: RunManifest): RunCounts => ({
  portfolios: portfolios.length,
  failed_portfolios: portfolios.filter(({ outcome }) => outcome._tag === "failed").length,
  series: series.length,
  failed_series: series.filter(({ outcome }) => outcome._tag === "failed").length,
  rejected_rows: series.reduce(
    (sum, { outcome }) =>
      sum + (outcome._tag === "accepted" ? (outcome.output.counts?.rejected ?? 0) : 0),
    0,
  ),
});

/** Makes the run's row agree with its manifest, whatever the row says now, or that it exists. */
const recordResult = ({ value, ref }: Stored<RunManifest>) =>
  Effect.gen(function* () {
    const database = yield* SqlStore;
    const { run, sequence, trigger } = value;
    const counts = countsOf(value);
    yield* database.batch([
      sql(
        `insert into runs
           (id, sequence, trigger_kind, scheduled_at, replay_of, request, status, created_at)
         values (?, ?, ?, ?, ?, '', 'running', ?) on conflict do nothing`,
        run,
        sequence,
        trigger._tag,
        trigger._tag === "scheduled" ? trigger.at : null,
        trigger._tag === "replay" ? trigger.of : null,
        value.planned_at,
      ),
      sql(
        `update runs set status = ?, sequence = ?, as_of = ?, plan_digest = ?,
           started_at = coalesce(started_at, ?), finished_at = ?,
           failure_kind = null, failure_reason = null,
           manifest_key = ?, manifest_digest = ?, manifest_bytes = ?,
           portfolios = ?, failed_portfolios = ?, series = ?, failed_series = ?, rejected_rows = ?
         where id = ?`,
        value.completeness,
        sequence,
        value.as_of,
        value.plan.digest,
        value.planned_at,
        value.finished_at,
        ref.key,
        ref.digest,
        ref.bytes,
        counts.portfolios,
        counts.failed_portfolios,
        counts.series,
        counts.failed_series,
        counts.rejected_rows,
        run,
      ),
    ]);
  });

/** Ends a run that will publish nothing. A run that has a manifest did publish, so that stands. */
export const fail = Effect.fn("Publication.fail")(function* (run: string, failure: Failure) {
  yield* check(Failure, failure);
  const manifest = yield* readRecord(RunManifest, manifestKey(run));
  if (manifest !== undefined) return yield* finish(manifest);
  const database = yield* SqlStore;
  yield* database.batch([
    sql(
      `update runs set status = 'failed', finished_at = ?, failure_kind = ?, failure_reason = ?
       where id = ? and status in ('queued', 'running')`,
      yield* now,
      failure.kind,
      failure.reason,
      run,
    ),
  ]);
  return yield* get(run);
});

/**
 * Finishes every publication that stopped after its manifest was written, and restores rows that
 * the database lost. Runs without a manifest are left alone. Returns the runs it repaired and the
 * manifests it could not read.
 */
export const reconcile = Effect.fn("Publication.reconcile")(function* () {
  const objects = yield* ObjectStore;
  const database = yield* SqlStore;
  // The row is written last, so a run whose row has a result is finished.
  const [rows = []] = yield* database.batch([
    sql("select id from runs where status in ('complete', 'partial')"),
  ]);
  const finished = new Set(rows.map((row) => row["id"]));
  const repaired: Array<string> = [];
  const unreadable: Array<string> = [];
  let cursor: string | undefined;
  do {
    const page = yield* objects.list({ prefix: runsPrefix, delimiter: "/", cursor });
    cursor = page.cursor;
    for (const prefix of page.prefixes) {
      const run = runOfKey(prefix);
      if (run === undefined || finished.has(run)) continue;
      yield* Effect.gen(function* () {
        const manifest = yield* readRecord(RunManifest, manifestKey(run));
        if (manifest === undefined) return;
        yield* promote(manifest);
        yield* recordResult(manifest);
        repaired.push(run);
      }).pipe(
        Effect.catchTag("InvalidRecord", ({ key }) => Effect.sync(() => void unreadable.push(key))),
      );
    }
  } while (cursor !== undefined);
  return { repaired, unreadable };
});

/** The pointer to the newest complete run, or undefined before the first one. */
export const latest = Effect.fn("Publication.latest")(function* () {
  return (yield* readRecord(LatestRun, latestKey))?.value;
});

/**
 * The manifest of a run, or of the latest one without an ID. Resolve it once per request and read
 * everything through it, so that one answer never mixes two runs.
 */
export const manifest = Effect.fn("Publication.manifest")(function* (run?: string) {
  const pointer = run === undefined ? yield* latest() : undefined;
  const name = run ?? pointer?.run;
  if (name === undefined) return yield* new RunNotFound({ run: "latest" });
  const found = yield* readRecord(RunManifest, manifestKey(name));
  if (found === undefined) return yield* new RunNotFound({ run: name });
  if (pointer !== undefined && pointer.manifest.digest !== found.ref.digest) {
    return yield* new InvalidRecord({ key: found.ref.key, problem: "wrong checksum" });
  }
  return found.value;
});

/** The bytes of a file that a manifest names, after checking them against it. */
export const read = (file: Pick<Artifact, "object">) => readObject(file.object);

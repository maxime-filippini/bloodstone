// Runs: how one starts, what it is bound to and where it stands.
import {
  type Failure,
  RunPlan,
  RunState,
  type RunStatus,
  StepState,
  Trigger,
} from "@bloodstone/contracts";
import { Effect, Schema } from "effect";
import { PlanRejected, RequestConflict, RunClosed, RunNotFound } from "./errors.ts";
import { inputsKey, planKey, seriesSubject } from "./keys.ts";
import { check, commitRecord, digestOfText, now, readRecord, type Stored } from "./records.ts";
import { ObjectStore, type Row, sql, SqlStore } from "./storage.ts";

export type RunRequest =
  | { readonly _tag: "scheduled"; readonly at: string }
  | { readonly _tag: "manual"; readonly caller: string; readonly key: string }
  | {
      readonly _tag: "replay";
      readonly caller: string;
      readonly key: string;
      readonly of: string;
    };

/** A run whose plan is stored and can no longer change. */
export type FrozenRun = Stored<RunPlan>;

const triggerOf = (request: RunRequest): Trigger => {
  switch (request._tag) {
    case "scheduled":
      return { _tag: "scheduled", at: request.at };
    case "manual":
      return { _tag: "manual" };
    case "replay":
      return { _tag: "replay", of: request.of };
  }
};

/**
 * Records a run, or finds the one that the same request already started. The ID follows from the
 * request, so a caller that lost the answer gets the same run again. Give the Workflow instance
 * this ID too. `parameters` is whatever else the caller asked for: the same idempotency key with
 * other parameters is refused.
 */
export const start = Effect.fn("Runs.start")(function* (options: {
  readonly stage: string;
  readonly request: RunRequest;
  readonly parameters?: string;
}) {
  const { stage, request, parameters = "" } = options;
  const database = yield* SqlStore;
  if (request._tag === "replay") {
    const objects = yield* ObjectStore;
    const inputs = yield* objects.head(inputsKey(request.of));
    if (inputs === undefined) return yield* new RunNotFound({ run: request.of });
  }
  const trigger = triggerOf(request);
  yield* check(Trigger, trigger);
  const source =
    request._tag === "scheduled" ? ["scheduled", request.at] : ["key", request.caller, request.key];
  // The digest also keeps the caller's identity out of the ID.
  const run = `run-${(yield* digestOfText(JSON.stringify([stage, ...source]))).slice(0, 32)}`;
  const asked = yield* digestOfText(JSON.stringify([trigger, parameters]));

  const [inserted = [], [row] = []] = yield* database.batch([
    sql(
      `insert into runs
         (id, sequence, trigger_kind, scheduled_at, replay_of, request, status, created_at)
       select ?, coalesce(max(sequence), 0) + 1, ?, ?, ?, ?, 'queued', ? from runs where true
       on conflict do nothing returning id`,
      run,
      trigger._tag,
      trigger._tag === "scheduled" ? trigger.at : null,
      trigger._tag === "replay" ? trigger.of : null,
      asked,
      yield* now,
    ),
    sql("select * from runs where id = ?", run),
  ]);
  if (row?.["request"] !== asked) return yield* new RequestConflict({ run });
  return { state: yield* runState(row), created: inserted.length > 0 };
});

const problemsOf = (plan: RunPlan, state: RunState): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  const repeated = (what: string, names: ReadonlyArray<string>) => {
    if (new Set(names).size !== names.length) problems.push(`${what} repeat`);
  };
  if (plan.run !== state.run) problems.push("the plan names another run");
  if (plan.sequence !== state.sequence) problems.push("the plan has another sequence");
  if (JSON.stringify(plan.trigger) !== JSON.stringify(state.trigger)) {
    problems.push("the plan has another trigger");
  }
  if (plan.start > plan.as_of) problems.push("the start is after the cutoff");
  if (plan.portfolios.length === 0) problems.push("there is no portfolio");

  const series = plan.series.map(({ series }) => seriesSubject(series));
  const planned = new Set(series);
  const needed = new Set(
    plan.portfolios.flatMap(({ series }) => series.map((key) => seriesSubject(key))),
  );
  repeated("series", series);
  repeated(
    "portfolios",
    plan.portfolios.map(({ job }) => job.portfolio),
  );
  repeated(
    "outputs",
    plan.outputs.map(({ step, name }) => `${step} ${name}`),
  );
  for (const subject of needed) {
    if (!planned.has(subject)) problems.push(`${subject} is needed but not planned`);
  }
  for (const subject of planned) {
    if (!needed.has(subject)) problems.push(`${subject} is planned but not needed`);
  }
  for (const { job } of plan.portfolios) {
    if (job.run !== plan.run || job.as_of !== plan.as_of || job.policy !== plan.policy) {
      problems.push(`the job of ${job.portfolio} disagrees with the plan`);
    }
  }
  if (plan.outputs.some(({ step }) => step === "acquire")) {
    problems.push("acquire has fixed outputs");
  }
  for (const step of ["canonicalize", "compute"]) {
    if (!plan.outputs.some((output) => output.step === step)) {
      problems.push(`${step} has no outputs`);
    }
  }
  return problems;
};

/**
 * Stores the plan before anything is fetched. If the run already has one, that one stands and is
 * returned: a retry may have seen a newer catalog.
 */
export const freeze = Effect.fn("Runs.freeze")(function* (plan: RunPlan) {
  const database = yield* SqlStore;
  const state = yield* get(plan.run);
  if (state.status._tag === "failed") return yield* new RunClosed({ run: plan.run });

  const existing = yield* readRecord(RunPlan, planKey(plan.run));
  if (existing === undefined) {
    const problems = problemsOf(plan, state);
    if (problems.length > 0) return yield* new PlanRejected({ problems });
  }
  const frozen: FrozenRun = existing ?? (yield* commitRecord(RunPlan, planKey(plan.run), plan));
  yield* database.batch([
    sql(
      `update runs set status = 'running', started_at = ?, as_of = ?, plan_digest = ?, sequence = ?
       where id = ? and status = 'queued'`,
      yield* now,
      frozen.value.as_of,
      frozen.ref.digest,
      frozen.value.sequence,
      plan.run,
    ),
  ]);
  return frozen;
});

/** Reads the stored plan, for a step that starts in a new isolate. */
export const open = Effect.fn("Runs.open")(function* (run: string) {
  const frozen: FrozenRun | undefined = yield* readRecord(RunPlan, planKey(run));
  return frozen ?? (yield* new RunNotFound({ run }));
});

export const get = Effect.fn("Runs.get")(function* (run: string) {
  const database = yield* SqlStore;
  const [[row] = []] = yield* database.batch([sql("select * from runs where id = ?", run)]);
  if (row === undefined) return yield* new RunNotFound({ run });
  return yield* runState(row);
});

/** Runs from the newest request to the oldest. Pass the last sequence of a page to get the next. */
export const list = Effect.fn("Runs.list")(function* (options: {
  readonly limit: number;
  readonly before?: number | undefined;
}) {
  const database = yield* SqlStore;
  const [rows = []] = yield* database.batch([
    sql(
      "select * from runs where sequence < ? order by sequence desc limit ?",
      options.before ?? Number.MAX_SAFE_INTEGER,
      options.limit,
    ),
  ]);
  return yield* Effect.forEach(rows, runState);
});

/** Every step the run has started, in the order it started them. */
export const steps = Effect.fn("Runs.steps")(function* (run: string) {
  const database = yield* SqlStore;
  const [rows = []] = yield* database.batch([
    sql(
      `select *, (select count(*) from run_attempts where step_id = run_steps.id) as attempts
       from run_steps where run = ? order by started_at, step, subject`,
      run,
    ),
  ]);
  return yield* Effect.forEach(rows, (row) =>
    decodeRow(StepState, {
      step: row["step"],
      subject: row["subject"],
      attempts: row["attempts"],
      started_at: row["started_at"],
      status: {
        _tag: row["status"],
        ...(row["status"] !== "running" && { finished_at: row["finished_at"] }),
        ...(row["status"] === "accepted" && { attempt: row["attempt"] }),
        ...(row["status"] === "failed" && { failure: failureOf(row) }),
      },
    }),
  );
});

/** Only this package writes these rows, so one that breaks the contract is a defect. */
const decodeRow = <A>(schema: Schema.Codec<A, unknown>, value: unknown) =>
  Effect.orDie(Schema.decodeUnknownEffect(schema)(value, { onExcessProperty: "error" }));

export const failureOf = (row: Row): unknown => ({
  kind: row["failure_kind"],
  reason: row["failure_reason"],
});

const statusOf = (row: Row): unknown => {
  const _tag = row["status"] as RunStatus["_tag"];
  const finished_at = row["finished_at"];
  switch (_tag) {
    case "queued":
      return { _tag };
    case "running":
      return { _tag, started_at: row["started_at"] };
    case "failed":
      return { _tag, finished_at, failure: failureOf(row) as Failure };
    default:
      return {
        _tag,
        finished_at,
        counts: {
          portfolios: row["portfolios"],
          failed_portfolios: row["failed_portfolios"],
          series: row["series"],
          failed_series: row["failed_series"],
          rejected_rows: row["rejected_rows"],
        },
        manifest: {
          key: row["manifest_key"],
          digest: row["manifest_digest"],
          bytes: row["manifest_bytes"],
        },
      };
  }
};

const runState = (row: Row) =>
  decodeRow(RunState, {
    version: 1,
    run: row["id"],
    sequence: row["sequence"],
    trigger: {
      _tag: row["trigger_kind"],
      ...(row["trigger_kind"] === "scheduled" && { at: row["scheduled_at"] }),
      ...(row["trigger_kind"] === "replay" && { of: row["replay_of"] }),
    },
    created_at: row["created_at"],
    as_of: row["as_of"],
    status: statusOf(row),
  });

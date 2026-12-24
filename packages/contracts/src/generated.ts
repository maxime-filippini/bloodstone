// Generated from packages/contracts/blood by `pnpm --filter @bloodstone/contracts run generate`.
// Do not edit.
import { Schema } from "effect";
import * as Checks from "./checks.ts";

/** How a quantile between two observed returns is read. */
export const Interpolation = Schema.Literals(["linear"]).annotate({ identifier: "Interpolation" });
export type Interpolation = typeof Interpolation.Type;

/** A value-at-risk model with every setting it depends on. */
export const Model = Schema.TaggedUnion({
  historical_simulation: {
    confidence: Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThan(1.0)),
    window: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
    interpolation: Interpolation,
  },
  gaussian_ewma: {
    confidence: Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThan(1.0)),
    mean: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(-1.7976931348623157e308), Schema.isLessThanOrEqualTo(1.7976931348623157e308)),
    decay: Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThan(1.0)),
    backcast: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  },
}).annotate({ identifier: "Model" });
export type Model = typeof Model.Type;

export const Holding = Schema.TaggedUnion({
  security: {
    asset: Schema.String.check(Schema.isNonEmpty()),
    quantity: Schema.String.check(Checks.isQuantity),
  },
  cash: {
    currency: Schema.String.check(Checks.isCurrency),
    amount: Schema.String.check(Checks.isDecimal),
  },
}).annotate({ identifier: "Holding" });
export type Holding = typeof Holding.Type;

/** Everything the portfolio holds from the close of `date`, replacing any earlier snapshot. */
export const Snapshot = Schema.Struct({
  date: Schema.String.check(Checks.isCalendarDate),
  holdings: Schema.Array(Holding),
}).annotate({ identifier: "Snapshot" });
export type Snapshot = typeof Snapshot.Type;

/** The frozen inputs of one portfolio's calculation. Provider data travels separately, as bytes. */
export const Job = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String.check(Schema.isNonEmpty()),
  portfolio: Schema.String.check(Schema.isNonEmpty()),
  /** The version of the financial conventions to apply. */
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  base_currency: Schema.String.check(Checks.isCurrency),
  /** The last complete UTC day whose data may be used. */
  as_of: Schema.String.check(Checks.isCalendarDate),
  planned_at: Schema.String.check(Checks.isInstant),
  snapshots: Schema.Array(Snapshot),
  models: Schema.Array(Model),
}).annotate({ identifier: "Job" });
export type Job = typeof Job.Type;

/** Why an origin has no quantile. */
export const MissingQuantile = Schema.Literals(["insufficient_history", "zero_volatility"]).annotate({ identifier: "MissingQuantile" });
export type MissingQuantile = typeof MissingQuantile.Type;

export const Quantile = Schema.TaggedUnion({
  /** A signed return, so a loss is negative. */
  value: {
    value: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(-1.7976931348623157e308), Schema.isLessThanOrEqualTo(1.7976931348623157e308)),
  },
  missing: {
    reason: MissingQuantile,
  },
}).annotate({ identifier: "Quantile" });
export type Quantile = typeof Quantile.Type;

/**
 * The estimate made at the close of `origin` for the return ending on `target`, the next
 * portfolio date. The latest origin has a null target.
 */
export const Forecast = Schema.Struct({
  origin: Schema.String.check(Checks.isCalendarDate),
  target: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  quantile: Quantile,
}).annotate({ identifier: "Forecast" });
export type Forecast = typeof Forecast.Type;

export const ModelForecasts = Schema.Struct({
  model: Model,
  forecasts: Schema.Array(Forecast),
}).annotate({ identifier: "ModelForecasts" });
export type ModelForecasts = typeof ModelForecasts.Type;

/** Why a job has no result. */
export const JobError = Schema.TaggedUnion({
  /** The engine does not know this version of the job. */
  unsupported_version: {
    found: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  },
  /** No provider symbol is registered for the asset. */
  missing_route: {
    asset: Schema.String.check(Schema.isNonEmpty()),
  },
  /** No row of the series was accepted. */
  no_usable_observations: {
    subject: Schema.String.check(Schema.isNonEmpty()),
  },
  /** The engine stopped on a defect. Its instance was discarded. */
  engine_trap: {},
}).annotate({ identifier: "JobError" });
export type JobError = typeof JobError.Type;

export const Outcome = Schema.TaggedUnion({
  complete: {
    forecasts: Schema.Array(ModelForecasts),
  },
  failed: {
    error: JobError,
  },
}).annotate({ identifier: "Outcome" });
export type Outcome = typeof Outcome.Type;

/** What one job produced. */
export const JobResult = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String.check(Schema.isNonEmpty()),
  portfolio: Schema.String.check(Schema.isNonEmpty()),
  /** The build of the engine that ran the job. */
  engine: Schema.String.check(Schema.isNonEmpty()),
  finished_at: Schema.String.check(Checks.isInstant),
  outcome: Outcome,
}).annotate({ identifier: "JobResult" });
export type JobResult = typeof JobResult.Type;

/** What started a run. */
export const Trigger = Schema.TaggedUnion({
  scheduled: {
    at: Schema.String.check(Checks.isInstant),
  },
  manual: {},
  /** Computes again from the stored inputs of another run. It never becomes the latest run. */
  replay: {
    of: Schema.String.check(Schema.isNonEmpty()),
  },
}).annotate({ identifier: "Trigger" });
export type Trigger = typeof Trigger.Type;

/** One object in storage and what it must contain. */
export const ObjectRef = Schema.Struct({
  key: Schema.String.check(Schema.isNonEmpty()),
  digest: Schema.String.check(Checks.isDigest),
  bytes: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
}).annotate({ identifier: "ObjectRef" });
export type ObjectRef = typeof ObjectRef.Type;

export const FailureKind = Schema.Literals(["data", "system"]).annotate({ identifier: "FailureKind" });
export type FailureKind = typeof FailureKind.Type;

export const Failure = Schema.Struct({
  kind: FailureKind,
  reason: Schema.String.check(Checks.isCode),
}).annotate({ identifier: "Failure" });
export type Failure = typeof Failure.Type;

export const Step = Schema.Literals(["acquire", "canonicalize", "compute"]).annotate({ identifier: "Step" });
export type Step = typeof Step.Type;

export const SeriesKind = Schema.Literals(["prices", "fx", "splits"]).annotate({ identifier: "SeriesKind" });
export type SeriesKind = typeof SeriesKind.Type;

/** One series of one provider. The subject is an asset or a currency pair. */
export const SeriesKey = Schema.Struct({
  provider: Schema.String.check(Schema.isNonEmpty()),
  kind: SeriesKind,
  subject: Schema.String.check(Schema.isNonEmpty()),
}).annotate({ identifier: "SeriesKey" });
export type SeriesKey = typeof SeriesKey.Type;

export const PlannedAsset = Schema.Struct({
  asset: Schema.String.check(Schema.isNonEmpty()),
  currency: Schema.String.check(Checks.isCurrency),
  /** The name of the calendar of its market. */
  calendar: Schema.String.check(Schema.isNonEmpty()),
}).annotate({ identifier: "PlannedAsset" });
export type PlannedAsset = typeof PlannedAsset.Type;

/** Open Monday to Friday between two dates, except on the closures. */
export const PlannedCalendar = Schema.Struct({
  name: Schema.String.check(Schema.isNonEmpty()),
  start: Schema.String.check(Checks.isCalendarDate),
  end: Schema.String.check(Checks.isCalendarDate),
  closures: Schema.Array(Schema.String.check(Checks.isCalendarDate)),
}).annotate({ identifier: "PlannedCalendar" });
export type PlannedCalendar = typeof PlannedCalendar.Type;

export const PlannedSeries = Schema.Struct({
  series: SeriesKey,
  /** What the provider calls the subject. */
  symbol: Schema.String.check(Schema.isNonEmpty()),
}).annotate({ identifier: "PlannedSeries" });
export type PlannedSeries = typeof PlannedSeries.Type;

export const PlannedPortfolio = Schema.Struct({
  job: Job,
  /** The series it cannot do without. */
  series: Schema.Array(SeriesKey),
}).annotate({ identifier: "PlannedPortfolio" });
export type PlannedPortfolio = typeof PlannedPortfolio.Type;

export const PlannedOutput = Schema.Struct({
  step: Step,
  /** The file name, such as `forecasts.json`. */
  name: Schema.String.check(Schema.isNonEmpty()),
}).annotate({ identifier: "PlannedOutput" });
export type PlannedOutput = typeof PlannedOutput.Type;

/** Everything a run depends on, fixed before it fetches anything. */
export const RunPlan = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String.check(Schema.isNonEmpty()),
  /** The order in which runs were requested. It breaks a tie between equal cutoffs. */
  sequence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  trigger: Trigger,
  planned_at: Schema.String.check(Checks.isInstant),
  /** The first date whose results are wanted. */
  start: Schema.String.check(Checks.isCalendarDate),
  /** The last complete UTC day whose data may be used. */
  as_of: Schema.String.check(Checks.isCalendarDate),
  catalog_revision: Schema.String.check(Schema.isNonEmpty()),
  /** The version of the financial conventions to apply. */
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  /** The build of the engine that must do the work. */
  engine: Schema.String.check(Schema.isNonEmpty()),
  assets: Schema.Array(PlannedAsset),
  calendars: Schema.Array(PlannedCalendar),
  /** The calendar of every currency pair, by name. */
  fx_calendar: Schema.String.check(Schema.isNonEmpty()),
  series: Schema.Array(PlannedSeries),
  portfolios: Schema.Array(PlannedPortfolio),
  /** What each `Canonicalize` and `Compute` step has to write. */
  outputs: Schema.Array(PlannedOutput),
}).annotate({ identifier: "RunPlan" });
export type RunPlan = typeof RunPlan.Type;

export const InputOutcome = Schema.TaggedUnion({
  stored: {
    document: ObjectRef,
    media_type: Schema.String.check(Schema.isNonEmpty()),
    received_at: Schema.String.check(Checks.isInstant),
  },
  failed: {
    failure: Failure,
  },
}).annotate({ identifier: "InputOutcome" });
export type InputOutcome = typeof InputOutcome.Type;

export const SeriesInput = Schema.Struct({
  series: SeriesKey,
  outcome: InputOutcome,
}).annotate({ identifier: "SeriesInput" });
export type SeriesInput = typeof SeriesInput.Type;

/** What the run read. A replay names the documents of the run it repeats. */
export const InputManifest = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String.check(Schema.isNonEmpty()),
  as_of: Schema.String.check(Checks.isCalendarDate),
  inputs: Schema.Array(SeriesInput),
}).annotate({ identifier: "InputManifest" });
export type InputManifest = typeof InputManifest.Type;

/** One file that an attempt wrote. */
export const Artifact = Schema.Struct({
  name: Schema.String.check(Schema.isNonEmpty()),
  object: ObjectRef,
  media_type: Schema.String.check(Schema.isNonEmpty()),
  /** When its bytes were complete. For a provider document, when it was received. */
  created_at: Schema.String.check(Checks.isInstant),
  rows: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  /** The dates of the first and last rows. Null without dated rows. */
  first: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  last: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
}).annotate({ identifier: "Artifact" });
export type Artifact = typeof Artifact.Type;

/** `rows` is the sum of the other three. */
export const RowCounts = Schema.Struct({
  rows: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  accepted: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  rejected: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  after_cutoff: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
}).annotate({ identifier: "RowCounts" });
export type RowCounts = typeof RowCounts.Type;

/** Everything the attempt that won its step wrote. */
export const AttemptOutput = Schema.Struct({
  version: Schema.Literal(1),
  attempt: Schema.String.check(Schema.isNonEmpty()),
  artifacts: Schema.Array(Artifact),
  /** What became of the rows of a provider document. Null for the other steps. */
  counts: Schema.NullOr(RowCounts),
}).annotate({ identifier: "AttemptOutput" });
export type AttemptOutput = typeof AttemptOutput.Type;

export const Completeness = Schema.Literals(["complete", "partial"]).annotate({ identifier: "Completeness" });
export type Completeness = typeof Completeness.Type;

export const StepOutcome = Schema.TaggedUnion({
  accepted: {
    output: AttemptOutput,
  },
  failed: {
    step: Step,
    failure: Failure,
  },
}).annotate({ identifier: "StepOutcome" });
export type StepOutcome = typeof StepOutcome.Type;

export const SeriesResult = Schema.Struct({
  series: SeriesKey,
  outcome: StepOutcome,
}).annotate({ identifier: "SeriesResult" });
export type SeriesResult = typeof SeriesResult.Type;

export const PortfolioResult = Schema.Struct({
  portfolio: Schema.String.check(Schema.isNonEmpty()),
  outcome: StepOutcome,
}).annotate({ identifier: "PortfolioResult" });
export type PortfolioResult = typeof PortfolioResult.Type;

/** What a run published. It is written last, so its existence means that everything in it exists. */
export const RunManifest = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String.check(Schema.isNonEmpty()),
  sequence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  trigger: Trigger,
  start: Schema.String.check(Checks.isCalendarDate),
  as_of: Schema.String.check(Checks.isCalendarDate),
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  engine: Schema.String.check(Schema.isNonEmpty()),
  catalog_revision: Schema.String.check(Schema.isNonEmpty()),
  planned_at: Schema.String.check(Checks.isInstant),
  finished_at: Schema.String.check(Checks.isInstant),
  completeness: Completeness,
  plan: ObjectRef,
  inputs: ObjectRef,
  series: Schema.Array(SeriesResult),
  portfolios: Schema.Array(PortfolioResult),
}).annotate({ identifier: "RunManifest" });
export type RunManifest = typeof RunManifest.Type;

/** The complete run that readers get by default. */
export const LatestRun = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String.check(Schema.isNonEmpty()),
  sequence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  as_of: Schema.String.check(Checks.isCalendarDate),
  manifest: ObjectRef,
  promoted_at: Schema.String.check(Checks.isInstant),
}).annotate({ identifier: "LatestRun" });
export type LatestRun = typeof LatestRun.Type;

export const RunCounts = Schema.Struct({
  portfolios: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  failed_portfolios: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  series: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  failed_series: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  rejected_rows: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
}).annotate({ identifier: "RunCounts" });
export type RunCounts = typeof RunCounts.Type;

export const RunStatus = Schema.TaggedUnion({
  queued: {},
  running: {
    started_at: Schema.String.check(Checks.isInstant),
  },
  complete: {
    finished_at: Schema.String.check(Checks.isInstant),
    counts: RunCounts,
    manifest: ObjectRef,
  },
  partial: {
    finished_at: Schema.String.check(Checks.isInstant),
    counts: RunCounts,
    manifest: ObjectRef,
  },
  /** Nothing was published. */
  failed: {
    finished_at: Schema.String.check(Checks.isInstant),
    failure: Failure,
  },
}).annotate({ identifier: "RunStatus" });
export type RunStatus = typeof RunStatus.Type;

/** Where a run stands. */
export const RunState = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String.check(Schema.isNonEmpty()),
  sequence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  trigger: Trigger,
  created_at: Schema.String.check(Checks.isInstant),
  /** Null until the plan is fixed. */
  as_of: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  status: RunStatus,
}).annotate({ identifier: "RunState" });
export type RunState = typeof RunState.Type;

export const StepStatus = Schema.TaggedUnion({
  running: {},
  accepted: {
    finished_at: Schema.String.check(Checks.isInstant),
    attempt: Schema.String.check(Schema.isNonEmpty()),
  },
  failed: {
    finished_at: Schema.String.check(Checks.isInstant),
    failure: Failure,
  },
}).annotate({ identifier: "StepStatus" });
export type StepStatus = typeof StepStatus.Type;

/** Where one step of a run stands. */
export const StepState = Schema.Struct({
  step: Step,
  /** The portfolio, or the series as `provider/kind/subject`. */
  subject: Schema.String.check(Schema.isNonEmpty()),
  attempts: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  started_at: Schema.String.check(Checks.isInstant),
  status: StepStatus,
}).annotate({ identifier: "StepState" });
export type StepState = typeof StepState.Type;

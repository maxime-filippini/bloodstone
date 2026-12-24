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

/** What the Parquet files of one portfolio say about where their rows come from. */
export const DatasetHeader = Schema.Struct({
  version: Schema.Literal(1),
  run: Schema.String.check(Schema.isNonEmpty()),
  portfolio: Schema.String.check(Schema.isNonEmpty()),
  /** The version of the financial conventions that were applied. */
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  base_currency: Schema.String.check(Checks.isCurrency),
  /** The last complete UTC day whose data was used. */
  as_of: Schema.String.check(Checks.isCalendarDate),
  /** The build of the engine that computed the rows. */
  engine: Schema.String.check(Schema.isNonEmpty()),
  /** The models of the forecasts and backtests, in the order of their rows. No two of one kind. */
  models: Schema.Array(Model),
}).annotate({ identifier: "DatasetHeader" });
export type DatasetHeader = typeof DatasetHeader.Type;

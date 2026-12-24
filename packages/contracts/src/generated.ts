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

/** Whose format the document has. */
export const Provider = Schema.Literals(["eodhd"]).annotate({ identifier: "Provider" });
export type Provider = typeof Provider.Type;

/** What was asked of the provider. The document does not say it. */
export const Series = Schema.TaggedUnion({
  prices: {
    asset: Schema.String.check(Schema.isNonEmpty()),
  },
  /** One unit of `base` buys the rate in `quote`. */
  fx_rates: {
    base: Schema.String.check(Checks.isCurrency),
    quote: Schema.String.check(Checks.isCurrency),
  },
  splits: {
    asset: Schema.String.check(Schema.isNonEmpty()),
  },
}).annotate({ identifier: "Series" });
export type Series = typeof Series.Type;

/** How to read one provider document. The document itself travels beside it, as bytes. */
export const NormalizationRequest = Schema.Struct({
  version: Schema.Literal(1),
  /** The version of the financial conventions to apply. */
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  provider: Provider,
  series: Series,
  /** The last complete UTC day whose data may be used. */
  as_of: Schema.String.check(Checks.isCalendarDate),
}).annotate({ identifier: "NormalizationRequest" });
export type NormalizationRequest = typeof NormalizationRequest.Type;

/** In the order they are checked. A row gets the first one that applies. */
export const RejectionReason = Schema.Literals(["invalid_date", "missing_close", "invalid_close", "invalid_field", "invalid_ratio", "duplicate_date", "conflicting_date"]).annotate({ identifier: "RejectionReason" });
export type RejectionReason = typeof RejectionReason.Type;

export const Rejection = Schema.Struct({
  /** The position in the provider's array, from 0. */
  index: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  reason: RejectionReason,
}).annotate({ identifier: "Rejection" });
export type Rejection = typeof Rejection.Type;

export const RejectionCounts = Schema.Struct({
  invalid_date: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  missing_close: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  invalid_close: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  invalid_field: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  invalid_ratio: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  duplicate_date: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  conflicting_date: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
}).annotate({ identifier: "RejectionCounts" });
export type RejectionCounts = typeof RejectionCounts.Type;

/** `rows` is the sum of `accepted`, `rejected` and `after_cutoff`. */
export const ObservationSummary = Schema.Struct({
  rows: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  accepted: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  rejected: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  /** Rows dated after `as_of`, which are set aside without any other check. */
  after_cutoff: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  rejected_by_reason: RejectionCounts,
  /** The first 100 rejected rows, in source order. */
  rejections: Schema.Array(Rejection),
}).annotate({ identifier: "ObservationSummary" });
export type ObservationSummary = typeof ObservationSummary.Type;

export const DocumentProblem = Schema.TaggedUnion({
  too_many_bytes: {
    limit: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  },
  too_many_rows: {
    limit: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  },
  /** Not one complete JSON value in UTF-8. `offset` is the byte where reading stopped. */
  invalid_json: {
    offset: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  },
  /** JSON, but not a list of rows. Providers answer some errors with an object. */
  not_an_array: {},
}).annotate({ identifier: "DocumentProblem" });
export type DocumentProblem = typeof DocumentProblem.Type;

export const NormalizationOutcome = Schema.TaggedUnion({
  /** Canonical rows exist. A list of splits may be empty. */
  accepted: {
    summary: ObservationSummary,
  },
  /** The document was read, but no price or rate in it was accepted. The series fails. */
  no_usable_observations: {
    summary: ObservationSummary,
  },
  /** The document could not be read, so none of its rows were judged. The series fails. */
  unreadable_document: {
    problem: DocumentProblem,
  },
}).annotate({ identifier: "NormalizationOutcome" });
export type NormalizationOutcome = typeof NormalizationOutcome.Type;

/** What became of one provider document. */
export const NormalizationReport = Schema.Struct({
  version: Schema.Literal(1),
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  provider: Provider,
  series: Series,
  as_of: Schema.String.check(Checks.isCalendarDate),
  outcome: NormalizationOutcome,
}).annotate({ identifier: "NormalizationReport" });
export type NormalizationReport = typeof NormalizationReport.Type;

/** A daily bar with the raw close. Null means that the provider gave no value. */
export const PriceRow = Schema.Struct({
  date: Schema.String.check(Checks.isCalendarDate),
  open: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308))),
  high: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308))),
  low: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308))),
  close: Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308)),
  adjusted_close: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308))),
  volume: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308))),
}).annotate({ identifier: "PriceRow" });
export type PriceRow = typeof PriceRow.Type;

export const FxRateRow = Schema.Struct({
  date: Schema.String.check(Checks.isCalendarDate),
  rate: Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308)),
}).annotate({ identifier: "FxRateRow" });
export type FxRateRow = typeof FxRateRow.Type;

export const SplitRow = Schema.Struct({
  /** The ex-date. */
  date: Schema.String.check(Checks.isCalendarDate),
  /** New shares per old share. */
  ratio: Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308)),
}).annotate({ identifier: "SplitRow" });
export type SplitRow = typeof SplitRow.Type;

export const Observations = Schema.TaggedUnion({
  prices: {
    asset: Schema.String.check(Schema.isNonEmpty()),
    rows: Schema.Array(PriceRow),
  },
  /** One unit of `base` buys `rate` units of `quote`. */
  fx_rates: {
    base: Schema.String.check(Checks.isCurrency),
    quote: Schema.String.check(Checks.isCurrency),
    rows: Schema.Array(FxRateRow),
  },
  splits: {
    asset: Schema.String.check(Schema.isNonEmpty()),
    rows: Schema.Array(SplitRow),
  },
}).annotate({ identifier: "Observations" });
export type Observations = typeof Observations.Type;

/** The accepted observations of one series, one per date, in date order. */
export const CanonicalRows = Schema.Struct({
  version: Schema.Literal(1),
  provider: Provider,
  observations: Observations,
}).annotate({ identifier: "CanonicalRows" });
export type CanonicalRows = typeof CanonicalRows.Type;

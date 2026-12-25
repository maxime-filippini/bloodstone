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

export const PortfolioRequest = Schema.Struct({
  portfolio: Schema.String.check(Schema.isNonEmpty()),
  base_currency: Schema.String.check(Checks.isCurrency),
  /** The first day of the range. Null starts at the first snapshot. */
  start: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  snapshots: Schema.Array(Snapshot),
}).annotate({ identifier: "PortfolioRequest" });
export type PortfolioRequest = typeof PortfolioRequest.Type;

export const Asset = Schema.Struct({
  asset: Schema.String.check(Schema.isNonEmpty()),
  market: Schema.String.check(Schema.isNonEmpty()),
  /** The currency of its quotes. */
  currency: Schema.String.check(Checks.isCurrency),
}).annotate({ identifier: "Asset" });
export type Asset = typeof Asset.Type;

/**
 * Open Monday to Friday except on `closures`. It says nothing about a day outside `first` to
 * `last`.
 */
export const Calendar = Schema.Struct({
  first: Schema.String.check(Checks.isCalendarDate),
  last: Schema.String.check(Checks.isCalendarDate),
  closures: Schema.Array(Schema.String.check(Checks.isCalendarDate)),
}).annotate({ identifier: "Calendar" });
export type Calendar = typeof Calendar.Type;

export const Market = Schema.Struct({
  market: Schema.String.check(Schema.isNonEmpty()),
  calendar: Calendar,
}).annotate({ identifier: "Market" });
export type Market = typeof Market.Type;

/** Its rate is the number of units of `quote` that one unit of `base` buys. */
export const Pair = Schema.Struct({
  base: Schema.String.check(Checks.isCurrency),
  quote: Schema.String.check(Checks.isCurrency),
}).annotate({ identifier: "Pair" });
export type Pair = typeof Pair.Type;

export const Catalog = Schema.Struct({
  assets: Schema.Array(Asset),
  markets: Schema.Array(Market),
  /** The one calendar of every currency pair. */
  fx: Calendar,
  /** The pairs that a provider can supply. */
  pairs: Schema.Array(Pair),
}).annotate({ identifier: "Catalog" });
export type Catalog = typeof Catalog.Type;

/** Portfolios to value to the same cutoff, with the one catalog revision they all use. */
export const PlanRequest = Schema.Struct({
  version: Schema.Literal(1),
  /** The version of the financial conventions to apply. */
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  /** The last complete UTC day whose data may be used. */
  as_of: Schema.String.check(Checks.isCalendarDate),
  portfolios: Schema.Array(PortfolioRequest),
  catalog: Catalog,
}).annotate({ identifier: "PlanRequest" });
export type PlanRequest = typeof PlanRequest.Type;

/** How every amount in `currency` becomes the base currency. */
export const Conversion = Schema.Struct({
  currency: Schema.String.check(Checks.isCurrency),
  pair: Pair,
  /** Whether to use the reciprocal of each rate, because only the opposite pair is available. */
  inverted: Schema.Boolean,
}).annotate({ identifier: "Conversion" });
export type Conversion = typeof Conversion.Type;

/** The frozen inputs of one portfolio's returns, with only the part of the catalog that it uses. */
export const Plan = Schema.Struct({
  version: Schema.Literal(1),
  portfolio: Schema.String.check(Schema.isNonEmpty()),
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  base_currency: Schema.String.check(Checks.isCurrency),
  /** The first day of the range. The base date is the first portfolio date from here. */
  start: Schema.String.check(Checks.isCalendarDate),
  as_of: Schema.String.check(Checks.isCalendarDate),
  /** The snapshots in force on some day of the range, by date. The first may be older than it. */
  snapshots: Schema.Array(Snapshot),
  assets: Schema.Array(Asset),
  markets: Schema.Array(Market),
  /** Null when the portfolio needs neither rates nor the dates of the FX calendar. */
  fx: Schema.NullOr(Calendar),
  conversions: Schema.Array(Conversion),
}).annotate({ identifier: "Plan" });
export type Plan = typeof Plan.Type;

/** Why one portfolio was not planned or valued. */
export const PortfolioError = Schema.TaggedUnion({
  /** No snapshot is dated on or before the cutoff. */
  no_snapshot: {},
  /** The range starts after the cutoff. */
  empty_range: {
    start: Schema.String.check(Checks.isCalendarDate),
    as_of: Schema.String.check(Checks.isCalendarDate),
  },
  duplicate_snapshot: {
    date: Schema.String.check(Checks.isCalendarDate),
  },
  /** Two holdings of one asset in the snapshot of `date`. */
  duplicate_holding: {
    date: Schema.String.check(Checks.isCalendarDate),
    asset: Schema.String.check(Schema.isNonEmpty()),
  },
  /** Two amounts in one currency in the snapshot of `date`. */
  duplicate_cash: {
    date: Schema.String.check(Checks.isCalendarDate),
    currency: Schema.String.check(Checks.isCurrency),
  },
  unknown_asset: {
    date: Schema.String.check(Checks.isCalendarDate),
    asset: Schema.String.check(Schema.isNonEmpty()),
  },
  unknown_market: {
    asset: Schema.String.check(Schema.isNonEmpty()),
    market: Schema.String.check(Schema.isNonEmpty()),
  },
  /** The amount is beyond the largest `f64`. */
  amount_too_large: {
    date: Schema.String.check(Checks.isCalendarDate),
    currency: Schema.String.check(Checks.isCurrency),
  },
  /** Neither the pair of these currencies nor its opposite is available. */
  missing_pair: {
    currency: Schema.String.check(Checks.isCurrency),
    base_currency: Schema.String.check(Checks.isCurrency),
  },
  /** The calendar of the market does not say whether `date` was open. */
  market_not_covered: {
    market: Schema.String.check(Schema.isNonEmpty()),
    date: Schema.String.check(Checks.isCalendarDate),
  },
  /** Nor does the FX calendar. */
  fx_not_covered: {
    date: Schema.String.check(Checks.isCalendarDate),
  },
  unsupported_policy: {
    found: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  },
  /** The planner would not make this plan from its own parts. */
  invalid_plan: {},
  /** The plan needs a series that was not supplied. One without rows is not missing. */
  missing_series: {
    series: Series,
  },
  /** The value of the portfolio on the way to the return of `date` is beyond the largest `f64`. */
  value_too_large: {
    date: Schema.String.check(Checks.isCalendarDate),
  },
}).annotate({ identifier: "PortfolioError" });
export type PortfolioError = typeof PortfolioError.Type;

export const PortfolioPlan = Schema.TaggedUnion({
  planned: {
    plan: Plan,
  },
  /** The other portfolios of the request are not affected. */
  refused: {
    portfolio: Schema.String.check(Schema.isNonEmpty()),
    error: PortfolioError,
  },
}).annotate({ identifier: "PortfolioPlan" });
export type PortfolioPlan = typeof PortfolioPlan.Type;

/** Why no portfolio of a request was planned or valued. */
export const RequestError = Schema.TaggedUnion({
  /** The text is not a request in a version that this engine reads. */
  unreadable: {
    detail: Schema.String,
  },
  unsupported_policy: {
    found: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  },
  duplicate_portfolio: {
    portfolio: Schema.String.check(Schema.isNonEmpty()),
  },
  duplicate_asset: {
    asset: Schema.String.check(Schema.isNonEmpty()),
  },
  duplicate_market: {
    market: Schema.String.check(Schema.isNonEmpty()),
  },
  duplicate_pair: {
    pair: Pair,
  },
  duplicate_series: {
    series: Series,
  },
  /** The dates of the series do not strictly increase at `date`. */
  unordered_series: {
    series: Series,
    date: Schema.String.check(Checks.isCalendarDate),
  },
}).annotate({ identifier: "RequestError" });
export type RequestError = typeof RequestError.Type;

export const PlanOutcome = Schema.TaggedUnion({
  /** Every series that the planned portfolios need, once each. */
  planned: {
    series: Schema.Array(Series),
    portfolios: Schema.Array(PortfolioPlan),
  },
  refused: {
    error: RequestError,
  },
}).annotate({ identifier: "PlanOutcome" });
export type PlanOutcome = typeof PlanOutcome.Type;

export const PlanResult = Schema.Struct({
  version: Schema.Literal(1),
  outcome: PlanOutcome,
}).annotate({ identifier: "PlanResult" });
export type PlanResult = typeof PlanResult.Type;

/** The part of a price row that valuation needs. */
export const QuoteRow = Schema.Struct({
  date: Schema.String.check(Checks.isCalendarDate),
  /** The raw close. */
  close: Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308)),
  adjusted_close: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0.0), Schema.isLessThanOrEqualTo(1.7976931348623157e308))),
}).annotate({ identifier: "QuoteRow" });
export type QuoteRow = typeof QuoteRow.Type;

export const PriceSeries = Schema.Struct({
  asset: Schema.String.check(Schema.isNonEmpty()),
  rows: Schema.Array(QuoteRow),
}).annotate({ identifier: "PriceSeries" });
export type PriceSeries = typeof PriceSeries.Type;

export const SplitSeries = Schema.Struct({
  asset: Schema.String.check(Schema.isNonEmpty()),
  rows: Schema.Array(SplitRow),
}).annotate({ identifier: "SplitSeries" });
export type SplitSeries = typeof SplitSeries.Type;

export const RateSeries = Schema.Struct({
  pair: Pair,
  rows: Schema.Array(FxRateRow),
}).annotate({ identifier: "RateSeries" });
export type RateSeries = typeof RateSeries.Type;

/**
 * Plans to value with one shared set of accepted observations, in date order without repeats.
 * Observations that no plan needs are ignored.
 */
export const ReturnsRequest = Schema.Struct({
  version: Schema.Literal(1),
  plans: Schema.Array(Plan),
  prices: Schema.Array(PriceSeries),
  splits: Schema.Array(SplitSeries),
  rates: Schema.Array(RateSeries),
}).annotate({ identifier: "ReturnsRequest" });
export type ReturnsRequest = typeof ReturnsRequest.Type;

/** Why there is no return, in reporting order. */
export const WithheldReason = Schema.Literals(["missing_quote", "stale_quote", "missing_adjustment", "unexplained_adjustment", "missing_fx", "stale_fx", "nonpositive_start_value"]).annotate({ identifier: "WithheldReason" });
export type WithheldReason = typeof WithheldReason.Type;

export const ReturnValue = Schema.TaggedUnion({
  value: {
    value: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(-1.7976931348623157e308), Schema.isLessThanOrEqualTo(1.7976931348623157e308)),
  },
  /** Every reason that applies, in reporting order. */
  withheld: {
    reasons: Schema.Array(WithheldReason),
  },
}).annotate({ identifier: "ReturnValue" });
export type ReturnValue = typeof ReturnValue.Type;

/** The base-currency return from the close of `start_date` to the close of `end_date`. */
export const PortfolioReturn = Schema.Struct({
  start_date: Schema.String.check(Checks.isCalendarDate),
  end_date: Schema.String.check(Checks.isCalendarDate),
  value: ReturnValue,
}).annotate({ identifier: "PortfolioReturn" });
export type PortfolioReturn = typeof PortfolioReturn.Type;

export const ReasonCount = Schema.Struct({
  reason: WithheldReason,
  returns: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
}).annotate({ identifier: "ReasonCount" });
export type ReasonCount = typeof ReasonCount.Type;

/** How much of the range has a return. */
export const Coverage = Schema.Struct({
  /** The end dates of the first and last returns that are not withheld. */
  first: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  last: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  valid: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  withheld: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  /** Withheld returns for each reason that occurs. One return can count under several. */
  reasons: Schema.Array(ReasonCount),
}).annotate({ identifier: "Coverage" });
export type Coverage = typeof Coverage.Type;

/** The portfolio dates on which a series could not be used. */
export const Gap = Schema.Struct({
  reason: WithheldReason,
  dates: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  first: Schema.String.check(Checks.isCalendarDate),
  last: Schema.String.check(Checks.isCalendarDate),
}).annotate({ identifier: "Gap" });
export type Gap = typeof Gap.Type;

/** What the portfolio made of one series, over the days that its calendar covers to the cutoff. */
export const SeriesReport = Schema.Struct({
  series: Series,
  /** Rows on open days, and the dates of the first and last one. */
  rows: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  first: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  last: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  /** Rows ignored because they are dated on a closed day. */
  on_closed_days: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  /** Portfolio dates that used an older row because of a closure. */
  carried: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  /** Quotes whose adjustment no declared split explains. */
  unexplained: Schema.Array(Schema.String.check(Checks.isCalendarDate)),
  /** What this series could not give, for each reason that occurs. */
  gaps: Schema.Array(Gap),
}).annotate({ identifier: "SeriesReport" });
export type SeriesReport = typeof SeriesReport.Type;

export const Valuation = Schema.Struct({
  portfolio: Schema.String.check(Schema.isNonEmpty()),
  policy: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 }), Schema.isGreaterThanOrEqualTo(1)),
  base_currency: Schema.String.check(Checks.isCurrency),
  as_of: Schema.String.check(Checks.isCalendarDate),
  /** The first portfolio date, which has no return. Null when the range has none. */
  base_date: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  /** One for each later portfolio date. */
  returns: Schema.Array(PortfolioReturn),
  coverage: Coverage,
  /** The prices of each asset, then the rates of each pair. */
  series: Schema.Array(SeriesReport),
}).annotate({ identifier: "Valuation" });
export type Valuation = typeof Valuation.Type;

export const PortfolioReturns = Schema.TaggedUnion({
  valued: {
    valuation: Valuation,
  },
  /** The other portfolios of the request are not affected. */
  refused: {
    portfolio: Schema.String.check(Schema.isNonEmpty()),
    error: PortfolioError,
  },
}).annotate({ identifier: "PortfolioReturns" });
export type PortfolioReturns = typeof PortfolioReturns.Type;

export const ReturnsOutcome = Schema.TaggedUnion({
  valued: {
    portfolios: Schema.Array(PortfolioReturns),
  },
  refused: {
    error: RequestError,
  },
}).annotate({ identifier: "ReturnsOutcome" });
export type ReturnsOutcome = typeof ReturnsOutcome.Type;

export const ReturnsResult = Schema.Struct({
  version: Schema.Literal(1),
  outcome: ReturnsOutcome,
}).annotate({ identifier: "ReturnsResult" });
export type ReturnsResult = typeof ReturnsResult.Type;

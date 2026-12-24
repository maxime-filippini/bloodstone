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

/** A source of market data. */
export const CatalogProvider = Schema.Struct({
  id: Schema.String.check(Checks.isCatalogId),
  name: Schema.String.check(Checks.isCatalogText),
}).annotate({ identifier: "CatalogProvider" });
export type CatalogProvider = typeof CatalogProvider.Type;

export const CatalogMarketKind = Schema.Literals(["exchange", "fx"]).annotate({ identifier: "CatalogMarketKind" });
export type CatalogMarketKind = typeof CatalogMarketKind.Type;

/**
 * A calendar: open Monday to Friday except on `closures`, from `covered_from` to `covered_to`.
 * Nothing is known about other dates.
 */
export const CatalogMarket = Schema.Struct({
  id: Schema.String.check(Checks.isCatalogId),
  name: Schema.String.check(Checks.isCatalogText),
  kind: CatalogMarketKind,
  covered_from: Schema.String.check(Checks.isCalendarDate),
  covered_to: Schema.String.check(Checks.isCalendarDate),
  closures: Schema.Array(Schema.String.check(Checks.isCalendarDate)),
}).annotate({ identifier: "CatalogMarket" });
export type CatalogMarket = typeof CatalogMarket.Type;

export const CatalogDataset = Schema.Literals(["fx", "prices", "splits"]).annotate({ identifier: "CatalogDataset" });
export type CatalogDataset = typeof CatalogDataset.Type;

/** The provider of a dataset, for every subject or for one asset. */
export const CatalogRoute = Schema.Struct({
  dataset: CatalogDataset,
  provider: Schema.String.check(Checks.isCatalogId),
}).annotate({ identifier: "CatalogRoute" });
export type CatalogRoute = typeof CatalogRoute.Type;

/** What one provider calls an asset. */
export const CatalogSymbol = Schema.Struct({
  provider: Schema.String.check(Checks.isCatalogId),
  symbol: Schema.String.check(Checks.isCatalogText),
}).annotate({ identifier: "CatalogSymbol" });
export type CatalogSymbol = typeof CatalogSymbol.Type;

export const CatalogAsset = Schema.Struct({
  id: Schema.String.check(Checks.isCatalogId),
  name: Schema.String.check(Checks.isCatalogText),
  market: Schema.String.check(Checks.isCatalogId),
  currency: Schema.String.check(Checks.isCurrency),
  symbols: Schema.Array(CatalogSymbol),
  /** Overrides of the default routes. */
  routes: Schema.Array(CatalogRoute),
}).annotate({ identifier: "CatalogAsset" });
export type CatalogAsset = typeof CatalogAsset.Type;

/** Assets to register together, all or none. */
export const CatalogAssetBatch = Schema.Struct({
  assets: Schema.Array(CatalogAsset),
}).annotate({ identifier: "CatalogAssetBatch" });
export type CatalogAssetBatch = typeof CatalogAssetBatch.Type;

export const CatalogPortfolioStatus = Schema.Literals(["active", "closed"]).annotate({ identifier: "CatalogPortfolioStatus" });
export type CatalogPortfolioStatus = typeof CatalogPortfolioStatus.Type;

export const CatalogPortfolio = Schema.Struct({
  id: Schema.String.check(Checks.isCatalogId),
  name: Schema.String.check(Checks.isCatalogText),
  base_currency: Schema.String.check(Checks.isCurrency),
  status: CatalogPortfolioStatus,
  snapshots: Schema.Array(Snapshot),
}).annotate({ identifier: "CatalogPortfolio" });
export type CatalogPortfolio = typeof CatalogPortfolio.Type;

/** The answer to a registration. `changed` is false when the catalog already held all of it. */
export const CatalogChange = Schema.Struct({
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  changed: Schema.Boolean,
}).annotate({ identifier: "CatalogChange" });
export type CatalogChange = typeof CatalogChange.Type;

export const CatalogProviderList = Schema.Struct({
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  providers: Schema.Array(CatalogProvider),
}).annotate({ identifier: "CatalogProviderList" });
export type CatalogProviderList = typeof CatalogProviderList.Type;

export const CatalogMarketList = Schema.Struct({
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  markets: Schema.Array(CatalogMarket),
}).annotate({ identifier: "CatalogMarketList" });
export type CatalogMarketList = typeof CatalogMarketList.Type;

/** The default routes. */
export const CatalogRouteList = Schema.Struct({
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  routes: Schema.Array(CatalogRoute),
}).annotate({ identifier: "CatalogRouteList" });
export type CatalogRouteList = typeof CatalogRouteList.Type;

export const CatalogAssetList = Schema.Struct({
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  assets: Schema.Array(CatalogAsset),
}).annotate({ identifier: "CatalogAssetList" });
export type CatalogAssetList = typeof CatalogAssetList.Type;

export const CatalogPortfolioSummary = Schema.Struct({
  id: Schema.String.check(Checks.isCatalogId),
  name: Schema.String.check(Checks.isCatalogText),
  base_currency: Schema.String.check(Checks.isCurrency),
  status: CatalogPortfolioStatus,
  snapshot_count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  first_snapshot: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
  last_snapshot: Schema.NullOr(Schema.String.check(Checks.isCalendarDate)),
}).annotate({ identifier: "CatalogPortfolioSummary" });
export type CatalogPortfolioSummary = typeof CatalogPortfolioSummary.Type;

export const CatalogPortfolioList = Schema.Struct({
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  portfolios: Schema.Array(CatalogPortfolioSummary),
}).annotate({ identifier: "CatalogPortfolioList" });
export type CatalogPortfolioList = typeof CatalogPortfolioList.Type;

/** One portfolio with every snapshot. */
export const CatalogPortfolioHistory = Schema.Struct({
  revision: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4294967295 })),
  portfolio: CatalogPortfolio,
}).annotate({ identifier: "CatalogPortfolioHistory" });
export type CatalogPortfolioHistory = typeof CatalogPortfolioHistory.Type;

/**
 * A field that a later registration cannot change, because it would change the meaning of the
 * holdings and closures already recorded.
 */
export const CatalogFixedField = Schema.Literals(["market_kind", "asset_market", "asset_currency", "portfolio_base_currency"]).annotate({ identifier: "CatalogFixedField" });
export type CatalogFixedField = typeof CatalogFixedField.Type;

/** How a registration contradicts the catalog. The catalog stays as it was. */
export const CatalogConflict = Schema.TaggedUnion({
  /** The provider's symbol belongs to `asset`. */
  symbol_taken: {
    provider: Schema.String.check(Checks.isCatalogId),
    symbol: Schema.String.check(Checks.isCatalogText),
    asset: Schema.String.check(Checks.isCatalogId),
  },
  field_fixed: {
    id: Schema.String.check(Checks.isCatalogId),
    field: CatalogFixedField,
  },
  /** The portfolio has other holdings on this date. */
  snapshot_exists: {
    portfolio: Schema.String.check(Checks.isCatalogId),
    date: Schema.String.check(Checks.isCalendarDate),
  },
  /** `market` is already the FX calendar. */
  fx_calendar_exists: {
    market: Schema.String.check(Checks.isCatalogId),
  },
}).annotate({ identifier: "CatalogConflict" });
export type CatalogConflict = typeof CatalogConflict.Type;

/** Why a registration makes no sense, whatever else the catalog holds. */
export const CatalogInvalid = Schema.TaggedUnion({
  unknown_provider: {
    provider: Schema.String.check(Checks.isCatalogId),
  },
  /** No exchange has this ID. */
  unknown_market: {
    market: Schema.String.check(Checks.isCatalogId),
  },
  unknown_asset: {
    asset: Schema.String.check(Schema.isNonEmpty()),
  },
  duplicate_asset: {
    asset: Schema.String.check(Checks.isCatalogId),
  },
  /** An asset has one symbol per provider. */
  duplicate_symbol: {
    asset: Schema.String.check(Checks.isCatalogId),
    provider: Schema.String.check(Checks.isCatalogId),
  },
  /** An asset has one route per dataset. */
  duplicate_route: {
    asset: Schema.String.check(Checks.isCatalogId),
    dataset: CatalogDataset,
  },
  /** FX rates do not belong to an asset, so an asset cannot route them. */
  route_not_for_assets: {
    asset: Schema.String.check(Checks.isCatalogId),
    dataset: CatalogDataset,
  },
  /** The asset is routed to a provider that has no symbol for it. */
  route_without_symbol: {
    asset: Schema.String.check(Checks.isCatalogId),
    provider: Schema.String.check(Checks.isCatalogId),
  },
  duplicate_closure: {
    date: Schema.String.check(Checks.isCalendarDate),
  },
  closure_not_covered: {
    date: Schema.String.check(Checks.isCalendarDate),
  },
  /** `covered_to` is before `covered_from`. */
  coverage_reversed: {},
  duplicate_snapshot: {
    date: Schema.String.check(Checks.isCalendarDate),
  },
  /** The snapshot holds the asset more than once. */
  duplicate_holding: {
    date: Schema.String.check(Checks.isCalendarDate),
    asset: Schema.String.check(Schema.isNonEmpty()),
  },
  /** The snapshot holds cash in the currency more than once. */
  duplicate_cash: {
    date: Schema.String.check(Checks.isCalendarDate),
    currency: Schema.String.check(Checks.isCurrency),
  },
}).annotate({ identifier: "CatalogInvalid" });
export type CatalogInvalid = typeof CatalogInvalid.Type;

export const CatalogNotFound = Schema.TaggedUnion({
  portfolio_not_found: {
    portfolio: Schema.String.check(Checks.isCatalogId),
  },
}).annotate({ identifier: "CatalogNotFound" });
export type CatalogNotFound = typeof CatalogNotFound.Type;

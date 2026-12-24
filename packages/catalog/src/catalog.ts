import type {
  CatalogAsset,
  CatalogAssetList,
  CatalogChange,
  CatalogConflict,
  CatalogInvalid,
  CatalogMarket,
  CatalogMarketList,
  CatalogNotFound,
  CatalogPortfolio,
  CatalogPortfolioHistory,
  CatalogPortfolioList,
  CatalogProvider,
  CatalogProviderList,
  CatalogRoute,
  CatalogRouteList,
} from "@bloodstone/contracts";
import { Context, Schema, type Effect } from "effect";
import type { Registration } from "./rules.ts";

/**
 * The store could not answer. `reason` names a constraint or a fault, never a value, so it can be
 * logged. Registering again is safe: what was already recorded changes nothing.
 */
export class CatalogUnavailable extends Schema.TaggedError<CatalogUnavailable>()(
  "CatalogUnavailable",
  { reason: Schema.String },
) {}

/** The dates a run covers, both included. */
export interface Interval {
  readonly from: string;
  readonly to: string;
}

/** What a run needs, all of it from one revision. */
export interface CatalogCapture {
  readonly revision: number;
  readonly providers: ReadonlyArray<CatalogProvider>;
  readonly markets: ReadonlyArray<CatalogMarket>;
  /** The default routes. */
  readonly routes: ReadonlyArray<CatalogRoute>;
  readonly assets: ReadonlyArray<CatalogAsset>;
  /**
   * The active portfolios, with their snapshots inside the interval and the latest one on or
   * before its first date, which is still in force there.
   */
  readonly portfolios: ReadonlyArray<CatalogPortfolio>;
}

/**
 * The catalog of providers, markets, routes, assets and portfolios. Values must already satisfy
 * their contracts. Lists come back in one order, whatever order they were registered in.
 */
export class Catalog extends Context.Service<
  Catalog,
  {
    /**
     * Records all of a registration or none of it. A change moves the catalog to its next
     * revision. The same content again changes nothing.
     */
    readonly register: (
      registration: Registration,
    ) => Effect.Effect<CatalogChange, CatalogConflict | CatalogInvalid | CatalogUnavailable>;
    readonly providers: Effect.Effect<CatalogProviderList, CatalogUnavailable>;
    readonly markets: Effect.Effect<CatalogMarketList, CatalogUnavailable>;
    readonly routes: Effect.Effect<CatalogRouteList, CatalogUnavailable>;
    readonly assets: Effect.Effect<CatalogAssetList, CatalogUnavailable>;
    readonly portfolios: Effect.Effect<CatalogPortfolioList, CatalogUnavailable>;
    readonly portfolio: (
      id: string,
    ) => Effect.Effect<CatalogPortfolioHistory, CatalogNotFound | CatalogUnavailable>;
    /** One read of a single revision, which no registration can change halfway. */
    readonly capture: (interval: Interval) => Effect.Effect<CatalogCapture, CatalogUnavailable>;
  }
>()("bloodstone/Catalog") {}

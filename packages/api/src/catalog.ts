import {
  CatalogAssetBatch,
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
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

const registered = {
  success: CatalogChange,
  error: [
    CatalogConflict.pipe(HttpApiSchema.status(409)),
    CatalogInvalid.pipe(HttpApiSchema.status(422)),
  ],
} as const;

/**
 * Registers and lists what a run is planned from. A registration is recorded whole or not at all,
 * and sending it again changes nothing.
 */
export const CatalogApi = HttpApiGroup.make("catalog").add(
  HttpApiEndpoint.post("registerProvider", "/providers", {
    payload: CatalogProvider,
    ...registered,
  }),
  HttpApiEndpoint.get("listProviders", "/providers", { success: CatalogProviderList }),
  HttpApiEndpoint.post("registerMarket", "/markets", { payload: CatalogMarket, ...registered }),
  HttpApiEndpoint.get("listMarkets", "/markets", { success: CatalogMarketList }),
  HttpApiEndpoint.post("registerRoute", "/routes", { payload: CatalogRoute, ...registered }),
  HttpApiEndpoint.get("listRoutes", "/routes", { success: CatalogRouteList }),
  HttpApiEndpoint.post("registerAssets", "/assets", { payload: CatalogAssetBatch, ...registered }),
  HttpApiEndpoint.get("listAssets", "/assets", { success: CatalogAssetList }),
  HttpApiEndpoint.post("registerPortfolio", "/portfolios", {
    payload: CatalogPortfolio,
    ...registered,
  }),
  HttpApiEndpoint.get("listPortfolios", "/portfolios", { success: CatalogPortfolioList }),
  HttpApiEndpoint.get("readPortfolio", "/portfolios/:id", {
    params: { id: CatalogPortfolio.fields.id },
    success: CatalogPortfolioHistory,
    error: CatalogNotFound.pipe(HttpApiSchema.status(404)),
  }),
);

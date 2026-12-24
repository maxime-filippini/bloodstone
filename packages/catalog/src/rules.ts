// The rules of a registration, apart from any store. Every store asks `judge` what to record, so
// they all accept and refuse the same things.
import type {
  CatalogAsset,
  CatalogConflict,
  CatalogDataset,
  CatalogInvalid,
  CatalogMarket,
  CatalogPortfolio,
  CatalogProvider,
  CatalogRoute,
  CatalogSymbol,
  Holding,
  Snapshot,
} from "@bloodstone/contracts";
import { Result } from "effect";

export type Registration =
  | { readonly _tag: "provider"; readonly provider: CatalogProvider }
  | { readonly _tag: "market"; readonly market: CatalogMarket }
  /** Sets the default provider of a dataset. */
  | { readonly _tag: "route"; readonly route: CatalogRoute }
  | { readonly _tag: "assets"; readonly assets: ReadonlyArray<CatalogAsset> }
  /** Adds the portfolio's snapshots to those it has. */
  | { readonly _tag: "portfolio"; readonly portfolio: CatalogPortfolio };

/** The part of the catalog that a registration is judged against. */
export interface Known {
  readonly providers: ReadonlyArray<CatalogProvider>;
  readonly markets: ReadonlyArray<Pick<CatalogMarket, "id" | "kind">>;
  /** The market being registered, in full. */
  readonly market: CatalogMarket | undefined;
  readonly routes: ReadonlyArray<CatalogRoute>;
  /** At least the assets that the registration names, and those that own a symbol it claims. */
  readonly assets: ReadonlyArray<CatalogAsset>;
  /** The portfolio being registered, with at least its snapshots on the registered dates. */
  readonly portfolio: CatalogPortfolio | undefined;
}

type Refusal = CatalogConflict | CatalogInvalid;

/**
 * The part of a registration that is new, in canonical order, or nothing when the catalog already
 * holds all of it.
 */
export const judge = (
  known: Known,
  registration: Registration,
): Result.Result<Registration | undefined, Refusal> => {
  switch (registration._tag) {
    case "provider": {
      const { id, name } = registration.provider;
      const old = known.providers.find((provider) => provider.id === id);
      return Result.succeed(
        old?.name === name ? undefined : { _tag: "provider", provider: { id, name } },
      );
    }
    case "market":
      return judgeMarket(known, registration.market);
    case "route": {
      const { dataset, provider } = registration.route;
      if (!has(known.providers, provider)) return refuse({ _tag: "unknown_provider", provider });
      const old = known.routes.find((route) => route.dataset === dataset);
      return Result.succeed(
        old?.provider === provider ? undefined : { _tag: "route", route: { dataset, provider } },
      );
    }
    case "assets":
      return judgeAssets(known, registration.assets);
    case "portfolio":
      return judgePortfolio(known, registration.portfolio);
  }
};

const judgeMarket = (known: Known, registered: CatalogMarket) => {
  const market = canonicalMarket(registered);
  const { id, kind, covered_from, covered_to, closures } = market;
  if (covered_to < covered_from) return refuse({ _tag: "coverage_reversed" });
  const repeated = firstRepeated(closures);
  if (repeated !== undefined) return refuse({ _tag: "duplicate_closure", date: repeated });
  const outside = closures.find((date) => date < covered_from || date > covered_to);
  if (outside !== undefined) return refuse({ _tag: "closure_not_covered", date: outside });

  const old = known.market;
  if (old !== undefined && old.kind !== kind) {
    return refuse({ _tag: "field_fixed", id, field: "market_kind" });
  }
  const fx = known.markets.find((each) => each.kind === "fx" && each.id !== id);
  if (kind === "fx" && fx !== undefined) {
    return refuse({ _tag: "fx_calendar_exists", market: fx.id });
  }
  return Result.succeed(
    old !== undefined && same(canonicalMarket(old), market)
      ? undefined
      : ({ _tag: "market", market } as const),
  );
};

const judgeAssets = (known: Known, registered: ReadonlyArray<CatalogAsset>) => {
  const assets = registered.map(canonicalAsset);
  const repeated = firstRepeated(assets.map(({ id }) => id));
  if (repeated !== undefined) return refuse({ _tag: "duplicate_asset", asset: repeated });

  const oldAssets = new Map(known.assets.map((asset) => [asset.id, asset]));
  // The registered assets replace their old symbols, so they may exchange them.
  const owners = new Map<string, string>();
  const replaced = new Set(assets.map(({ id }) => id));
  for (const { id, symbols } of known.assets) {
    if (!replaced.has(id)) for (const symbol of symbols) owners.set(symbolKey(symbol), id);
  }

  for (const { id, market, currency, symbols, routes } of assets) {
    if (!known.markets.some((each) => each.id === market && each.kind === "exchange")) {
      return refuse({ _tag: "unknown_market", market });
    }
    const old = oldAssets.get(id);
    if (old !== undefined && old.market !== market) {
      return refuse({ _tag: "field_fixed", id, field: "asset_market" });
    }
    if (old !== undefined && old.currency !== currency) {
      return refuse({ _tag: "field_fixed", id, field: "asset_currency" });
    }

    const provider = firstRepeated(symbols.map((each) => each.provider));
    if (provider !== undefined) return refuse({ _tag: "duplicate_symbol", asset: id, provider });
    for (const each of symbols) {
      if (!has(known.providers, each.provider)) {
        return refuse({ _tag: "unknown_provider", provider: each.provider });
      }
      const owner = owners.get(symbolKey(each));
      if (owner !== undefined) return refuse({ _tag: "symbol_taken", ...each, asset: owner });
      owners.set(symbolKey(each), id);
    }

    const dataset = firstRepeated(routes.map((each) => each.dataset));
    if (dataset !== undefined) return refuse({ _tag: "duplicate_route", asset: id, dataset });
    for (const route of routes) {
      if (route.dataset === "fx") {
        return refuse({ _tag: "route_not_for_assets", asset: id, dataset: route.dataset });
      }
      if (!symbols.some((each) => each.provider === route.provider)) {
        return refuse({ _tag: "route_without_symbol", asset: id, provider: route.provider });
      }
    }
  }

  const changed = assets.filter((asset) => {
    const old = oldAssets.get(asset.id);
    return old === undefined || !same(canonicalAsset(old), asset);
  });
  return Result.succeed(
    changed.length === 0 ? undefined : ({ _tag: "assets", assets: changed } as const),
  );
};

const judgePortfolio = (known: Known, registered: CatalogPortfolio) => {
  const portfolio = canonicalPortfolio(registered);
  const { id, name, base_currency, status, snapshots } = portfolio;
  const repeated = firstRepeated(snapshots.map(({ date }) => date));
  if (repeated !== undefined) return refuse({ _tag: "duplicate_snapshot", date: repeated });

  const assets = new Set(known.assets.map((asset) => asset.id));
  for (const { date, holdings } of snapshots) {
    const seen = new Set<string>();
    for (const holding of holdings) {
      const key = holdingKey(holding);
      if (seen.has(key)) {
        return refuse(
          holding._tag === "cash"
            ? { _tag: "duplicate_cash", date, currency: holding.currency }
            : { _tag: "duplicate_holding", date, asset: holding.asset },
        );
      }
      seen.add(key);
      if (holding._tag === "security" && !assets.has(holding.asset)) {
        return refuse({ _tag: "unknown_asset", asset: holding.asset });
      }
    }
  }

  const old = known.portfolio;
  if (old === undefined) return Result.succeed({ _tag: "portfolio", portfolio } as const);
  if (old.base_currency !== base_currency) {
    return refuse({ _tag: "field_fixed", id, field: "portfolio_base_currency" });
  }
  const oldSnapshots = new Map(old.snapshots.map((snapshot) => [snapshot.date, snapshot]));
  const added: Array<Snapshot> = [];
  for (const snapshot of snapshots) {
    const recorded = oldSnapshots.get(snapshot.date);
    if (recorded === undefined) added.push(snapshot);
    else if (!same(canonicalSnapshot(recorded), snapshot)) {
      return refuse({ _tag: "snapshot_exists", portfolio: id, date: snapshot.date });
    }
  }
  return Result.succeed(
    added.length === 0 && old.name === name && old.status === status
      ? undefined
      : ({ _tag: "portfolio", portfolio: { ...portfolio, snapshots: added } } as const),
  );
};

export interface MissingRoute {
  readonly _tag: "missing_route";
  readonly asset: string;
  readonly dataset: CatalogDataset;
}

/** Who provides a dataset for an asset, and under which symbol. The asset's own route wins. */
export const resolveRoute = (
  defaults: ReadonlyArray<CatalogRoute>,
  asset: CatalogAsset,
  dataset: Exclude<CatalogDataset, "fx">,
): Result.Result<CatalogSymbol, MissingRoute> => {
  const route = [...asset.routes, ...defaults].find((each) => each.dataset === dataset);
  const symbol = asset.symbols.find(({ provider }) => provider === route?.provider);
  return symbol === undefined
    ? Result.fail({ _tag: "missing_route", asset: asset.id, dataset })
    : Result.succeed(symbol);
};

// Each canonical form fixes the order of the lists and of the keys, so equal records have equal
// JSON. Every sorted value is ASCII, which SQLite and JavaScript order alike.

const canonicalMarket = (market: CatalogMarket): CatalogMarket => ({
  id: market.id,
  name: market.name,
  kind: market.kind,
  covered_from: market.covered_from,
  covered_to: market.covered_to,
  closures: market.closures.toSorted(),
});

const canonicalAsset = (asset: CatalogAsset): CatalogAsset => ({
  id: asset.id,
  name: asset.name,
  market: asset.market,
  currency: asset.currency,
  symbols: sortedBy(asset.symbols, ({ provider }) => provider).map(({ provider, symbol }) => ({
    provider,
    symbol,
  })),
  routes: sortedBy(asset.routes, ({ dataset }) => dataset).map(({ dataset, provider }) => ({
    dataset,
    provider,
  })),
});

const canonicalPortfolio = (portfolio: CatalogPortfolio): CatalogPortfolio => ({
  id: portfolio.id,
  name: portfolio.name,
  base_currency: portfolio.base_currency,
  status: portfolio.status,
  snapshots: sortedBy(portfolio.snapshots, ({ date }) => date).map(canonicalSnapshot),
});

/** Securities by asset, then cash by currency. */
const canonicalSnapshot = ({ date, holdings }: Snapshot): Snapshot => ({
  date,
  holdings: sortedBy(holdings, holdingKey).map((holding) =>
    holding._tag === "security"
      ? { _tag: "security", asset: holding.asset, quantity: holding.quantity }
      : { _tag: "cash", currency: holding.currency, amount: holding.amount },
  ),
});

const holdingKey = (holding: Holding) =>
  holding._tag === "security" ? `0 ${holding.asset}` : `1 ${holding.currency}`;

/** An ID has no space, so the pair cannot be read two ways. */
const symbolKey = ({ provider, symbol }: CatalogSymbol) => `${provider} ${symbol}`;

export const sortedBy = <A>(items: ReadonlyArray<A>, key: (item: A) => string): Array<A> =>
  items.toSorted((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

const has = (records: ReadonlyArray<{ readonly id: string }>, id: string) =>
  records.some((record) => record.id === id);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const firstRepeated = <A>(items: ReadonlyArray<A>): A | undefined => {
  const seen = new Set<A>();
  return items.find((item) => seen.size === seen.add(item).size);
};

const refuse = (refusal: Refusal) => Result.fail(refusal);

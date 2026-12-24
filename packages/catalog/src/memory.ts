// The test double: the same rules as the database, over plain maps.
import type {
  CatalogAsset,
  CatalogMarket,
  CatalogPortfolio,
  CatalogProvider,
  CatalogRoute,
  Snapshot,
} from "@bloodstone/contracts";
import { Effect, Layer, Result } from "effect";
import { Catalog } from "./catalog.ts";
import { judge, sortedBy, type Registration } from "./rules.ts";

/** Keeps a catalog in memory, empty at first. */
export const makeMemory = (): Catalog["Service"] => {
  let revision = 0;
  const providers = new Map<string, CatalogProvider>();
  const markets = new Map<string, CatalogMarket>();
  const routes = new Map<string, CatalogRoute>();
  const assets = new Map<string, CatalogAsset>();
  const portfolios = new Map<string, CatalogPortfolio>();

  const record = (change: Registration) => {
    switch (change._tag) {
      case "provider":
        return void providers.set(change.provider.id, change.provider);
      case "market":
        return void markets.set(change.market.id, change.market);
      case "route":
        return void routes.set(change.route.dataset, change.route);
      case "assets":
        for (const asset of change.assets) assets.set(asset.id, asset);
        return;
      case "portfolio": {
        const { portfolio } = change;
        const old = portfolios.get(portfolio.id)?.snapshots ?? [];
        const snapshots = byDate([...old, ...portfolio.snapshots]);
        return void portfolios.set(portfolio.id, { ...portfolio, snapshots });
      }
    }
  };

  const read = <A extends object>(content: () => A) =>
    Effect.sync(() => structuredClone({ revision, ...content() }));

  return {
    // Nothing else runs between the judgment and the record, so this is a transaction.
    register: (registration) =>
      Effect.suspend(() => {
        const judged = judge(
          {
            providers: [...providers.values()],
            markets: [...markets.values()],
            market:
              registration._tag === "market" ? markets.get(registration.market.id) : undefined,
            routes: [...routes.values()],
            assets: [...assets.values()],
            portfolio:
              registration._tag === "portfolio"
                ? portfolios.get(registration.portfolio.id)
                : undefined,
          },
          registration,
        );
        if (Result.isFailure(judged)) return Effect.fail(judged.failure);
        const change = judged.success;
        if (change !== undefined) {
          record(structuredClone(change));
          revision += 1;
        }
        return Effect.succeed({ revision, changed: change !== undefined });
      }),
    providers: read(() => ({ providers: byId(providers) })),
    markets: read(() => ({ markets: byId(markets) })),
    routes: read(() => ({ routes: sortedBy([...routes.values()], ({ dataset }) => dataset) })),
    assets: read(() => ({ assets: byId(assets) })),
    portfolios: read(() => ({
      portfolios: byId(portfolios).map(({ snapshots, ...portfolio }) => ({
        ...portfolio,
        snapshot_count: snapshots.length,
        first_snapshot: snapshots.at(0)?.date ?? null,
        last_snapshot: snapshots.at(-1)?.date ?? null,
      })),
    })),
    portfolio: (id) =>
      Effect.suspend(() => {
        const portfolio = portfolios.get(id);
        return portfolio === undefined
          ? Effect.fail({ _tag: "portfolio_not_found", portfolio: id } as const)
          : read(() => ({ portfolio }));
      }),
    capture: ({ from, to }) =>
      read(() => ({
        providers: byId(providers),
        markets: byId(markets),
        routes: sortedBy([...routes.values()], ({ dataset }) => dataset),
        assets: byId(assets),
        portfolios: byId(portfolios)
          .filter(({ status }) => status === "active")
          .map((portfolio) => {
            const inForce = portfolio.snapshots.findLast(({ date }) => date <= from)?.date ?? "";
            const snapshots = portfolio.snapshots.filter(
              ({ date }) => date >= inForce && date <= to,
            );
            return { ...portfolio, snapshots };
          }),
      })),
  };
};

export const layerMemory = Layer.sync(Catalog, makeMemory);

const byId = <A extends { readonly id: string }>(records: ReadonlyMap<string, A>) =>
  sortedBy([...records.values()], ({ id }) => id);

const byDate = (snapshots: ReadonlyArray<Snapshot>) => sortedBy(snapshots, ({ date }) => date);

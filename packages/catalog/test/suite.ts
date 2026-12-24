// What every implementation of the catalog must do. The double and the database run the same tests.
import type {
  CatalogAsset,
  CatalogMarket,
  CatalogPortfolio,
  Holding,
  Snapshot,
} from "@bloodstone/contracts";
import { Effect, Result } from "effect";
import { describe, expect, test } from "vite-plus/test";
import { seed, syntheticUniverse, type Catalog, type Registration } from "../src/index.ts";

type Store = Catalog["Service"];

const provider = (id: string, name = id): Registration => ({
  _tag: "provider",
  provider: { id, name },
});
const market = (id: string, rest: Partial<CatalogMarket> = {}): Registration => ({
  _tag: "market",
  market: {
    id,
    name: id,
    kind: "exchange",
    covered_from: "2024-01-01",
    covered_to: "2024-12-31",
    closures: [],
    ...rest,
  },
});
const alfa: CatalogAsset = {
  id: "ALFA",
  name: "Alfa",
  market: "SOUTH",
  currency: "EUR",
  symbols: [{ provider: "one", symbol: "ALFA.S" }],
  routes: [],
};
const beta: CatalogAsset = {
  id: "BETA",
  name: "Beta",
  market: "NORTH",
  currency: "USD",
  symbols: [{ provider: "one", symbol: "BETA.N" }],
  routes: [],
};
const assets = (...assets: ReadonlyArray<CatalogAsset>): Registration => ({
  _tag: "assets",
  assets,
});
const security = (asset: string, quantity = "10"): Holding => ({
  _tag: "security",
  asset,
  quantity,
});
const cash = (currency: string, amount = "500"): Holding => ({ _tag: "cash", currency, amount });
const snapshot = (date: string, ...holdings: ReadonlyArray<Holding>): Snapshot => ({
  date,
  holdings,
});
const week: CatalogPortfolio = {
  id: "week",
  name: "Two securities",
  base_currency: "USD",
  status: "active",
  snapshots: [snapshot("2024-03-04", security("ALFA"), security("BETA", "20"), cash("EUR"))],
};
const portfolio = (rest: Partial<CatalogPortfolio> = {}): Registration => ({
  _tag: "portfolio",
  portfolio: { ...week, ...rest },
});

const base = [
  provider("one"),
  provider("two"),
  { _tag: "route", route: { dataset: "prices", provider: "one" } },
  market("NORTH"),
  market("SOUTH", { closures: ["2024-03-07"] }),
  assets(alfa, beta),
] satisfies ReadonlyArray<Registration>;

/** Everything a reader can see, to prove that a refusal left all of it as it was. */
const contents = (store: Store) =>
  Effect.gen(function* () {
    const { portfolios, ...rest } = yield* store.portfolios;
    return {
      ...(yield* store.capture({ from: "0001-01-01", to: "9999-12-31" })),
      ...rest,
      summaries: portfolios,
      histories: yield* Effect.forEach(portfolios, ({ id }) => store.portfolio(id)),
    };
  });

/** `empty` gives each test a catalog without any record. */
export const catalogSuite = (name: string, empty: () => Store | Promise<Store>) => {
  const run = (
    title: string,
    body: (store: Store) => Effect.Effect<unknown, unknown>,
    registrations: ReadonlyArray<Registration> = base,
  ) =>
    test(title, { timeout: 30_000 }, async () => {
      const store = await empty();
      await Effect.runPromise(
        Effect.andThen(Effect.forEach(registrations, store.register), body(store)),
      );
    });

  describe(name, () => {
    run(
      "an empty catalog is at revision 0",
      (store) =>
        Effect.gen(function* () {
          expect(yield* contents(store)).toEqual({
            revision: 0,
            providers: [],
            markets: [],
            routes: [],
            assets: [],
            portfolios: [],
            summaries: [],
            histories: [],
          });
          expect(yield* Effect.flip(store.portfolio("week"))).toEqual({
            _tag: "portfolio_not_found",
            portfolio: "week",
          });
        }),
      [],
    );

    run("each change is one revision, and the same content again is none", (store) =>
      Effect.gen(function* () {
        expect(yield* store.register(portfolio())).toEqual({ revision: 7, changed: true });
        const before = yield* contents(store);
        const again = [
          ...base,
          portfolio(),
          // The order of a list carries no meaning.
          assets(beta, alfa),
          portfolio({
            snapshots: [
              { ...week.snapshots[0]!, holdings: week.snapshots[0]!.holdings.toReversed() },
            ],
          }),
          // A portfolio may be registered without repeating its history.
          portfolio({ snapshots: [] }),
          assets(),
        ];
        for (const registration of again) {
          expect(yield* store.register(registration)).toEqual({ revision: 7, changed: false });
        }
        expect(yield* contents(store)).toEqual(before);
      }),
    );

    run("records come back as registered, in a fixed order", (store) =>
      Effect.gen(function* () {
        const symbols = [
          { provider: "two", symbol: 'é "\\ \u{1f4c8}' },
          { provider: "one", symbol: "BETA.N" },
        ];
        const routes = [
          { dataset: "splits", provider: "one" },
          { dataset: "prices", provider: "two" },
        ] as const;
        yield* store.register(assets({ ...beta, name: "Beta's", symbols, routes }));
        yield* store.register(market("SOUTH", { closures: ["2024-05-01", "2024-03-07"] }));
        yield* store.register(market("FX", { kind: "fx" }));

        expect((yield* store.assets).assets).toEqual([
          alfa,
          { ...beta, name: "Beta's", symbols: symbols.toReversed(), routes: routes.toReversed() },
        ]);
        const { markets, revision } = yield* store.markets;
        expect(revision).toBe(9);
        expect(markets.map(({ id, kind }) => [id, kind])).toEqual([
          ["FX", "fx"],
          ["NORTH", "exchange"],
          ["SOUTH", "exchange"],
        ]);
        expect(markets[2]!.closures).toEqual(["2024-03-07", "2024-05-01"]);
        expect((yield* store.providers).providers.map(({ id }) => id)).toEqual(["one", "two"]);
        expect((yield* store.routes).routes).toEqual([{ dataset: "prices", provider: "one" }]);
      }),
    );

    run("quantities and money keep every digit", (store) =>
      Effect.gen(function* () {
        const holdings = [
          security("ALFA", "9223372036854775807"),
          security("BETA", "-9223372036854775808"),
          cash("CHF", "0"),
          cash("EUR", "-12345678901234567890.10"),
          cash("USD", "0.1000000000000000055511151231257827"),
        ];
        yield* store.register(portfolio({ snapshots: [snapshot("2024-03-04", ...holdings)] }));
        const { portfolio: stored } = yield* store.portfolio("week");
        expect(stored.snapshots).toEqual([{ date: "2024-03-04", holdings }]);
      }),
    );

    run("a portfolio gains snapshots, and its summary follows", (store) =>
      Effect.gen(function* () {
        yield* store.register(portfolio({ snapshots: [] }));
        expect((yield* store.portfolios).portfolios).toEqual([
          {
            id: "week",
            name: "Two securities",
            base_currency: "USD",
            status: "active",
            snapshot_count: 0,
            first_snapshot: null,
            last_snapshot: null,
          },
        ]);
        yield* store.register(portfolio({ snapshots: [snapshot("2024-03-08", cash("USD", "1"))] }));
        yield* store.register(
          portfolio({ name: "Renamed", status: "closed", snapshots: [snapshot("2024-03-04")] }),
        );
        const { portfolio: stored } = yield* store.portfolio("week");
        expect(stored).toEqual({
          ...week,
          name: "Renamed",
          status: "closed",
          snapshots: [snapshot("2024-03-04"), snapshot("2024-03-08", cash("USD", "1"))],
        });
        expect((yield* store.portfolios).portfolios).toMatchObject([
          { snapshot_count: 2, first_snapshot: "2024-03-04", last_snapshot: "2024-03-08" },
        ]);
      }),
    );

    const other = { ...alfa, id: "OTHER", symbols: [] };
    const refused: ReadonlyArray<[string, Registration, object]> = [
      [
        "a symbol of another asset",
        assets(other, { ...beta, id: "GAMMA", symbols: alfa.symbols }),
        { _tag: "symbol_taken", provider: "one", symbol: "ALFA.S", asset: "ALFA" },
      ],
      [
        "one symbol for two new assets",
        assets(
          { ...other, symbols: [{ provider: "two", symbol: "X" }] },
          { ...other, id: "GAMMA", symbols: [{ provider: "two", symbol: "X" }] },
        ),
        { _tag: "symbol_taken", provider: "two", symbol: "X", asset: "OTHER" },
      ],
      [
        "an asset in another market",
        assets(other, { ...alfa, market: "NORTH" }),
        { _tag: "field_fixed", id: "ALFA", field: "asset_market" },
      ],
      [
        "an asset in another currency",
        assets(other, { ...alfa, currency: "USD" }),
        { _tag: "field_fixed", id: "ALFA", field: "asset_currency" },
      ],
      ["an asset twice", assets(other, other), { _tag: "duplicate_asset", asset: "OTHER" }],
      [
        "an asset of an unknown market",
        assets(other, { ...other, id: "GAMMA", market: "WEST" }),
        { _tag: "unknown_market", market: "WEST" },
      ],
      [
        "an asset that trades on the FX calendar",
        assets({ ...other, market: "FX" }),
        { _tag: "unknown_market", market: "FX" },
      ],
      [
        "a symbol of an unknown provider",
        assets({ ...other, symbols: [{ provider: "three", symbol: "X" }] }),
        { _tag: "unknown_provider", provider: "three" },
      ],
      [
        "two symbols at one provider",
        assets({
          ...other,
          symbols: [
            { provider: "two", symbol: "X" },
            { provider: "two", symbol: "Y" },
          ],
        }),
        { _tag: "duplicate_symbol", asset: "OTHER", provider: "two" },
      ],
      [
        "two routes for one dataset",
        assets({
          ...beta,
          routes: [
            { dataset: "prices", provider: "one" },
            { dataset: "prices", provider: "one" },
          ],
        }),
        { _tag: "duplicate_route", asset: "BETA", dataset: "prices" },
      ],
      [
        "an asset that routes FX",
        assets({ ...beta, routes: [{ dataset: "fx", provider: "one" }] }),
        { _tag: "route_not_for_assets", asset: "BETA", dataset: "fx" },
      ],
      [
        "a route to a provider without a symbol",
        assets({ ...beta, routes: [{ dataset: "prices", provider: "two" }] }),
        { _tag: "route_without_symbol", asset: "BETA", provider: "two" },
      ],
      [
        "a default route to an unknown provider",
        { _tag: "route", route: { dataset: "splits", provider: "three" } },
        { _tag: "unknown_provider", provider: "three" },
      ],
      [
        "a second FX calendar",
        market("FX-2", { kind: "fx" }),
        { _tag: "fx_calendar_exists", market: "FX" },
      ],
      [
        "a market of another kind",
        market("NORTH", { kind: "fx" }),
        { _tag: "field_fixed", id: "NORTH", field: "market_kind" },
      ],
      [
        "a closure twice",
        market("NORTH", { closures: ["2024-03-07", "2024-03-07"] }),
        { _tag: "duplicate_closure", date: "2024-03-07" },
      ],
      [
        "a closure outside the covered dates",
        market("NORTH", { closures: ["2025-01-01"] }),
        { _tag: "closure_not_covered", date: "2025-01-01" },
      ],
      [
        "covered dates in reverse",
        market("NORTH", { covered_to: "2023-12-31" }),
        { _tag: "coverage_reversed" },
      ],
      [
        "other holdings on a recorded date",
        portfolio({
          name: "Renamed",
          snapshots: [snapshot("2024-03-01"), snapshot("2024-03-04", security("ALFA", "11"))],
        }),
        { _tag: "snapshot_exists", portfolio: "week", date: "2024-03-04" },
      ],
      [
        "two snapshots on one date",
        portfolio({ snapshots: [snapshot("2024-03-05"), snapshot("2024-03-05")] }),
        { _tag: "duplicate_snapshot", date: "2024-03-05" },
      ],
      [
        "an asset held twice",
        portfolio({
          snapshots: [snapshot("2024-03-05", security("ALFA", "1"), security("ALFA", "2"))],
        }),
        { _tag: "duplicate_holding", date: "2024-03-05", asset: "ALFA" },
      ],
      [
        "cash in one currency twice",
        portfolio({ snapshots: [snapshot("2024-03-05", cash("EUR"), cash("EUR"))] }),
        { _tag: "duplicate_cash", date: "2024-03-05", currency: "EUR" },
      ],
      [
        "an unknown asset",
        portfolio({
          name: "Renamed",
          snapshots: [snapshot("2024-03-05"), snapshot("2024-03-06", security("GAMMA"))],
        }),
        { _tag: "unknown_asset", asset: "GAMMA" },
      ],
      [
        "another base currency",
        portfolio({ base_currency: "EUR" }),
        { _tag: "field_fixed", id: "week", field: "portfolio_base_currency" },
      ],
    ];
    run(
      "a refusal says why and leaves everything as it was",
      (store) =>
        Effect.gen(function* () {
          const before = yield* contents(store);
          for (const [title, registration, reason] of refused) {
            expect(yield* Effect.flip(store.register(registration)), title).toEqual(reason);
          }
          expect(yield* contents(store)).toEqual(before);
        }),
      [...base, market("FX", { kind: "fx" }), portfolio()],
    );

    run("a symbol passes to another asset once it is given up", (store) =>
      Effect.gen(function* () {
        yield* store.register(
          assets({ ...alfa, symbols: beta.symbols }, { ...beta, symbols: alfa.symbols }),
        );
        yield* store.register(assets({ ...alfa, symbols: [] }));
        yield* store.register(assets({ ...alfa, id: "GAMMA", symbols: beta.symbols }));
        const { assets: stored } = yield* store.assets;
        expect(stored.map(({ id, symbols }) => [id, symbols[0]?.symbol])).toEqual([
          ["ALFA", undefined],
          ["BETA", "ALFA.S"],
          ["GAMMA", "BETA.N"],
        ]);
      }),
    );

    run("a capture has the snapshot in force before its interval", (store) =>
      Effect.gen(function* () {
        const dates = ["2024-01-02", "2024-02-01", "2024-03-04", "2024-03-08", "2024-04-01"];
        const snapshots = dates.map((date, index) => snapshot(date, cash("EUR", String(index))));
        yield* store.register(portfolio({ snapshots }));
        yield* store.register(portfolio({ id: "closed", status: "closed" }));
        yield* store.register(portfolio({ id: "later", snapshots: snapshots.slice(3) }));

        const between = (from: string, to: string) =>
          Effect.map(store.capture({ from, to }), ({ portfolios }) =>
            portfolios.map(({ id, snapshots }) => [id, ...snapshots.map(({ date }) => date)]),
          );
        expect(yield* between("2024-03-01", "2024-03-31")).toEqual([
          ["later", "2024-03-08"],
          ["week", "2024-02-01", "2024-03-04", "2024-03-08"],
        ]);
        expect(yield* between("2024-03-04", "2024-03-04")).toEqual([
          ["later"],
          ["week", "2024-03-04"],
        ]);
        const capture = yield* store.capture({ from: "2024-03-04", to: "2024-03-04" });
        expect(capture.revision).toBe(9);
        expect(capture.portfolios[1]).toEqual({ ...week, snapshots: [snapshots[2]] });
        expect(capture.assets).toEqual([alfa, beta]);
        expect(capture.markets).toEqual((yield* store.markets).markets);
      }),
    );

    run("registrations at the same time all count, and no reader sees half of one", (store) =>
      Effect.gen(function* () {
        // Every writer renames both assets, so a capture with two different names is a mixture.
        const writers = Array.from({ length: 6 }, (_, index) => `name ${index}`).map((name) =>
          store.register(assets({ ...alfa, name }, { ...beta, name })),
        );
        const readers = Array.from({ length: 10 }, () =>
          store.capture({ from: "2024-01-01", to: "2024-12-31" }),
        );
        const [changes, captures] = yield* Effect.all(
          [
            Effect.all(writers, { concurrency: "unbounded" }),
            Effect.all(readers, { concurrency: 2 }),
          ],
          { concurrency: 2 },
        );
        expect(changes.map(({ revision }) => revision).toSorted((a, b) => a - b)).toEqual([
          7, 8, 9, 10, 11, 12,
        ]);
        const names = new Map(changes.map(({ revision }, index) => [revision, `name ${index}`]));
        for (const { revision, assets } of captures) {
          const expected =
            revision === 6 ? ["Alfa", "Beta"] : [names.get(revision), names.get(revision)];
          expect(assets.map(({ name }) => name)).toEqual(expected);
        }
      }),
    );

    run("only one of two assets that want a symbol at the same time gets it", (store) =>
      Effect.gen(function* () {
        const symbols = [{ provider: "two", symbol: "X" }];
        const results = yield* Effect.forEach(
          ["GAMMA", "DELTA"],
          (id) => Effect.result(store.register(assets({ ...alfa, id, symbols }))),
          { concurrency: "unbounded" },
        );
        const refusals = results.filter(Result.isFailure).map(({ failure }) => failure);
        expect(refusals).toMatchObject([{ _tag: "symbol_taken", symbol: "X" }]);
        expect((yield* store.assets).assets).toHaveLength(3);
      }),
    );

    run(
      "the synthetic universe loads, and loading it again changes nothing",
      (store) =>
        Effect.gen(function* () {
          const { length } = syntheticUniverse();
          expect(yield* seed(store.register)).toEqual({ revision: length, changed: length });
          const loaded = yield* contents(store);
          expect(loaded.assets).toHaveLength(200);
          expect(loaded.portfolios).toHaveLength(50);
          expect(yield* seed(store.register)).toEqual({ revision: length, changed: 0 });
          expect(yield* contents(store)).toEqual(loaded);
        }),
      [],
    );
  });
};

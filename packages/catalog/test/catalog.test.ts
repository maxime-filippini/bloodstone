import { CatalogAsset, CatalogPortfolio, fromJson } from "@bloodstone/contracts";
import { Effect, Result } from "effect";
import { expect, test } from "vite-plus/test";
import {
  DatabaseError,
  makeMemory,
  makeSql,
  resolveRoute,
  syntheticUniverse,
} from "../src/index.ts";
import { openSqlite } from "./sqlite.ts";
import { catalogSuite } from "./suite.ts";

catalogSuite("the double", makeMemory);
catalogSuite("the D1 statements on Node's SQLite", () => makeSql(openSqlite().batch));

test("the synthetic universe is the same every time and satisfies the contracts", async () => {
  const universe = syntheticUniverse();
  expect(syntheticUniverse()).toEqual(universe);
  for (const each of universe) {
    if (each._tag === "portfolio") {
      await Effect.runPromise(fromJson(CatalogPortfolio)(JSON.stringify(each.portfolio)));
    }
    if (each._tag === "assets") {
      for (const asset of each.assets) {
        await Effect.runPromise(fromJson(CatalogAsset)(JSON.stringify(asset)));
      }
    }
  }
});

test("an asset's own route wins over the default, and a missing one is an error", () => {
  const asset: CatalogAsset = {
    id: "ALFA",
    name: "Alfa",
    market: "SOUTH",
    currency: "EUR",
    symbols: [
      { provider: "one", symbol: "A1" },
      { provider: "two", symbol: "A2" },
    ],
    routes: [{ dataset: "prices", provider: "two" }],
  };
  const defaults = [
    { dataset: "prices", provider: "one" },
    { dataset: "splits", provider: "one" },
  ] as const;
  const missing = { _tag: "missing_route", asset: "ALFA", dataset: "splits" };
  expect(resolveRoute(defaults, asset, "prices")).toEqual(Result.succeed(asset.symbols[1]));
  expect(resolveRoute(defaults, asset, "splits")).toEqual(Result.succeed(asset.symbols[0]));
  expect(resolveRoute([], asset, "splits")).toEqual(Result.fail(missing));
  expect(resolveRoute(defaults, { ...asset, symbols: [] }, "splits")).toEqual(Result.fail(missing));
});

test("the database refuses what the rules would, if anything ever got past them", async () => {
  const { batch, database } = openSqlite();
  database.exec(`
    insert into providers values ('one', 'One');
    insert into markets values ('FX', 'FX', 'fx', '2024-01-01', '2024-12-31');
    insert into assets values ('ALFA', 'Alfa', 'FX', 'EUR'), ('BETA', 'Beta', 'FX', 'EUR');
    insert into symbols values ('one', 'A', 'ALFA');
    insert into portfolios values ('week', 'Week', 'USD', 'active');
    insert into snapshots values ('week', '2024-03-04');
    insert into holdings values ('week', '2024-03-04', 'ALFA', '1', null, null);
    insert into holdings values ('week', '2024-03-04', null, null, 'EUR', '1.10');
  `);
  const refused = [
    ["insert into symbols values ('one', 'A', 'BETA')", "UNIQUE"],
    ["insert into symbols values ('one', 'A2', 'ALFA')", "UNIQUE"],
    ["insert into markets values ('FX-2', 'FX', 'fx', '2024-01-01', '2024-12-31')", "UNIQUE"],
    ["insert into snapshots values ('week', '2024-03-04')", "UNIQUE"],
    ["insert into holdings values ('week', '2024-03-04', 'ALFA', '2', null, null)", "UNIQUE"],
    ["insert into holdings values ('week', '2024-03-04', null, null, 'EUR', '2')", "UNIQUE"],
    ["insert into holdings values ('week', '2024-03-04', 'BETA', '2', 'EUR', '2')", "CHECK"],
    ["insert into holdings values ('week', '2024-03-04', 'BETA', null, null, null)", "CHECK"],
    ["insert into holdings values ('week', '2024-03-04', 'GAMMA', '2', null, null)", "FOREIGN KEY"],
    ["insert into asset_routes values ('BETA', 'prices', 'one')", "FOREIGN KEY"],
  ] as const;
  for (const [sql, constraint] of refused) {
    const error = await Effect.runPromise(Effect.flip(batch([{ sql, params: [] }])));
    expect(error.reason, sql).toContain(`${constraint} constraint failed`);
  }
});

test("a database error keeps the constraint and drops everything else", () => {
  const reason = (message: string) => DatabaseError.from(new Error(message)).reason;
  expect(reason("D1_ERROR: UNIQUE constraint failed: symbols.provider, symbols.symbol: X")).toBe(
    "UNIQUE constraint failed: symbols.provider, symbols.symbol",
  );
  expect(reason('D1_ERROR: near "secret": syntax error: SQLITE_ERROR')).toBe("SQLITE_ERROR");
  expect(reason("no such holding: 1250.50")).toBe("The database did not answer.");
});

// The catalog's records in both languages. `contracts.test.ts` covers what all contracts share.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Effect, Exit, type Schema } from "effect";
import { expect, test } from "vite-plus/test";
import {
  CatalogAsset,
  CatalogConflict,
  CatalogMarket,
  CatalogPortfolio,
  fromJson,
  toJson,
} from "../src/index.ts";

const tool = fileURLToPath(new URL("../dist/contracts", import.meta.url));

const schemas = {
  catalog_market: CatalogMarket,
  catalog_asset: CatalogAsset,
  catalog_portfolio: CatalogPortfolio,
  catalog_conflict: CatalogConflict,
};
type Name = keyof typeof schemas;

/** Each side reads one line of JSON and writes it again. `undefined` means that it refused. */
const throughBlood = (name: Name, input: string) => {
  const { status, stdout } = spawnSync(tool, ["echo", name], { encoding: "utf8", input });
  expect(status).toBe(0);
  return stdout.startsWith("!") ? undefined : stdout.trimEnd();
};
const throughTypeScript = (name: Name, text: string) => {
  const schema = schemas[name] as Schema.Codec<unknown>;
  const exit = Effect.runSyncExit(Effect.flatMap(fromJson(schema)(text), toJson(schema)));
  return Exit.isSuccess(exit) ? exit.value : undefined;
};

const market = {
  id: "NORTH",
  name: "North",
  kind: "exchange",
  covered_from: "2024-01-01",
  covered_to: "2024-12-31",
  closures: ["2024-03-07"],
};
const asset = {
  id: "ALFA",
  name: "Alfa",
  market: "NORTH",
  currency: "EUR",
  symbols: [{ provider: "one", symbol: "ALFA.N" }],
  routes: [{ dataset: "prices", provider: "one" }],
};
const portfolio = {
  id: "week",
  name: "Week",
  base_currency: "USD",
  status: "active",
  snapshots: [
    {
      date: "2024-03-04",
      holdings: [
        { _tag: "security", asset: "ALFA", quantity: "9007199254740993" },
        { _tag: "cash", currency: "EUR", amount: "-12345678901234567890.10" },
      ],
    },
  ],
};
const conflict = { _tag: "symbol_taken", provider: "one", symbol: "ALFA.N", asset: "ALFA" };

test.each<[string, Name, unknown]>([
  ["a market", "catalog_market", market],
  ["the FX calendar", "catalog_market", { ...market, kind: "fx", closures: [] }],
  ["an asset", "catalog_asset", asset],
  ["the longest ID", "catalog_asset", { ...asset, id: `a${"-".repeat(63)}` }],
  ["an ID with every kind of character", "catalog_asset", { ...asset, id: "9a.B_c-D" }],
  ["a label outside ASCII", "catalog_asset", { ...asset, name: 'é "\\ \u{1f4c8}' }],
  ["a portfolio", "catalog_portfolio", portfolio],
  ["a conflict", "catalog_conflict", conflict],
])("%s survives both directions", (_, name, contract) => {
  const text = JSON.stringify(contract);
  const fromBlood = throughBlood(name, text);
  expect(fromBlood).toBeDefined();
  const back = throughTypeScript(name, fromBlood!);
  expect(back).toBeDefined();
  expect(JSON.parse(back!)).toEqual(contract);
  expect(throughBlood(name, back!)).toBe(fromBlood);
});

test.each<[string, Name, unknown]>([
  ["an empty ID", "catalog_asset", { ...asset, id: "" }],
  ["an ID past 64 characters", "catalog_asset", { ...asset, id: "a".repeat(65) }],
  ["an ID that starts with a dot", "catalog_asset", { ...asset, id: ".." }],
  ["an ID with a slash", "catalog_asset", { ...asset, id: "a/b" }],
  ["an ID with a space", "catalog_asset", { ...asset, id: "a b" }],
  ["an ID outside ASCII", "catalog_asset", { ...asset, id: "é" }],
  ["an ID with a line break", "catalog_asset", { ...asset, id: "a\n" }],
  ["an empty label", "catalog_asset", { ...asset, name: "" }],
  ["a label with a null character", "catalog_asset", { ...asset, name: "a\u0000b" }],
  ["a label with a line break", "catalog_asset", { ...asset, name: "a\nb" }],
  ["a label with a delete character", "catalog_asset", { ...asset, name: "a\u007f" }],
  [
    "an unknown dataset",
    "catalog_asset",
    { ...asset, routes: [{ dataset: "news", provider: "one" }] },
  ],
  ["an unknown kind of market", "catalog_market", { ...market, kind: "otc" }],
  ["a closure that does not exist", "catalog_market", { ...market, closures: ["2023-02-29"] }],
  ["an unknown status", "catalog_portfolio", { ...portfolio, status: "paused" }],
  ["an unknown conflict", "catalog_conflict", { ...conflict, _tag: "other" }],
])("%s is refused by both sides", (_, name, contract) => {
  const text = JSON.stringify(contract);
  expect(throughBlood(name, text)).toBeUndefined();
  expect(throughTypeScript(name, text)).toBeUndefined();
});

import type {
  CatalogAsset,
  CatalogChange,
  CatalogMarket,
  CatalogPortfolio,
  Holding,
} from "@bloodstone/contracts";
import { Effect } from "effect";
import type { Registration } from "./rules.ts";

/** Assets in one registration. Each one is a single transaction and a single request. */
const chunkSize = 100;

/** Numbers that look random and are the same on every run (mulberry32). */
const makeRandom = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (mixed ^ (mixed >>> 14)) >>> 0;
  };
  /** An integer from `low` to `high`, both included. */
  return (low: number, high: number) => low + (next() % (high - low + 1));
};

const calendar = { covered_from: "2015-01-01", covered_to: "2026-12-31" };

/** Fixed holidays and one invented weekday a year. No real exchange has these closures. */
const closures = (random: ReturnType<typeof makeRandom>) =>
  Array.from({ length: 12 }, (_, index) => 2015 + index).flatMap((year) => {
    const invented = new Date(Date.UTC(year, random(2, 9), random(1, 20)));
    while ([0, 6].includes(invented.getUTCDay())) invented.setUTCDate(invented.getUTCDate() + 1);
    return [`${year}-01-01`, invented.toISOString().slice(0, 10), `${year}-12-25`];
  });

/**
 * A synthetic universe of 200 assets and 50 portfolios, always the same. Each registration needs
 * only the ones before it. None of it describes a real security, market or portfolio.
 */
export const syntheticUniverse = (): ReadonlyArray<Registration> => {
  const random = makeRandom(20240304);

  const exchanges = [
    { id: "NORTH", currency: "USD" },
    { id: "SOUTH", currency: "EUR" },
    { id: "EAST", currency: "GBP" },
  ];
  const markets: ReadonlyArray<CatalogMarket> = [
    ...exchanges.map(({ id }) => ({
      id,
      name: `Synthetic exchange ${id}`,
      kind: "exchange" as const,
      ...calendar,
      closures: closures(random),
    })),
    { id: "FX", name: "Synthetic FX", kind: "fx", ...calendar, closures: closures(random) },
  ];

  const assets = Array.from({ length: 200 }, (_, index): CatalogAsset => {
    const { id: market, currency } = exchanges[random(0, exchanges.length - 1)]!;
    const id = `SYN-${String(index + 1).padStart(3, "0")}`;
    const main = { provider: "synthetic", symbol: `${id}.${market}` };
    // One asset in ten takes its prices from the second provider.
    const rerouted = index % 10 === 0;
    return {
      id,
      name: `Synthetic security ${index + 1}`,
      market,
      currency,
      symbols: rerouted ? [main, { provider: "synthetic-2", symbol: id }] : [main],
      routes: rerouted ? [{ dataset: "prices", provider: "synthetic-2" }] : [],
    };
  });

  const portfolios = Array.from({ length: 50 }, (_, index): CatalogPortfolio => {
    const held = Array.from({ length: random(5, 20) }, () => random(0, assets.length - 1));
    const cash = random(1, 3);
    return {
      id: `PF-${String(index + 1).padStart(2, "0")}`,
      name: `Synthetic portfolio ${index + 1}`,
      base_currency: exchanges[index % exchanges.length]!.currency,
      status: "active",
      // On the first of the month, every quarter from January 2023.
      snapshots: Array.from({ length: random(1, 8) }, (_, quarter) => ({
        date: new Date(Date.UTC(2023, quarter * 3, 1)).toISOString().slice(0, 10),
        holdings: [
          ...[...new Set(held)].map((asset): Holding => ({
            _tag: "security",
            asset: assets[asset]!.id,
            quantity: String(random(1, 50_000)),
          })),
          ...exchanges.slice(0, cash).map(({ currency }): Holding => ({
            _tag: "cash",
            currency,
            amount: `${random(-5_000, 250_000)}.${String(random(0, 99)).padStart(2, "0")}`,
          })),
        ],
      })),
    };
  });

  return [
    { _tag: "provider", provider: { id: "synthetic", name: "Synthetic data" } },
    { _tag: "provider", provider: { id: "synthetic-2", name: "Second synthetic source" } },
    ...(["fx", "prices", "splits"] as const).map((dataset): Registration => ({
      _tag: "route",
      route: { dataset, provider: "synthetic" },
    })),
    ...markets.map((market): Registration => ({ _tag: "market", market })),
    ...Array.from({ length: Math.ceil(assets.length / chunkSize) }, (_, index): Registration => ({
      _tag: "assets",
      assets: assets.slice(index * chunkSize, (index + 1) * chunkSize),
    })),
    ...portfolios.map((portfolio): Registration => ({ _tag: "portfolio", portfolio })),
  ];
};

/**
 * Registers the synthetic universe through the repository or an API client, and counts what
 * changed. After an interruption, run it again: what is already there changes nothing.
 */
export const seed = <E, R>(
  register: (registration: Registration) => Effect.Effect<CatalogChange, E, R>,
) =>
  Effect.map(Effect.forEach(syntheticUniverse(), register), (changes) => ({
    revision: changes.at(-1)!.revision,
    changed: changes.filter(({ changed }) => changed).length,
  }));

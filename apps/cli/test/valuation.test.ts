import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";

type Export = (input: number, length: number, result: number, slots: number) => number;
const { instance } = await WebAssembly.instantiate(
  await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm"))),
);
const engine = instance.exports as {
  memory: WebAssembly.Memory;
  __wasm_call_ctors(): void;
  blood_alloc(size: number, align: number): number;
  blood_free(pointer: number, size: number): void;
  plan_portfolios: Export;
  value_portfolios: Export;
};
engine.__wasm_call_ctors();

/** Passes text to an export and copies its answer out. Frees both buffers. */
const callWasm = (run: Export, text: string) => {
  const input = new TextEncoder().encode(text);
  const pointer = engine.blood_alloc(input.length, 16) >>> 0;
  const result = engine.blood_alloc(8, 16) >>> 0;
  expect(pointer && result).not.toBe(0);
  new Uint8Array(engine.memory.buffer, pointer, input.length).set(input);
  expect(run(pointer, input.length, result, 2)).toBe(0);
  // The call may have grown the memory, so look at it again.
  const [at, length] = new Uint32Array(engine.memory.buffer, result, 2) as unknown as [
    number,
    number,
  ];
  const answer = new TextDecoder().decode(new Uint8Array(engine.memory.buffer, at, length));
  engine.blood_free(at, length);
  engine.blood_free(result, 8);
  engine.blood_free(pointer, input.length);
  return answer;
};

const bloodstone = fileURLToPath(new URL("../dist/bloodstone", import.meta.url));
const callNative = (command: string, input: string) => {
  const { status, stdout, stderr } = spawnSync(bloodstone, [command], { encoding: "utf8", input });
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return stdout.trimEnd();
};

/** Runs a request natively and in Wasm, which must answer with the same bytes. */
const both = <T>(command: "plan" | "value", request: unknown): T => {
  const text = JSON.stringify(request);
  const native = callNative(command, text);
  expect(callWasm(engine[`${command}_portfolios`], text)).toBe(native);
  return JSON.parse(native) as T;
};

type Planned = {
  outcome: {
    _tag: string;
    series: { _tag: string }[];
    portfolios: { _tag: string; plan: Record<string, unknown> }[];
  };
};
type Return = {
  start_date: string;
  end_date: string;
  value: { _tag: "value"; value: number } | { _tag: "withheld"; reasons: string[] };
};
type Valued = {
  outcome: {
    _tag: string;
    portfolios: {
      _tag: string;
      valuation: {
        base_date: string;
        returns: Return[];
        coverage: { valid: number; withheld: number };
      };
    }[];
  };
};

interface Case {
  id: string;
  asOf: string;
  baseCurrency: string;
  closedDates: Record<"NORTH" | "SOUTH" | "FX", string[]>;
  snapshots: { date: string; holdings: Record<string, string>[] }[];
  securities: Record<
    string,
    {
      currency: string;
      market: string;
      quotes: { date: string; close: number; adjustedClose: number | null }[];
      splits: { exDate: string; newShares: number; oldShares: number }[];
    }
  >;
  fx: Record<string, { date: string; rate: number }[]>;
  expected: {
    baseDate: string;
    returns: { date: string; value: number | null; reasons?: string[] }[];
  };
}
const { cases } = JSON.parse(
  await readFile(new URL("../../../fixtures/financial/valuation.json", import.meta.url), "utf8"),
) as { cases: Case[] };

/** The two requests of a case. The plans go into the second one. */
const requests = (c: Case) => {
  const calendar = (closures: string[]) => ({ first: "2024-01-01", last: "2024-12-31", closures });
  const pair = (name: string) => ({ base: name.slice(0, 3), quote: name.slice(4) });
  const { FX, ...markets } = c.closedDates;
  const securities = Object.entries(c.securities);
  return {
    plan: {
      version: 1,
      policy: 1,
      as_of: c.asOf,
      portfolios: [
        {
          portfolio: c.id,
          base_currency: c.baseCurrency,
          start: null as string | null,
          snapshots: c.snapshots.map(({ date, holdings }) => ({
            date,
            holdings: holdings.map((held) => ({
              _tag: "asset" in held ? "security" : "cash",
              ...held,
            })),
          })),
        },
      ],
      catalog: {
        assets: securities.map(([asset, { currency, market }]) => ({ asset, market, currency })),
        markets: Object.entries(markets).map(([market, closures]) => ({
          market,
          calendar: calendar(closures),
        })),
        fx: calendar(FX),
        pairs: Object.keys(c.fx).map(pair),
      },
    },
    observations: {
      version: 1,
      prices: securities.map(([asset, { quotes }]) => ({
        asset,
        rows: quotes.map(({ date, close, adjustedClose }) => ({
          date,
          close,
          adjusted_close: adjustedClose,
        })),
      })),
      splits: securities.map(([asset, { splits }]) => ({
        asset,
        rows: splits.map(({ exDate, newShares, oldShares }) => ({
          date: exDate,
          ratio: newShares / oldShares,
        })),
      })),
      rates: Object.entries(c.fx).map(([name, rows]) => ({ pair: pair(name), rows })),
    },
  };
};

const plansOf = (planned: Planned) => planned.outcome.portfolios.map(({ plan }) => plan);

test("the fixtures are all here", () => {
  expect(cases).toHaveLength(17);
});

test.each(cases)("$id matches in the native CLI and in Wasm", (c) => {
  const { plan, observations } = requests(c);
  const plans = plansOf(both<Planned>("plan", plan));
  const [portfolio] = both<Valued>("value", { ...observations, plans }).outcome.portfolios;
  expect(portfolio!._tag).toBe("valued");
  const { base_date, returns } = portfolio!.valuation;
  expect(base_date).toBe(c.expected.baseDate);
  expect(returns).toHaveLength(c.expected.returns.length);
  c.expected.returns.forEach((want, i) => {
    const start = i === 0 ? c.expected.baseDate : c.expected.returns[i - 1]!.date;
    expect(returns[i]).toMatchObject({ start_date: start, end_date: want.date });
    const got = returns[i]!.value;
    if (want.value === null) {
      expect(got).toEqual({ _tag: "withheld", reasons: want.reasons });
    } else {
      // The absolute tolerance of docs/CONVENTIONS.md.
      expect(got._tag === "value" && Math.abs(got.value - want.value)).toBeLessThanOrEqual(1e-12);
    }
  });
});

test("a batch gives each portfolio what it gets alone, and one refusal stops no other", () => {
  const week = requests(cases.find(({ id }) => id === "two-security-week")!);
  const [usd] = week.plan.portfolios;
  const portfolios = [
    usd!,
    { ...usd!, portfolio: "late", start: "2024-03-07" },
    { ...usd!, portfolio: "in-euro", base_currency: "EUR" },
    { ...usd!, portfolio: "in-yen", base_currency: "JPY" },
  ];
  const planned = both<Planned>("plan", { ...week.plan, portfolios });
  expect(planned.outcome.portfolios.map(({ _tag }) => _tag)).toEqual([
    "planned",
    "planned",
    "planned",
    "refused",
  ]);
  // Three portfolios of the same two assets and one pair, each requested once.
  expect(planned.outcome.series).toHaveLength(5);
  const plans = plansOf(planned).slice(0, 3);
  const batch = both<Valued>("value", { ...week.observations, plans });
  portfolios.slice(0, 3).forEach((portfolio, i) => {
    const alone = both<Planned>("plan", { ...week.plan, portfolios: [portfolio] });
    expect(plansOf(alone)).toEqual([plans[i]]);
    expect(both<Valued>("value", { ...week.observations, plans: [plans[i]] }).outcome).toEqual({
      _tag: "valued",
      portfolios: [batch.outcome.portfolios[i]],
    });
  });
});

test("every series of a plan can be asked for as it stands", () => {
  const { plan } = requests(cases.find(({ id }) => id === "two-security-week")!);
  const { series } = both<Planned>("plan", plan).outcome;
  expect(new Set(series.map(({ _tag }) => _tag))).toEqual(
    new Set(["prices", "splits", "fx_rates"]),
  );
  for (const wanted of series) {
    const request = { version: 1, policy: 1, provider: "eodhd", series: wanted, as_of: plan.as_of };
    const { status, stdout } = spawnSync(bloodstone, ["normalize", JSON.stringify(request)], {
      encoding: "utf8",
      input: "[]",
    });
    expect(status).toBe(0);
    expect(JSON.parse(stdout.split("\n")[0]!)).toMatchObject({ series: wanted });
  }
});

test("a request that cannot be read is answered, not trapped on", () => {
  for (const command of ["plan", "value"] as const) {
    expect(both(command, { version: 9 })).toMatchObject({
      outcome: { _tag: "refused", error: { _tag: "unreadable" } },
    });
  }
  // A slot of the wrong size is a mistake of the caller, so it has a status instead.
  expect(engine.plan_portfolios(0, 0, 0, 0)).toBe(1);
});

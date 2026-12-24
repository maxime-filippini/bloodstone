// Recomputes every expected value in this directory from its inputs. Run `node check.ts`.
// Valuation uses exact rational arithmetic. `node check.ts --write` regenerates series.json.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const DAY = 86_400_000;
const file = (name: string) => new URL(name, import.meta.url);
const read = <T>(name: string): T => JSON.parse(readFileSync(file(name), "utf8")) as T;

// ---------------------------------------------------------------------------------------------
// Exact fractions

class Q {
  readonly n: bigint;
  readonly d: bigint;
  constructor(n: bigint, d: bigint = 1n) {
    assert(d !== 0n, "division by zero");
    let [a, b] = [n < 0n ? -n : n, d < 0n ? -d : d];
    while (b !== 0n) [a, b] = [b, a % b];
    const g = d < 0n ? -a : a;
    this.n = n / g;
    this.d = d / g;
  }
  static of(value: number | string): Q {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
    assert(match, `not a plain decimal: ${value}`);
    const [, sign, whole = "", fraction = ""] = match;
    const n = BigInt(whole + fraction);
    return new Q(sign === "-" ? -n : n, 10n ** BigInt(fraction.length));
  }
  add = (o: Q) => new Q(this.n * o.d + o.n * this.d, this.d * o.d);
  mul = (o: Q) => new Q(this.n * o.n, this.d * o.d);
  div = (o: Q) => new Q(this.n * o.d, this.d * o.n);
  toString = () => (this.d === 1n ? `${this.n}` : `${this.n}/${this.d}`);
}
const ZERO = new Q(0n);
const ONE = new Q(1n);
const MINUS_ONE = new Q(-1n);

// ---------------------------------------------------------------------------------------------
// Observations

interface ObservationCase {
  id: string;
  kind: "prices" | "fx_rates" | "splits";
  asOf: string;
  body: Record<string, unknown>[];
  expected: {
    accepted: number[];
    rejected: { index: number; reason: string }[];
    afterCutoff: number;
    failure: Maybe<string>;
  };
}

function normalize({ kind, asOf, body }: ObservationCase): ObservationCase["expected"] {
  const isDate = (v: unknown): v is string =>
    typeof v === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    !Number.isNaN(time(v)) &&
    new Date(time(v)).toISOString().startsWith(v);
  const isPositive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
  const problem = (row: Record<string, unknown>) => {
    if (kind === "splits") {
      const parts = String(row.split).split("/").map(Number);
      return parts.length === 2 && parts.every(isPositive) ? null : "invalid_ratio";
    }
    if (row.close === null || row.close === undefined) return "missing_close";
    if (!isPositive(row.close)) return "invalid_close";
    if (kind === "fx_rates") return null;
    const prices = [row.open, row.high, row.low, row.adjusted_close];
    const volume = row.volume ?? 0;
    const valid =
      prices.every((v) => v === null || v === undefined || isPositive(v)) &&
      (volume === 0 || isPositive(volume));
    return valid ? null : "invalid_field";
  };
  const ratio = (row: Record<string, unknown>) => {
    const [after = NaN, before = NaN] = String(row.split).split("/").map(Number);
    return after / before;
  };
  const content = (row: Record<string, unknown>) =>
    kind === "fx_rates"
      ? String(row.close)
      : kind === "splits"
        ? String(ratio(row))
        : JSON.stringify([row.open, row.high, row.low, row.close, row.adjusted_close, row.volume]);

  const rejected: { index: number; reason: string }[] = [];
  const byDate = new Map<string, number[]>();
  let afterCutoff = 0;
  for (const [index, row] of body.entries()) {
    const date = row.date;
    if (!isDate(date)) rejected.push({ index, reason: "invalid_date" });
    else if (date > asOf) afterCutoff++;
    else {
      const reason = problem(row);
      if (reason) rejected.push({ index, reason });
      else byDate.set(date, [...(byDate.get(date) ?? []), index]);
    }
  }
  const accepted: number[] = [];
  for (const [, indexes] of [...byDate].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [first, ...others] = indexes;
    const agree = new Set(indexes.map((i) => content(body[i] ?? {}))).size === 1;
    if (agree && first !== undefined) accepted.push(first);
    for (const index of agree ? others : indexes)
      rejected.push({ index, reason: agree ? "duplicate_date" : "conflicting_date" });
  }
  rejected.sort((a, b) => a.index - b.index);
  const failure = accepted.length === 0 && kind !== "splits" ? "no_usable_observations" : null;
  return { accepted, rejected, afterCutoff, failure };
}

// ---------------------------------------------------------------------------------------------
// Valuation

interface Policy {
  policyVersion: number;
  valuation: { maxQuoteAgeDays: number; adjustmentResidual: { min: number; max: number } };
  models: (Model & { id: string })[];
  backtest: { smallSampleBelow: number };
}
interface Quote {
  date: string;
  close: number;
  adjustedClose: number | null;
}
interface Security {
  currency: string;
  market: string;
  quotes: Quote[];
  splits: { exDate: string; newShares: number; oldShares: number }[];
}
type Holding = { asset: string; quantity: string } | { currency: string; amount: string };
interface ReturnRow {
  date: string;
  value: number | null;
  exact?: string;
  reasons?: string[];
}
interface ValuationCase {
  id: string;
  asOf: string;
  baseCurrency: string;
  closedDates: Record<string, string[]>;
  snapshots: { date: string; holdings: Holding[] }[];
  securities: Record<string, Security>;
  fx: Record<string, { date: string; rate: number }[]>;
  expected: { baseDate: string; returns: ReturnRow[] };
}

const REASONS = [
  "missing_quote",
  "stale_quote",
  "missing_adjustment",
  "unexplained_adjustment",
  "missing_fx",
  "stale_fx",
  "nonpositive_start_value",
];
const time = (date: string) => Date.parse(`${date}T00:00:00Z`);
const nextDay = (date: string) => new Date(time(date) + DAY).toISOString().slice(0, 10);
const previousDay = (date: string) => new Date(time(date) - DAY).toISOString().slice(0, 10);

function valuate(c: ValuationCase, policy: Policy) {
  const isOpen = (market: string, date: string) => {
    const closed = c.closedDates[market];
    assert(closed, `no calendar for ${market}`);
    const weekday = new Date(time(date)).getUTCDay();
    return weekday !== 0 && weekday !== 6 && !closed.includes(date);
  };
  // The observation of the market's latest open day, or the reason there is none.
  const observe = <T extends { date: string }>(rows: T[], market: string, date: string) => {
    let day = date;
    while (!isOpen(market, day)) day = previousDay(day);
    const row = rows.find((r) => r.date === day);
    if (!row) return "missing";
    const age = (time(date) - time(day)) / DAY;
    return age > policy.valuation.maxQuoteAgeDays ? "stale" : row;
  };
  const security = (asset: string) => {
    const found = c.securities[asset];
    assert(found, `unknown asset ${asset}`);
    return found;
  };
  // An ex-date on a closed day takes effect on the market's next open day.
  const splitsOf = (s: Security) =>
    s.splits.map((split) => {
      let exDate = split.exDate;
      while (!isOpen(s.market, exDate)) exDate = nextDay(exDate);
      return { ...split, exDate };
    });
  const holdingsAt = (date: string) => c.snapshots.findLast((s) => s.date <= date);
  const isPortfolioDate = (date: string, holdings: Holding[]) => {
    const markets = holdings.flatMap((h) => ("asset" in h ? [security(h.asset).market] : []));
    return (markets.length > 0 ? markets : ["FX"]).some((m) => isOpen(m, date));
  };
  const rate = (currency: string, date: string): Q | string => {
    if (currency === c.baseCurrency) return ONE;
    const direct = c.fx[`${currency}/${c.baseCurrency}`];
    const rows = direct ?? c.fx[`${c.baseCurrency}/${currency}`];
    assert(rows, `no pair for ${currency}`);
    const row = observe(rows, "FX", date);
    if (typeof row === "string") return `${row}_fx`;
    return direct ? Q.of(row.rate) : ONE.div(Q.of(row.rate));
  };
  // Shares held at `date`, or a reason when a price adjustment since the snapshot is unexplained.
  const sharesAt = (s: Security, quantity: string, since: string, date: string): Q | string => {
    let shares = Q.of(quantity);
    const splits = splitsOf(s);
    const quotes = s.quotes.filter((r) => r.adjustedClose !== null && isOpen(s.market, r.date));
    for (const [i, now] of quotes.entries()) {
      const before = quotes[i - 1];
      if (!before || now.date <= since || now.date > date) continue;
      let residual =
        Number(now.adjustedClose) / Number(before.adjustedClose) / (now.close / before.close);
      for (const split of splits)
        if (split.exDate > before.date && split.exDate <= now.date)
          residual /= split.newShares / split.oldShares;
      const { min, max } = policy.valuation.adjustmentResidual;
      if (residual < min || residual > max) return "unexplained_adjustment";
    }
    for (const split of splits)
      if (split.exDate > since && split.exDate <= date)
        shares = shares.mul(Q.of(split.newShares)).div(Q.of(split.oldShares));
    return shares;
  };

  const between = (from: string, to: string): ReturnRow => {
    const snapshot = holdingsAt(from);
    assert(snapshot);
    const reasons = new Set<string>();
    const use = (value: Q | string) => {
      if (typeof value !== "string") return value;
      reasons.add(value);
      return ONE;
    };
    let start = ZERO;
    let gain = ZERO;
    for (const h of snapshot.holdings) {
      const isCash = "currency" in h;
      const currency = isCash ? h.currency : security(h.asset).currency;
      const rateBefore = use(rate(currency, from));
      let growth = use(rate(currency, to)).div(rateBefore);
      let value = rateBefore;
      if (isCash) value = value.mul(Q.of(h.amount));
      else {
        const s = security(h.asset);
        const [before, now] = [observe(s.quotes, s.market, from), observe(s.quotes, s.market, to)];
        if (typeof before === "string") reasons.add(`${before}_quote`);
        if (typeof now === "string") reasons.add(`${now}_quote`);
        value = value.mul(use(sharesAt(s, h.quantity, snapshot.date, from)));
        if (typeof before === "string" || typeof now === "string") continue;
        if (before.adjustedClose === null || now.adjustedClose === null) {
          reasons.add("missing_adjustment");
          continue;
        }
        value = value.mul(Q.of(before.close));
        growth = growth.mul(Q.of(now.adjustedClose)).div(Q.of(before.adjustedClose));
      }
      start = start.add(value);
      gain = gain.add(value.mul(growth.add(MINUS_ONE)));
    }
    if (reasons.size === 0 && start.n <= 0n) reasons.add("nonpositive_start_value");
    if (reasons.size > 0)
      return { date: to, value: null, reasons: REASONS.filter((r) => reasons.has(r)) };
    const exact = gain.div(start);
    return { date: to, value: Number(exact.n) / Number(exact.d), exact: exact.toString() };
  };

  const first = c.snapshots[0];
  assert(first);
  let baseDate = first.date;
  while (!isPortfolioDate(baseDate, holdingsAt(baseDate)?.holdings ?? []))
    baseDate = nextDay(baseDate);
  const returns: ReturnRow[] = [];
  let previous = baseDate;
  for (let date = nextDay(baseDate); date <= c.asOf; date = nextDay(date)) {
    if (!isPortfolioDate(date, holdingsAt(previous)?.holdings ?? [])) continue;
    returns.push(between(previous, date));
    previous = date;
  }
  return { baseDate, returns };
}

// ---------------------------------------------------------------------------------------------
// Forecasts and backtests

type Model =
  | { type: "historical"; confidence: number; window: number; interpolation: "linear" }
  | { type: "gaussian_ewma"; confidence: number; mean: number; decay: number; backcast: number };
type Maybe<T> = T | null;

/** Upper tail of a chi-squared variable with one degree of freedom. */
function chiSquaredTail(x: number): number {
  const z = Math.sqrt(x / 2);
  if (z < 2) {
    let [term, sum] = [z, z];
    for (let k = 1; Math.abs(term) > 1e-18; k++) {
      term *= -(z * z) / k;
      sum += term / (2 * k + 1);
    }
    return 1 - (2 / Math.sqrt(Math.PI)) * sum;
  }
  let fraction = z;
  for (let k = 200; k > 0; k--) fraction = z + k / 2 / fraction;
  return Math.exp(-z * z) / Math.sqrt(Math.PI) / fraction;
}

/** Lower standard normal quantile for a probability below one half. */
function normalQuantile(probability: number): number {
  let [low, high] = [-10, 0];
  for (let i = 0; i < 100; i++) {
    const middle = (low + high) / 2;
    if (chiSquaredTail(middle * middle) / 2 < probability) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/** The quantile at each date, or the reason there is none. */
function forecast(model: Model, returns: Maybe<number>[]): (number | string)[] {
  const tail = 1 - model.confidence;
  const valid: number[] = [];
  let variance = 0;
  return returns.map((r) => {
    if (r !== null) valid.push(r);
    if (model.type === "historical") {
      if (valid.length < model.window) return "insufficient_history";
      const sorted = valid.slice(-model.window).sort((a, b) => a - b);
      const position = (model.window - 1) * tail;
      const low = Math.floor(position);
      const at = (i: number) => sorted[Math.min(i, model.window - 1)] ?? Number.NaN;
      return at(low) + (position - low) * (at(low + 1) - at(low));
    }
    if (valid.length < model.backcast) return "insufficient_history";
    if (r !== null)
      variance =
        valid.length === model.backcast
          ? valid.reduce((sum, v) => sum + v * v, 0) / model.backcast
          : model.decay * variance + (1 - model.decay) * r * r;
    if (variance === 0) return "zero_volatility";
    return model.mean + Math.sqrt(variance) * normalQuantile(tail);
  });
}

function compare(quantiles: (number | string)[], returns: Maybe<number>[]) {
  const excluded = { return_withheld: 0, insufficient_history: 0, zero_volatility: 0 };
  const exceptions = returns.map((r, i) => {
    const quantile = quantiles[i - 1] ?? "insufficient_history";
    if (r === null) excluded.return_withheld++;
    else if (typeof quantile === "number") return r < quantile;
    else excluded[quantile as keyof typeof excluded]++;
    return null;
  });
  return { exceptions, excluded };
}

interface Kupiec {
  comparisons: number;
  exceptions: number;
  expectedRate: number;
  observedRate: Maybe<number>;
  likelihoodRatio: Maybe<number>;
  pValue: Maybe<number>;
  diagnostic: Maybe<string>;
}

function kupiec(n: number, x: number, confidence: number, policy: Policy): Kupiec {
  const p = 1 - confidence;
  const counts = { comparisons: n, exceptions: x, expectedRate: p };
  if (n === 0)
    return {
      ...counts,
      observedRate: null,
      likelihoodRatio: null,
      pValue: null,
      diagnostic: "no_comparisons",
    };
  const xlog = (count: number, q: number) => (count === 0 ? 0 : count * Math.log(q));
  const fit = (q: number) => xlog(n - x, 1 - q) + xlog(x, q);
  const likelihoodRatio = Math.max(0, -2 * (fit(p) - fit(x / n)));
  return {
    ...counts,
    observedRate: x / n,
    likelihoodRatio,
    pValue: chiSquaredTail(likelihoodRatio),
    diagnostic: n < policy.backtest.smallSampleBelow ? "small_sample" : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Comparison

const near = (actual: number, expected: number, tolerance: number, label: string) =>
  assert(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not ${expected}`);

function sameQuantiles(actual: (number | string)[], expected: Maybe<number>[], label: string) {
  assert.equal(actual.length, expected.length, label);
  for (const [i, e] of expected.entries()) {
    const a = actual[i];
    if (e === null || typeof a !== "number") assert(e === null && typeof a === "string", label);
    else near(a, e, 1e-10 * Math.abs(e), `${label}[${i}]`);
  }
}

function sameKupiec(actual: Kupiec, expected: Kupiec, label: string) {
  const { likelihoodRatio, pValue, expectedRate, ...exact } = expected;
  assert.deepEqual({ ...actual, ...exact }, actual, label);
  near(actual.expectedRate, expectedRate, 1e-12, label);
  assert.equal(actual.pValue === null, pValue === null, label);
  if (likelihoodRatio === null || pValue === null) return;
  near(actual.likelihoodRatio ?? Number.NaN, likelihoodRatio, 1e-10, `${label} ratio`);
  near(actual.pValue ?? Number.NaN, pValue, likelihoodRatio === 0 ? 1e-5 : 1e-10, `${label} p`);
}

// ---------------------------------------------------------------------------------------------
// The long synthetic series

interface Series {
  policyVersion: number;
  rows: { date: string; return: Maybe<number>; historical: Maybe<number>; ewma: Maybe<number> }[];
  backtests: Record<
    string,
    Kupiec & { excluded: Record<string, number>; first: string; last: string }
  >;
}

/** Four hundred weekdays of made-up returns from a linear congruential generator. */
function syntheticReturns(): { date: string; return: Maybe<number> }[] {
  let state = 20_240_102;
  const uniform = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  const withheld = new Set([10, 120, 121, 300, 301]);
  let date = "2024-01-01";
  return Array.from({ length: 400 }, (_, i) => {
    do date = nextDay(date);
    while ([0, 6].includes(new Date(time(date)).getUTCDay()));
    let sum = -6;
    for (let k = 0; k < 12; k++) sum += uniform();
    const volatility = Math.floor(i / 80) % 2 === 0 ? 0.008 : 0.016;
    return { date, return: withheld.has(i) ? null : Math.round(sum * volatility * 1e6) / 1e6 };
  });
}

function computeSeries(input: { date: string; return: Maybe<number> }[], policy: Policy): Series {
  const returns = input.map((r) => r.return);
  const columns: Record<string, Maybe<number>[]> = {};
  const backtests: Series["backtests"] = {};
  for (const model of policy.models) {
    const quantiles = forecast(model, returns);
    columns[model.id] = quantiles.map((t) => (typeof t === "number" ? t : null));
    const { exceptions, excluded } = compare(quantiles, returns);
    const compared = input.filter((_, i) => exceptions[i] !== null).map((r) => r.date);
    backtests[model.id] = {
      ...kupiec(compared.length, exceptions.filter(Boolean).length, model.confidence, policy),
      excluded,
      first: compared[0] ?? "",
      last: compared.at(-1) ?? "",
    };
  }
  return {
    policyVersion: policy.policyVersion,
    rows: input.map((r, i) => ({
      ...r,
      historical: columns.historical?.[i] ?? null,
      ewma: columns.ewma?.[i] ?? null,
    })),
    backtests,
  };
}

// ---------------------------------------------------------------------------------------------
// Main

const policy = read<Policy>("policy.json");
if (process.argv.includes("--write"))
  writeFileSync(
    file("series.json"),
    `${JSON.stringify(computeSeries(syntheticReturns(), policy), null, 2)}\n`,
  );

const observations = read<{ cases: ObservationCase[] }>("observations.json");
for (const c of observations.cases) assert.deepEqual(normalize(c), c.expected, c.id);

const valuation = read<{ cases: ValuationCase[] }>("valuation.json");
for (const c of valuation.cases) {
  assert.deepEqual(valuate(c, policy), c.expected, c.id);
  // Dropping the last day changes no earlier return.
  const shorter = valuate({ ...c, asOf: previousDay(c.asOf) }, policy).returns;
  assert.deepEqual(shorter, c.expected.returns.slice(0, shorter.length), `${c.id} prefix`);
}

const risk = read<{
  normalQuantiles: { probability: number; value: number }[];
  forecasts: {
    id: string;
    model: Model;
    returns: Maybe<number>[];
    quantiles: Maybe<number>[];
    exceptions: Maybe<boolean>[];
    excluded: Record<string, number>;
  }[];
  kupiec: (Kupiec & { id: string; confidence: number })[];
}>("risk.json");
for (const { probability, value } of risk.normalQuantiles)
  near(normalQuantile(probability), value, 1e-14, `quantile ${probability}`);
for (const c of risk.forecasts) {
  const quantiles = forecast(c.model, c.returns);
  sameQuantiles(quantiles, c.quantiles, c.id);
  assert.deepEqual(
    compare(quantiles, c.returns),
    { exceptions: c.exceptions, excluded: c.excluded },
    c.id,
  );
}
for (const { id, confidence, ...expected } of risk.kupiec)
  sameKupiec(kupiec(expected.comparisons, expected.exceptions, confidence, policy), expected, id);

const series = read<Series>("series.json");
const input = series.rows.map((r) => ({ date: r.date, return: r.return }));
assert.deepEqual(input, syntheticReturns(), "series.json returns");
const recomputed = computeSeries(input, policy);
for (const model of ["historical", "ewma"] as const) {
  const values = (s: Series) => s.rows.map((r) => r[model]);
  sameQuantiles(
    values(recomputed).map((v) => v ?? "none"),
    values(series),
    `series ${model}`,
  );
  // An earlier forecast does not depend on later returns.
  const prefix = values(computeSeries(input.slice(0, 320), policy));
  assert.deepEqual(prefix, values(recomputed).slice(0, 320), `series ${model} prefix`);
  const [actual, expected] = [recomputed.backtests[model], series.backtests[model]];
  assert(actual && expected);
  sameKupiec(actual, expected, `series ${model}`);
}

const tailLib = read<{
  dates: string[];
  series: ({ ewmaMean: number; returns: number[] } & Record<
    "historical" | "ewma",
    { quantiles: Maybe<number>[]; kupiec: Kupiec }
  >)[];
}>("tail-lib.json");
for (const [i, s] of tailLib.series.entries()) {
  assert.equal(s.returns.length, tailLib.dates.length, `tail-lib ${i} dates`);
  for (const { id, ...model } of policy.models) {
    const expected = s[id as "historical" | "ewma"];
    const quantiles = forecast(
      model.type === "gaussian_ewma" ? { ...model, mean: s.ewmaMean } : model,
      s.returns,
    );
    sameQuantiles(quantiles, expected.quantiles, `tail-lib ${i} ${id}`);
    const compared = compare(quantiles, s.returns).exceptions.filter((e) => e !== null);
    sameKupiec(
      kupiec(compared.length, compared.filter(Boolean).length, model.confidence, policy),
      expected.kupiec,
      `tail-lib ${i} ${id}`,
    );
  }
}

console.log(
  `${observations.cases.length} observation, ${valuation.cases.length} valuation, ${risk.forecasts.length} forecast and ` +
    `${risk.kupiec.length} Kupiec cases match, with ${series.rows.length} series rows and ` +
    `${tailLib.series.length} tail-lib series.`,
);

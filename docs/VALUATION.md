# Planning and valuation

Two pure steps of the engine turn holdings into returns. [The planner](../packages/engine/src/valuation/plan.blood) decides which series each portfolio needs, before anything is fetched. [The return engine](../packages/engine/src/valuation/returns.blood) values the portfolio from accepted observations. Both apply [the financial conventions](CONVENTIONS.md), policy version 1, and refuse any other version.

| Step | Reads | Answers | CLI | Wasm export | Blood |
| --- | --- | --- | --- | --- | --- |
| Plan | `PlanRequest` | `PlanResult` | `bloodstone plan` | `plan_portfolios` | `engine.valuation.plan` |
| Value | `ReturnsRequest` | `ReturnsResult` | `bloodstone value` | `value_portfolios` | `engine.valuation.value` |

The records are [contracts](../packages/contracts/blood/valuation.blood). The CLI reads the JSON request from standard input and writes the result. A refusal is a result too, with exit status 0. In Blood, `value` takes columns of [`engine.canonical`](../packages/engine/src/canonical.blood) types, and its `returns` go straight into `engine.risk`.

## The plan

- A request holds portfolios and one catalog: assets, markets with their calendars, the FX calendar and the available pairs. The result lists every series once, for all portfolios together. Each one is the `series` of a [`NormalizationRequest`](CONTRACTS.md#normalizing-a-provider-document) as it stands.
- A plan holds only what its own portfolio uses, so it is the same alone and in a batch. It is all that the return engine needs besides the observations.
- It keeps the snapshots in force on some day of the range. The first one may be older than the range. Snapshots dated after the cutoff are dropped without a check, so they cannot change an earlier run.
- A zero quantity or amount needs no data and does not make its market count, but its asset must still be known.
- Each currency gets one pair: its own pair with the base currency if it is available, else the opposite pair with the reciprocal of each rate. Never a third currency.
- A calendar must cover the whole range, for every market in use. It must also reach back to the latest open day on or before the first snapshot that holds one of the market's assets, because a split since then changes the quantity.

## The returns

Each return names its `start_date` and `end_date`, the closes of two consecutive portfolio dates. The first interval starts on `base_date`. Each later one starts where the previous one ended, even if its return was withheld. Holidays and weekends can put several calendar days between the two closes. Coverage uses the end dates of valid returns.

The return engine first plans the plan again and refuses it if anything differs. A plan edited by hand cannot reach the arithmetic.

- **Numbers.** A quantity or an amount stays decimal text until `quantity_of` and `amount_of` in the planner's file turn it into the nearest `f64`, rounding once. That is within one part in 2^53. Everything after that is `f64` arithmetic, as the conventions write it.
- **Zero starting value.** A holding and an overdraft that cancel out can leave a tiny total instead of 0, because of rounding. For n positions, a total up to (n + 8) × 2^-52 of the sum of their absolute values counts as 0, so the return is withheld as `nonpositive_start_value`.
- **Reasons** cover both ends of the interval and all positions. A quote missing at the start and an adjusted close missing at the end give both reasons.
- **Splits.** An ex-date on a closed day moves to the next open day for every purpose, so a snapshot dated between the two still counts old shares.
- **Check on splits.** It compares each quote with the latest earlier one that has an adjusted close. A split cannot hide behind a missing quote or a null adjusted close.
- **Diagnostics.** `coverage` counts valid and withheld returns, with the count for each reason. `series` says, for each asset and pair, how many rows were usable, how many fell on a closed day, how many dates used a carried row, which quotes had an unexplained adjustment, and the dates on which the series was missing or stale.

## What is refused

A `RequestError` refuses the whole request: unreadable JSON, an unknown policy, two entries of one name in the portfolios, catalog or observations, or a series that is not in strict date order.

A `PortfolioError` refuses one portfolio and leaves the others alone.

| Error | Cause |
| --- | --- |
| `no_snapshot`, `empty_range` | Nothing is held by the cutoff, or the range starts after it |
| `duplicate_snapshot`, `duplicate_holding`, `duplicate_cash` | Two snapshots on one date, or two holdings of one asset or two amounts in one currency in a snapshot |
| `unknown_asset`, `unknown_market`, `missing_pair` | The catalog lacks what a holding needs |
| `market_not_covered`, `fx_not_covered` | A calendar does not say whether the given date was open |
| `amount_too_large`, `value_too_large` | A cash amount or a value is beyond the largest `f64` |
| `unsupported_policy`, `invalid_plan` | A plan from another policy version, or one that the planner would not make |
| `missing_series` | A needed series was not supplied. One supplied without rows withholds returns instead. |

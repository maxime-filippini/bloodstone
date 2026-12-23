# Financial fixtures

Synthetic examples for [the financial conventions](../../docs/CONVENTIONS.md), policy version 1.

| File | Contents |
| --- | --- |
| `policy.json` | The numeric limits and model defaults |
| `observations.json` | Provider-shaped rows, with the source indexes accepted and rejected |
| `valuation.json` | Holdings, quotes, splits and rates, with the expected base date and returns |
| `risk.json` | Small forecast, comparison and Kupiec cases, and three normal quantiles |
| `series.json` | 400 dated returns with the default models' thresholds and backtests |
| `tail-lib.json` | Two series of 600 simulated returns, with tail-lib's thresholds and Kupiec results |

Check every expected value with Node.js 24. There is nothing to install, and `pnpm run test` runs it too.

```sh
node fixtures/financial/check.ts
```

## Reading the files

- Every case has an `id` and a `shows` line that says what it demonstrates.
- Quantities and cash amounts are decimal strings. Prices and rates are JSON numbers.
- In `valuation.json`, `exact` is the return as a fraction and `value` is the nearest double. `closedDates` lists closures besides weekends, for each market and for `FX`. The key `EUR/USD` is the number of USD that one EUR buys.
- In `risk.json`, returns are in date order without dates. The threshold at a position forecasts the next one. The exception at a position compares its return with the threshold before it.
- A null value always means withheld or unavailable, never zero.

These shapes belong to the fixtures. They are not wire contracts.

## Provenance

Every name, price, rate and holding is invented. The dates are ordinary 2024 and 2025 weekdays, and the closures are made up. No provider data is included.

- The returns in `valuation.json` were worked by hand. `check.ts` recomputes them in exact fractions.
- The Kupiec values, normal quantiles and EWMA thresholds in `risk.json` were computed at 40 digits with mpmath, separately from `check.ts`.
- `series.json` comes from the generator in `check.ts`, seed 20240102. Regenerate it with `--write`. Its returns are rounded to six decimals, five are withheld, and volatility doubles every other 80 rows. Its thresholds and backtests also matched tail-lib at commit `9c44c9e`, run on the valid returns.
- `tail-lib.json` is copied from tail-lib's own regression file at that commit, with its author's permission. The returns are simulated. [The conventions](../../docs/CONVENTIONS.md#external-references) give the file's digest and the arrays taken.

`check.ts` is an oracle for these files. The Blood engine should not be derived from it.

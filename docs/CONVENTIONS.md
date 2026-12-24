# Financial conventions

**Policy version 1.** These rules settle the open points in [section 5 of the specification](SPEC.md#5-financial-conventions). [The fixtures](../fixtures/financial/README.md) hold a synthetic example of each one, and [`policy.json`](../fixtures/financial/policy.json) holds every number that a rule depends on.

Every run plan records the policy version. A change to a rule or a default gets a new version, a new entry under [Versions](#versions) and new fixtures. A replay uses the version in its plan or refuses to run.

## Decisions

| Topic | Rule | Example |
| --- | --- | --- |
| Snapshot timing | A snapshot dated t takes effect at the close of t. The return over (p, t] uses the latest snapshot dated on or before p. | `two-security-week`, `weekend-snapshot` |
| Cash flows | A trade, deposit or withdrawal at the close of t is not performance. Cash earns no interest. Returns are gross of fees and tax. | `foreign-asset`, `foreign-cash` |
| Adjusted prices | The raw close values a position. The ratio of adjusted closes measures its performance, dividends included. A null adjusted close withholds the return. | `dividend`, `missing-adjusted-close` |
| Splits | Declared splits after the snapshot date multiply the quantity from the close of the ex-date. An unexplained price adjustment withholds returns until the next snapshot. | `split`, `split-and-snapshot`, `split-on-closed-day`, `undeclared-split` |
| FX timing | The rate dated t converts every value at t, whatever time each market closed. | `foreign-asset`, `inverse-pair` |
| Holidays | A closed market carries its last quote while other markets and FX move. A date with every held market closed is not a portfolio date. | `two-security-week`, `closed-everywhere` |
| Stale quotes | Only a closure can carry a quote, for at most 14 calendar days. A quote missing on an open day is never carried. | `stale-quote`, `missing-quote` |
| Missing returns | A withheld return is null with its reasons. No return spans a gap, and the models skip it. | `missing-quote`, `missing-fx`, `historical-withheld-return` |
| Nonpositive starting value | No return. | `nonpositive-start` |

## Valuation

### Dates

- **Market calendars** are inputs. Each market has a declared list of closures over a declared range of dates and is otherwise open Monday to Friday. The plan freezes them. A portfolio whose range is not covered fails planning. No calendar is inferred from the quotes themselves, because a missing quote would then look like a holiday.
- **FX** has one calendar of its own, for every pair.
- **Portfolio dates.** The base date is the first date, from the start of the range or the first snapshot, on which a market of the holdings is open. After portfolio date p, the next one is the first date on which a market of the securities held at p is open. Holdings without any security use the FX calendar. The first return ends on the date after the base date.
- **Cutoff.** The as-of date is a complete UTC day, and rows dated later are not used. A scheduled run takes the day before it starts. The provider's last FX row can be [a bar still being written](https://eodhd.com/financial-apis/api-for-historical-data-and-volumes).
- **Closing times differ** between markets and from the FX fixing. Values are aligned by date only. This is a known limitation of daily data.

### Prices and rates

- The quote used at date t is the one dated on the market's latest open day on or before t. If that day has no accepted quote, the reason is `missing_quote`, including before a series starts and after it ends. If the quote is more than 14 days older than t, it is `stale_quote`. The limit allows for the longest regular closures, such as Lunar New Year, and catches a calendar that is wrong.
- A quote dated on a closed day is ignored and counted in the diagnostics.
- FX follows the same rules, with `missing_fx` and `stale_fx`.
- For an asset in currency A and a portfolio in B, use the A/B rate. When the plan has only B/A, every rate of that pair is its reciprocal. The plan chooses once per pair. Rates of the two pairs are never mixed date by date, and no path goes through a third currency.

### Quantities

- Quantities and cash amounts may be negative. A zero holding needs no data.
- A split with ex-date e applies when the snapshot date is before e and e is on or before the valuation date. A snapshot dated on the ex-date already counts post-split shares. An ex-date on a closed day moves to the market's next open day, when the price first reflects it. Fractional shares stay as they are, with no cash in lieu.
- A dividend does not change the quantity or the cash balance. Performance counts it once, through the adjusted close, on the ex-date. The cash leaves the portfolio unless a later snapshot includes it, and that snapshot is then a flow.
- **Check on splits.** Between consecutive quotes of an asset, divide the adjusted-close ratio by the raw-close ratio and by any declared split. The result is 1 on an ordinary day and slightly above 1 on a dividend. Outside 0.99 to 1.15, the quantity is unknown from that quote until the next snapshot, and returns that start in between carry `unexplained_adjustment`. The return ending on that quote stands, because its quantity and adjusted closes are sound. A dividend above roughly 13% trips the check. A snapshot dated on the ex-date clears it.

### Return

For the holdings in force at p, with V a position's value at p in the base currency, A the adjusted close and X the rate:

```text
growth = A(t) / A(p) × X(t) / X(p) − 1       (the A term is 1 for cash)
return = Σ V × growth / Σ V                  with V = quantity × raw close(p) × X(p)
```

Sum the gains as written instead of subtracting 1 from an end value, which loses precision. A return is withheld when any position lacks an input at p or t. The other positions are never reweighted. A return is never clipped, even below −100% for a leveraged portfolio.

Reasons, in reporting order: `missing_quote`, `stale_quote`, `missing_adjustment`, `unexplained_adjustment`, `missing_fx`, `stale_fx`, `nonpositive_start_value`. The last one applies only when every input is present.

### Accepting provider rows

Rows after the cutoff are counted and set aside. Each remaining row gets the first reason that applies.

| Reason | Rule |
| --- | --- |
| `invalid_date` | Not a real `YYYY-MM-DD` date |
| `missing_close`, `invalid_close` | The close is absent, or not positive and finite |
| `invalid_field` | A present open, high, low or adjusted close is not positive and finite, or a present volume is not finite and nonnegative. Prices only. |
| `invalid_ratio` | A split without two positive numbers, new shares over old shares |
| `duplicate_date` | A repeat of an accepted row. The first one stays. |
| `conflicting_date` | Valid rows with the same date and different contents. All of them are rejected, since nothing says which is right. |

The table leaves these cases open, and the engine settles them as follows.

- An entry of the array that is not an object has no date, so it is `invalid_date`.
- Text is not a number, even `"100"`. The exception is a split, whose ratio is text such as `"2.000000/1.000000"`.
- A field written twice in one row is invalid, with the reason for that field. Fields that are not used are ignored.
- Two rows have the same contents when the values used from them are equal. Only the close counts for FX, and the ratio for a split.

Sort accepted rows by date. Order in the source is not an error. A price or FX series with no accepted row fails with `no_usable_observations`. An empty list of splits is normal.

## Worked example

Base currency USD. ALFA trades in EUR on SOUTH, BETA in USD on NORTH. SOUTH is closed on the 7th. This is `two-security-week`.

| March 2024 | ALFA | BETA | EUR/USD | Snapshot at the close |
| --- | --- | --- | --- | --- |
| Mon 4 | 100 | 50 | 1.10 | 10 ALFA, 20 BETA, 500 EUR |
| Tue 5 | 102 | 51 | 1.12 | |
| Wed 6 | 105 | 50 | 1.10 | 5 ALFA, 31 BETA, 525 EUR |
| Thu 7 | closed | 52 | 1.12 | |
| Fri 8 | 108 | 51 | 1.11 | 5 ALFA, 31 BETA, 1,525 EUR |
| Mon 11 | 107 | 52 | 1.12 | |

There are no dividends here, so end value less start value equals the sum of the gains.

| Return ending | Start value | End value with the same holdings | Return |
| --- | --- | --- | --- |
| Tue 5 | 10×100×1.10 + 20×50 + 500×1.10 = 2,650 | 10×102×1.12 + 20×51 + 500×1.12 = 2,722.40 | 72.40 / 2,650 = 2.732075% |
| Wed 6 | 2,722.40 | 10×105×1.10 + 20×50 + 500×1.10 = 2,705 | −17.40 / 2,722.40 = −0.639142% |
| Thu 7 | 5×105×1.10 + 31×50 + 525×1.10 = 2,705 | 5×**105**×1.12 + 31×52 + 525×1.12 = 2,788 | 83 / 2,705 = 3.068392% |
| Fri 8 | 2,788 | 5×108×1.11 + 31×51 + 525×1.11 = 2,763.15 | −24.85 / 2,788 = −0.891320% |
| Mon 11 | 5×108×1.11 + 31×51 + 1,525×1.11 = 3,873.15 | 5×107×1.12 + 31×52 + 1,525×1.12 = 3,919.20 | 46.05 / 3,873.15 = 1.188955% |

The rebalance on the 6th sells 5 ALFA for 577.50 USD, buys 11 BETA for 550 and keeps 27.50 USD as 25 EUR. It leaves the value at 2,705 and first matters on the 7th. The deposit of 1,000 EUR on the 8th is absent from that day's return.

**Single foreign asset.** ALFA from 100 to 102 with EUR/USD from 1.10 to 1.12 returns (102 × 1.12) / (100 × 1.10) − 1 = 4.24 / 110 = 3.854545%. A deposit at the ending close does not change it.

**Foreign cash.** 500 EUR over the same rates returns 1.12 / 1.10 − 1 = 1.818182%.

**Split.** Ten shares at 100 and 1,000 of cash are worth 2,000. After a 2-for-1 split the raw close is 51 and the adjusted closes are 50 and 51. The gain is 1,000 × (51/50 − 1) = 20, a return of 1%. The next interval starts from 20 × 51 + 1,000 = 2,020.

## Forecasts

A forecast is a value-at-risk estimate: the lower quantile of the next return at the given confidence. The quantile is a signed return, so a loss is negative. Every plan records these settings.

| | Historical simulation | Gaussian EWMA |
| --- | --- | --- |
| Confidence | 0.99 | 0.99 |
| History | Last 250 valid returns | All valid returns from the first |
| First quantile | At the 250th valid return | At the 20th valid return |
| Settings | Linear interpolation | Mean 0, decay 0.94, backcast 20 |

- **Origin and target.** The quantile stored at origin t uses returns up to and including t. Its target is the next portfolio date. The latest origin has a null target until that date arrives. The quantile itself never changes.
- **Withheld returns.** The models read the valid returns in date order and skip the others. The quantile at a withheld date equals the one before it. Models never take a history shortened by another portfolio.
- **Historical simulation.** Sort the n returns as x₀ ≤ … ≤ xₙ₋₁ and take h = (n − 1)(1 − confidence). The quantile is x at ⌊h⌋ plus the fraction of h times the gap to the next value. With 250 returns h is 2.49, between the third and fourth lowest. When h is a whole number the quantile is exactly that return.
- **Gaussian EWMA.** The first variance is the mean of the first 20 squared returns. After that, variance = decay × variance + (1 − decay) × return². Squared returns are not demeaned, even with a nonzero mean. The quantile is mean + √variance × Φ⁻¹(1 − confidence).
- **Zero variance** gives no Gaussian quantile, with reason `zero_volatility`, until a nonzero return arrives. Historical simulation still gives one, which is 0 when every return is 0.
- Before the first quantile the reason is `insufficient_history`.

## Backtests

- The return on date t is compared with the quantile whose origin is the portfolio date before it. It is an exception only when it is **strictly** lower.
- A comparison without a return is excluded as `return_withheld`. Otherwise, one without a quantile is excluded with the reason the quantile is missing. Comparisons plus exclusions equal the number of return dates.
- The Kupiec test covers the whole sample. With n comparisons, x exceptions and p = 1 − confidence, taking 0 × ln 0 as 0:

```text
LR = −2 [ (n − x) ln(1 − p) + x ln p − (n − x) ln(1 − x/n) − x ln(x/n) ]
p-value = erfc(√(LR / 2)),  chi-squared with one degree of freedom
```

- Report n, x, the expected and observed rates, LR, p-value, the exclusion counts, and the first and last compared dates. Raise a rounding result below zero to 0. Give no pass or fail verdict.
- With n = 0 the observed rate, LR and p-value are null and the diagnostic is `no_comparisons`. Below 250 comparisons the values stand with the diagnostic `small_sample`. At 99% confidence that is fewer than 2.5 expected exceptions, where the chi-squared approximation is poor.

## Matching expected values

Dates, nulls, reasons, exceptions and counts match exactly.

| Value | Tolerance |
| --- | --- |
| Returns | 1e-12 absolute, because offsetting gains can cancel to zero |
| Quantiles | 1e-10 relative, zero absolute |
| Likelihood ratio | 1e-10 absolute |
| p-value | 1e-10 absolute, or 1e-5 when the expected ratio is 0. The p-value is very sensitive there. |

Later rows of the same input never change an earlier return or quantile. A new download is a different input. The provider recomputes the whole adjusted history after each dividend, and its rounding can move old returns slightly.

## External references

| Source | What this repository may hold |
| --- | --- |
| [tail-lib](https://github.com/maxime-filippini/tail-lib/tree/9c44c9e2e79899c5e18981a489a0e8f9fd04a3d4) | A copy of its saved test numbers, [`tail-lib.json`](../fixtures/financial/tail-lib.json), with its author's permission. The repository has no licence, so its code stays out. |
| [Quarry](https://github.com/maxime-filippini/quarry) | Links only. It has no licence either. |
| Provider data | Field names, and rows with invented values. Never a real response, even shortened or rescaled. [EODHD's terms](https://eodhd.com/financial-apis/terms-conditions) forbid personal-plan users to redistribute data. |
| Published methods | Formulas restated in our own words, with a citation. No copied tables or text. |

- **Bloodstone becomes the authoritative source of results once its implementation is done.** Development of tail-lib is paused. Until then its numbers are the independent check. Afterwards they stay as a historical one, and a deliberate change here is not expected to match them.
- The copy comes from `tests/data/regression.npz`, SHA-256 `0ee3661016ee735cc38fd4e156d23f5a2429122d1dcb3cc0bf7427b05cfa1599`. It holds simulated returns, not market data. The copied arrays are `returns.dates`, `returns.values`, `node.var.hs`, `node.var.gaussian_ewma` and `backtest.{hs,gaussian_ewma}.kupiec.*`, without the backtest end dates. The Gaussian case has means of 0.0001 and −0.0002 for its two series. Its other settings are the defaults above.
- tail-lib differs in two places that its reference data does not reach. It raises an error on zero volatility, and it does not skip missing returns.
- Methods: Kupiec, "Techniques for Verifying the Accuracy of Risk Measurement Models", *Journal of Derivatives* 3(2), 1995. J.P. Morgan/Reuters, *RiskMetrics Technical Document*, 1996, for the variance recursion.

## What these rules require of other work

- **Splits are a separate provider series.** Prices alone cannot tell a split from a dividend. EODHD has [an endpoint for them](https://eodhd.com/financial-apis/api-splits-dividends), one more request per security.
- **Market closures need a source.** EODHD documents [recent and current-year holidays](https://eodhd.com/financial-apis/exchanges-api-trading-hours-and-stock-market-holidays) and does not say how far back they go. Full histories need another list of past closures. The catalog also needs a market for each security.

## Versions

| Version | Change |
| --- | --- |
| 1 | First accepted rules. |

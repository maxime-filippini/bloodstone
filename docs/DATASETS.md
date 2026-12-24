# Parquet datasets

The engine writes three flat Parquet files for each portfolio: its returns, its forecasts and its backtests. [`dataset.blood`](../packages/engine/src/dataset.blood) declares the columns, and [`parquet.blood`](../packages/engine/src/parquet.blood) writes any flat table. This page describes **version 1** of the schemas. A change to the columns or the metadata needs a new version.

## Conventions

- One file covers one run and one portfolio. `portfolio` is a column too, so files can be read together.
- A null return, quantile or statistic has its reason in the same row. No column holds NaN, an infinity or a placeholder.
- Rows are in date order. Forecasts and backtests go model by model, in the order of `bloodstone.models`.
- `model` is the tag of the model in the [contracts](CONTRACTS.md). Its settings are in the metadata. A file cannot hold two models of one kind.

| Type below | Physical | Logical |
| --- | --- | --- |
| text | `BYTE_ARRAY` | `STRING`, UTF-8 |
| date | `INT32` | `DATE`, days since 1970-01-01, years 1 to 9999 |
| number | `DOUBLE` | |
| count | `INT64` | |

## Returns

One row for each portfolio date after the base date.

| Column | Type | Null | Meaning |
| --- | --- | --- | --- |
| `portfolio` | text | | |
| `date` | date | | The end of the interval |
| `value` | number | When withheld | The return in the base currency |
| `reasons` | text | When there is a value | [Every reason](CONVENTIONS.md#return) that applies, in reporting order, joined by commas: `missing_quote,missing_fx` |

## Forecasts

One row for each model and portfolio date.

| Column | Type | Null | Meaning |
| --- | --- | --- | --- |
| `portfolio`, `model` | text | | |
| `origin` | date | | The close at which the estimate was made |
| `target` | date | At the latest origin | The next portfolio date, whose return is estimated |
| `quantile` | number | When missing, as in the warm-up | A signed return, so a loss is negative |
| `reason` | text | When there is a quantile | `insufficient_history` or `zero_volatility` |

## Backtests

One row for each model, with [the summary of the whole sample](CONVENTIONS.md#backtests).

| Column | Type | Null | Meaning |
| --- | --- | --- | --- |
| `portfolio`, `model` | text | | |
| `comparisons`, `exceptions` | count | | |
| `return_withheld`, `insufficient_history`, `zero_volatility` | count | | Return dates excluded for each reason |
| `expected_rate` | number | | 1 − confidence |
| `observed_rate`, `likelihood_ratio`, `p_value` | number | Without comparisons | |
| `first`, `last` | date | Without comparisons | The first and last compared dates |
| `diagnostic` | text | When there is nothing to report | `no_comparisons` or `small_sample` |

The outcome of a single date is not stored, because it follows from the other two files:

```sql
select date, model, value < quantile as exception
from 'returns.parquet' join 'forecasts.parquet' on date = target
where value is not null and quantile is not null
```

## Metadata

Each file has these keys in its footer. All values are text. They come from one [`DatasetHeader`](../packages/contracts/blood/dataset.blood), which serves all three files.

| Key | Value |
| --- | --- |
| `bloodstone.version` | The version of these schemas |
| `bloodstone.run`, `bloodstone.portfolio` | |
| `bloodstone.policy` | The version of the financial conventions |
| `bloodstone.base_currency`, `bloodstone.as_of` | The currency of the returns, and the cutoff |
| `bloodstone.engine` | The build of the engine |
| `bloodstone.models` | The models with their settings, as a JSON array of the contract `Model`. Absent from returns. |

## Format

Data pages of version 1 with PLAIN values, no compression, no dictionary and no statistics. Each row group has 16,384 rows, except the last, with one page for each column. A nullable column stores its definition levels as one bit-packed run. A file without rows has the schema, the metadata and no row group.

Blood's own `pkg/parquet` is not used. In 0.0.19 it only reads, and the parts that a writer could share are private.

## Writing one

From Blood, `engine.dataset.returns`, `forecasts` and `backtests` take the results of `engine.risk` as they are. A set of withheld reasons is a `u8`, whose bit i stands for entry i of `WITHHELD_REASONS`. The answer is a `File`, and `read(offset, limit)` gives any part of it.

From a host, `write_returns`, `write_forecasts` and `write_backtests` take the header as JSON and the columns that `forecast_*` and `backtest_kupiec` fill, with those of the second model after those of the first. [`abi_dataset.blood`](../packages/engine/src/abi_dataset.blood) lists the arguments.

**Take the file in parts.** Pass an `offset` and a `limit`, the most bytes that the host accepts at once. Repeat the call with the same inputs, adding `limit` to `offset`, until the status is 3. Nearly every file fits in the first part. A host that stops there without asking again can store a truncated file.

The bytes are the file itself, so a refusal is always a status.

| Status | Cause |
| --- | --- |
| 1, 2 | As for [every export that returns bytes](../packages/engine/src/abi_bytes.blood) |
| 3 | The file ends at or before `offset`, or `limit` is 0 |
| 4 | The header is not a valid `DatasetHeader` |
| 5 | The columns do not have the same number of rows, or not one set for each model |
| 6 | An unknown reason or diagnostic |
| 7 | Two models of one kind |
| 8 | Dates out of order |
| 9 | A date outside years 1 to 9999 |
| 10 | A value that is NaN or infinite |
| 11 | A page over 2 GiB or a file over 4 GiB. Nothing is allocated for it. |

## Memory

The peak size of the Wasm memory over a call, in a new instance whose memory starts at 1.1 MiB. It includes the inputs and the answer. The tests hold each figure to a bound just above it.

| File | Dates | Rows | Inputs | File size | Part | Peak |
| --- | --- | --- | --- | --- | --- | --- |
| Returns | 10,000 | 10,000 | 0.12 MiB | 0.28 MiB | whole | 1.9 MiB |
| Forecasts, two models | 2,500 | 5,000 | 0.05 MiB | 0.26 MiB | whole | 1.7 MiB |
| Forecasts, two models | 10,000 | 20,000 | 0.21 MiB | 1.04 MiB | whole | 3.5 MiB |
| Forecasts, two models | 150,000 | 300,000 | 3.15 MiB | 15.6 MiB | whole | 37.8 MiB |
| Forecasts, two models | 150,000 | 300,000 | 3.15 MiB | 15.6 MiB | 1 MiB | 22.2 MiB |

- **The output is bounded by `limit`.** It exists twice for a moment, in the writer and in the buffer for the host. Nothing else depends on the size of the file.
- **The rest grows with the rows**, by about 70 bytes for each forecast. The size of the inputs bounds it.
- 10,000 dates are about 40 years, and take a tenth of 8 MiB, the default limit of the Worker's binding on what goes in and what comes out. So these files need neither parts nor native execution. A forecast file passes 8 MiB at about 75,000 dates, or later with a short portfolio name.

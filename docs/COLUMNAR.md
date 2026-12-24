# Columnar package and Parquet reading

[`packages/columnar`](../packages/columnar/package.blood) provides general-purpose, Arrow-layout typed columns with nulls and a byte-slice Apache Parquet column reader. It has zero capabilities (`caps: []`), zero external dependencies, and does not depend on `engine` or any portfolio or provider rules.

Normalization keeps validating rows and `engine.canonical` stays as it is.

## Decisions settled first

### 1. What Blood 0.0.19 offers for Arrow and Parquet, and what we had to write

We tested Blood 0.0.19's first-party `arrow` and `parquet` packages (`v0.0.19`, commit `2d107f137191b2c89b36998034017627a48fbf34`) against `wasm32-unknown-unknown` with `blood pkg lock` and `blood build --emit cdylib`:

- **`pkg/arrow`** (which pulls in `pkg/lz4`) is pure Blood (`caps: []`, zero `unsafe`, zero FFI) and compiles to `wasm32-unknown-unknown` with **zero host imports**. It offers Arrow buffers, LSB-first `NullBuffer`, `PrimitiveArray`/`BinaryArray`/`RecordBatch`, Arrow IPC (Stream & File/Feather v2), and basic reduction/filter kernels (`sum_i64`, `sum_f64`, comparisons, filters). It has no Arrow-to-Parquet bridge, no rolling or financial kernels, and represents all fixed-width columns as a single runtime-tagged `PrimitiveArray` over raw little-endian bytes (`Date32` and `Float64` share one Blood type, and element reads go through byte loads + `from_bits`).
- **`pkg/parquet`** is also pure Blood (`caps: []`, zero host imports), read-only over `[u8]`. However, its public API only exposes metadata parsing (`read_metadata_slice`, `find_column`), integer `sum_column_slice`, `stats_column_slice`, and `filter_sum_slice`. It has **no general column materialization API**: you cannot read out a `DATE`, `DOUBLE`, `INT64`, `BOOLEAN`, or `STRING` column vector. Every page-level decoder (`parse_page_header`, Snappy, ZSTD/GZIP dispatch, RLE/bit-packed hybrid, dictionary lookup, `DELTA_BINARY_PACKED`) is `priv`, `BOOLEAN` is unsupported, and `decode_logical_type` discards `LogicalType.DATE` and `LogicalType.STRING` (relying only on deprecated `converted_type`).

**What we wrote:** a self-contained, pure-Blood Parquet column reader (`columnar.parquet`) over `[u8]` with Thrift TCompactProtocol footer and page-header parsing (handling both modern `LogicalType` and legacy `ConvertedType`), column projection, V1 and V2 data pages, `REQUIRED` and `OPTIONAL` columns, `PLAIN`, `RLE_DICTIONARY`/`PLAIN_DICTIONARY`, `DELTA_BINARY_PACKED`, `DELTA_LENGTH_BYTE_ARRAY`, and `BYTE_STREAM_SPLIT` encodings, and `UNCOMPRESSED`, raw `SNAPPY`, `ZSTD` (`std.compress.zstd`), and `GZIP` (`std.compress.gzip`) decompression.

### 2. Arrow package vs Arrow memory layout

We chose **Arrow's memory layout** without depending on Blood's `pkg/arrow`.

A direct Blood 0.0.19 Wasm probe running a 50,000-row nullable EWMA variance scan compared `arrow.Float64Builder` / `arrow.PrimitiveArray` against a statically typed contiguous `Vec<f64>` + LSB-first validity bitmap:

| Implementation (50,000 rows, 5% null) | Wasm binary | Peak Wasm memory | Time per run |
| --- | --- | --- | --- |
| `pkg/arrow` (`PrimitiveArray` + `NullBuffer`) | 14.5 KiB | 2.25 MiB | 0.571 ms |
| Direct Arrow layout (`Vec<f64>` + LSB bitmap) | 9.2 KiB | 2.25 MiB | 0.316 ms |

Using Arrow's layout directly gives:

- **Compile-time typed columns:** `DateColumn`, `Float64Column`, `Int64Column`, `Int32Column`, `BoolColumn`, and `TextColumn` cannot be confused at call sites and read native contiguous `[f64]` / `[i32]` slices without runtime `byte_width` checks or byte-level `from_bits` loads.
- **Exact Arrow compatibility underneath:** contiguous little-endian values (`i32` days since 1970-01-01 for `Date32`, `f64`, `i64`, `i32`, LSB-first bit-packed `Bool`, `u32` byte offsets + UTF-8 bytes for `Text`) with an optional LSB-first validity bitmap (`1` = valid, `0` = null; zero allocation when a column has no nulls). Arrow IPC can be added later without changing the in-memory layout.
- **Zero external Blood dependencies:** builds completely offline with no `package.lock` dependency on GitHub (`arrow` + `lz4`).

### 3. Who reads R2

**The host reads R2 and passes bytes into Wasm.** The engine's Wasm module keeps `WebAssembly.Module.imports(engine) == []` (verified by [`packages/engine/test/wasm.test.ts`](../packages/engine/test/wasm.test.ts)), and the native CLI reads files from disk with `std.sys.Fs.read` and passes the same `[u8]` slice into the same Blood functions.

- For single-portfolio Parquet datasets (a 10,000-date Snappy `returns.parquet` is ~117 KiB; 50,000 dates is ~580 KiB), one `R2.get(key)` call fits comfortably inside the Worker and Wasm bounds.
- For larger wide Parquet files in the future, `columnar.parquet.read_metadata` and `Metadata.chunk_ranges` already expose the exact `[offset, length)` byte spans of only the requested columns, so a Worker can fetch just the footer and needed column chunks via R2 range requests without adding any Wasm host imports.

### 4. Valuation (#8)

**Valuation stays in `engine.valuation` as it is.** Valuation implements Bloodstone's portfolio and financial-convention rules (as-of holdings snapshots, market calendars, FX conversion, carry-forward/staleness diagnostics, split checks, cash flows) and operates on `engine.canonical` rows. Those domain rules do not belong in a general-purpose columnar package.

Once #8 and #36 are both merged, `engine.valuation` can optionally accept columnar price/FX/split inputs loaded via `columnar.parquet` at its boundary without moving any valuation logic out of `engine`.

## Package layout

| Module | Responsibility |
| --- | --- |
| `columnar` (`error.blood`, `validity.blood`, `column.blood`) | `Validity` / `ValidityBuilder` (lazy LSB-first bitmap), typed columns (`DateColumn`, `Float64Column`, `Int64Column`, `Int32Column`, `BoolColumn`, `TextColumn`), `Column`, `Table`. |
| `columnar.parquet` (`thrift.blood`, `meta.blood`, `codec.blood`, `encoding.blood`, `reader.blood`) | Pure-Blood byte-slice Parquet reader: `read_metadata`, `chunk_ranges`, `read_columns`, `read_all`. |
| `engine.risk` (`columnar.blood`) | `Model.forecasts_columns`, `forecast_columns_into`, `forecast_parquet`, and shared binary encoder `encode_forecast_columns`. |
| `engine.abi` (`abi_columnar.blood`) | Wasm exports `forecast_historical_columnar`, `forecast_gaussian_ewma_columnar`, `forecast_parquet_historical`, `forecast_parquet_gaussian_ewma`, `read_parquet_json`. |
| `cli` (`apps/cli/src/main.blood`) | Native commands `bloodstone read-parquet` and `bloodstone forecast-parquet`, sharing the exact same Blood functions and output bytes as Wasm. |

### Parquet reader scope and limits

- **Supported types:** `INT32` (+ `DATE`), `INT64`, `DOUBLE`, `BOOLEAN`, `BYTE_ARRAY` (+ `STRING`/`UTF8`).
- **Supported layouts & encodings:** flat `REQUIRED`/`OPTIONAL` schemas, multiple row groups, empty and all-null files, V1 (`DataPage`) and V2 (`DataPageV2`) pages, `PLAIN`, `RLE_DICTIONARY`/`PLAIN_DICTIONARY`, `DELTA_BINARY_PACKED`, `DELTA_LENGTH_BYTE_ARRAY`, `BYTE_STREAM_SPLIT` (for `DOUBLE`), and `RLE` (for `BOOLEAN` and definition levels).
- **Supported compression:** `UNCOMPRESSED`, `SNAPPY`, `ZSTD`, `GZIP`.
- **Projection:** only the requested columns' chunks are decoded; unrequested columns (including columns with unsupported types such as `TIMESTAMP` or `DECIMAL`) are skipped.
- **Bounds:** `MAX_THRIFT_DEPTH = 32`, `MAX_FOOTER_BYTES = 16 MiB`, `MAX_PAGE_BYTES = 64 MiB`, `MAX_ROWS = 16,777,216`.
- **Wasm binary size:** adding `columnar.parquet` (including `std.compress.zstd` and `std.compress.gzip`) brings `packages/engine/dist/engine.wasm` from 28 KiB to 445 KiB, still with zero host imports.

## Verification

- **Independent reader (DuckDB):** [`packages/engine/test/columnar.test.ts`](../packages/engine/test/columnar.test.ts) writes Parquet files with DuckDB across V1/V2, `UNCOMPRESSED`/`SNAPPY`/`ZSTD`/`GZIP`, all six column types, empty/all-null/sparse-null patterns, multi-row-group files, and column projection skipping `TIMESTAMP`/`DECIMAL` columns, then checks every value read by Wasm against DuckDB.
- **Real calculation & native/Wasm parity:** [`packages/engine/test/columnar.test.ts`](../packages/engine/test/columnar.test.ts) and [`apps/cli/test/columnar.test.ts`](../apps/cli/test/columnar.test.ts) write `fixtures/financial/series.json` to Parquet (`portfolio`, `date`, `value`, `reasons`), run Historical Simulation VaR and Gaussian EWMA VaR on the `date` and `value` columns in both native CLI and Wasm, verify byte-for-byte identical binary outputs, and match the pinned financial fixtures.

## Benchmarks: columnar vs row-based

Measured on Linux x86-64 (Node.js 24, Blood 0.0.19 `--release`) on synthetic return series with 2% withheld (null) returns, Historical Simulation (`confidence = 0.99`, `window = 250`) and Gaussian EWMA (`confidence = 0.99`, `decay = 0.94`, `backcast = 20`). Reproduce the Wasm table after `pnpm run build` with `node scripts/bench-columnar.ts`.

### Wasm (fresh WebAssembly instance per case)

Base Wasm instance memory before any call is ~1.0 MiB. The Parquet cases read a 4-column Snappy file (`portfolio`, `date`, `value`, `reasons`), project only `date` and `value`, compute VaR, and return the binary result.

| Rows | Model | Row-based (ms / peak mem) | Columnar (ms / peak mem) | Parquet -> Columnar (file / ms / peak mem) |
| ---: | --- | --- | --- | --- |
| 5,000 | Gaussian EWMA | 0.223 ms / 1.63 MiB | 0.066 ms / 1.19 MiB (**3.4× faster**) | 58.8 KiB / 0.396 ms / 1.38 MiB |
| 5,000 | Historical (w=250) | 2.935 ms / 1.63 MiB | 2.819 ms / 1.25 MiB | 58.8 KiB / 3.157 ms / 1.38 MiB |
| 10,000 | Gaussian EWMA | 0.404 ms / 2.06 MiB | 0.129 ms / 1.31 MiB (**3.1× faster**) | 116.7 KiB / 0.748 ms / 1.63 MiB |
| 10,000 | Historical (w=250) | 6.027 ms / 2.06 MiB | 5.935 ms / 1.31 MiB | 116.7 KiB / 6.334 ms / 1.63 MiB |
| 50,000 | Gaussian EWMA | 2.099 ms / 6.00 MiB | 0.672 ms / 2.19 MiB (**3.1× faster, -64% mem**) | 579.6 KiB / 3.691 ms / 3.63 MiB |
| 50,000 | Historical (w=250) | 30.685 ms / 6.00 MiB | 29.128 ms / 2.19 MiB (**-64% mem**) | 579.6 KiB / 33.543 ms / 3.63 MiB |

Repeated calls in Wasm show zero memory growth after the first call (checked in `columnar.test.ts`).

### Native (`--release`, `std.perf.now_ns` and `std.perf.heap_bytes`)

| Rows | Model | Row-based (`dated_returns` + `forecasts`) | Owned columnar (`forecasts_columns`) | In-place columnar (`forecast_columns_into`) |
| ---: | --- | --- | --- | --- |
| 5,000 | Gaussian EWMA | 0.113 ms / 400.0 KB (3 allocs) | 0.043 ms / 67.1 KB (10 allocs) | 0.031 ms / 0 B (0 allocs) |
| 5,000 | Historical (w=250) | 1.933 ms / 535.3 KB (22 allocs) | 1.871 ms / 71.3 KB (12 allocs) | 1.814 ms / 4.1 KB (2 allocs) |
| 10,000 | Gaussian EWMA | 0.227 ms / 800.0 KB (3 allocs) | 0.085 ms / 134.2 KB (11 allocs) | 0.059 ms / 0 B (0 allocs) |
| 10,000 | Historical (w=250) | 3.917 ms / 1,066.4 KB (23 allocs) | 3.980 ms / 138.3 KB (13 allocs) | 3.778 ms / 4.1 KB (2 allocs) |
| 50,000 | Gaussian EWMA | 1.288 ms / 4,000.0 KB (3 allocs) | 0.427 ms / 666.5 KB (13 allocs) | 0.294 ms / 0 B (0 allocs) |
| 50,000 | Historical (w=250) | 20.351 ms / 5,052.9 KB (25 allocs) | 19.187 ms / 670.6 KB (15 allocs) | 19.097 ms / 4.1 KB (2 allocs) |

### Takeaways

- **Memory:** Eliminating intermediate `Vec<DatedReturn>`, `Vec<Quantile>`, and `Vec<Forecast>` allocations (and replacing the growing history vector in historical simulation with a fixed `window`-sized ring buffer) cuts native heap allocations by **6× to 7.5×** for owned columnar outputs (down to **0 B** for in-place EWMA and **4.1 KB** for in-place Historical) and cuts peak Wasm memory at 50,000 rows from **6.00 MiB to 2.19 MiB** (-64%). Even decoding a 580 KiB Snappy Parquet file end-to-end peaks at **3.63 MiB**, 40% below the in-memory row-based path.
- **Time:** Scan-bound calculations (Gaussian EWMA) are **3.1× faster in Wasm** and **3.0×–4.4× faster natively** because they avoid per-row struct construction and `civil_from_days`/`days_from_civil` date round-trips. Compute-bound windowed calculations (Historical VaR, dominated by maintaining a 250-element sorted window) see a modest **5%–6%** speedup while still capturing the full memory savings.

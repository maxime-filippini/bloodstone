# Bloodstone specification

**Status** — design for implementation. The release criteria below describe expected behavior. [Evidence](EVIDENCE.md) records the narrower set of experiments already performed.

## 1. Product and scope

A daily run answers four questions. What data was available at the cutoff? Which positions were held? What did each portfolio earn in its base currency? How well did yesterday's risk forecast describe today's outcome?

The first client is a separate VaR benchmark. It needs reliable results without knowing provider formats, object keys or deployment details. An operator needs to register assets and portfolios, trigger an equivalent run manually, inspect a failure and replay a historical result with its original inputs. A researcher should be able to download the data without depending on the service's implementation language.

The first release targets roughly **200 registered assets, 50 portfolios and one million daily observations**. Refresh the full available history within the chosen date range for each active series on every scheduled run. Start with EODHD daily equities, ETFs and FX, plus cash positions. Include inactive and delisted securities when required by historical holdings. Establish how the provider represents delisted instruments before promising coverage.

Preserve [Quarry's product scope](https://github.com/maxime-filippini/quarry/blob/ce765d9bd3694243a12250ec9fde46eda83cac39/docs/SCOPE.md) with three architectural changes.

1. Blood replaces the processing service and the TypeScript market-data transformations. There is no Python service, Python build dependency or embedded Python runtime.
2. Blood definitions generate shared Effect contracts. An authenticated JSON API, Parquet downloads and per-run diagnostics replace any dependency on a particular notebook client or reporting library.
3. Start with bounded server-side Wasm and native local replay. Introduce remote native execution only for measured bottlenecks.

A TypeScript operator UI, filtered historical simulation, intraday data, additional providers, incremental refresh, editable model configurations and a general workflow engine are outside the initial release. The consumer's VaR dashboard remains a separate product.

## 2. First working example

Use a public synthetic fixture with two securities in different currencies, one foreign cash balance, a direct FX pair, a rebalance and a market holiday. Include enough dates for both forecast models and a subsequent realized return. Add separate corrupt variants for duplicate dates, a bad bar, an absent FX fixing and an interrupted upload.

A developer can run this fixture offline, inspect the accepted and rejected rows, and reproduce the portfolio series and backtests. The same fixture on staging goes through a Workflow and produces an authenticated response by run ID. Compare ordered rows, validity, counts and numeric tolerances. An input change after the cutoff cannot change earlier outputs. No provider account is required for this test.

## 3. Ownership and execution

| Proposed location | Responsibility |
| --- | --- |
| `packages/engine` | Pure Blood domain rules, parsing, datasets, valuation, models, backtests and encoders. No Cloudflare dependencies. |
| `apps/cli` | Blood CLI, the `bloodstone` command. Reads and writes the same logical inputs and outputs on a local filesystem, for replaying a saved run or computing from supplied files. |
| `packages/contracts` | Generated Effect Schemas, inferred TypeScript types and declared wire versions. Safe to import in a browser. |
| `packages/bindings` | Worker-only Wasm import, memory ownership, checked exports and typed Effect errors. |
| `packages/api` | Shared Effect HTTP endpoint declarations, response schemas and typed client. Keep credentials and platform bindings out of the client graph. |
| `packages/pipeline` | Effect program for a fixed sequence of named steps. Tests supply a local runner, fake clock, transport and stores. |
| `infra` | Alchemy stack, Worker entrypoints, Access, D1, R2, Workflow, cron and an optional container owner. |
| `apps/web` | Later TypeScript operator UI. Owns forms and charts. Consumes the same API as other clients. |

The TypeScript host makes authorized network calls, reads and writes bytes, enforces resource budgets and sequences retries. Blood decides which series a portfolio needs, how to interpret each response, whether a row is valid and how to compute and encode results. The host can pass a large dataset through without constructing any JavaScript row objects.

Build Blood for native execution and as a freestanding `wasm32-unknown-unknown` dynamic library. Compile before Alchemy bundles the TypeScript entrypoint. Import the compiled module directly in the server graph. Verify ordinary deployment and local development separately. No public Wasm URL is needed.

### Shared types and memory

Define each shared record once in Blood. Start with run descriptors, portfolio snapshots, the model scope, result rows, rejection summaries, job statuses and typed errors. Keep private engine representations private. Use compile-time reflection to generate the supported Effect Schema subset and infer TypeScript types. This generator is work to build. Fail generation for unsupported representations and detect stale outputs in CI. A structural schema cannot enforce every portfolio invariant. Blood remains authoritative for validation.

- Use UTF-8 JSON for small messages. Give each persisted contract an explicit version. Document field spelling, tags, unknown-field handling, bounds and whether absent differs from null. Use ISO dates and UTC instants for different concepts. Use decimal strings for quantities and money that cannot round-trip through JS numbers. Reject non-finite wire numbers. Missing observations have an explicit validity flag or null.
- Pass provider bodies and encoded outputs as opaque byte slices. Use typed columns or Arrow IPC where data needs repeated numeric access. Encode one batch at a time. Never reinterpret Blood heap objects directly in JavaScript.
- Specify input allocation, status, result pointer and length, maximum sizes and which side frees each buffer. Run constructors once per instance, reacquire views after memory growth, copy owned results before freeing and discard trapped instances. Isolate concurrent jobs. No request may observe another request's mutable scratch state.
- Test round trips in both directions, including large integer quantities, missing fields, tagged errors and unknown variants. Check exported signatures independently from the generated business schemas.

## 4. Catalog and inputs

D1 holds providers, assets, symbol mappings, default and per-subject routing, portfolios, dated snapshots, holdings, run summaries and step attempts. Give assets and portfolios stable IDs independent of names and provider tickers. A provider symbol resolves unambiguously within that provider. An asset override takes precedence over a dataset default. Missing routes are explicit errors. Registration is idempotent and preserves the previous state if a symbol conflicts.

A portfolio has one base currency, a status and unique dated snapshots. Each snapshot is a complete replacement with at most one holding per asset. Security quantities are integral for v1. Cash is a monetary amount in its own currency. Preserve precision through storage and serialization. Reject ambiguous timestamps, invalid calendar dates, unknown assets and inconsistent currencies. Use one consistent catalog revision for a run, including holdings effective before the start of the requested interval.

The Blood planner resolves all required security histories and FX pairs from the frozen catalog. Deduplicate identical provider requests. For an asset quoted in currency A and a portfolio in B, request A/B, where one A buys the stated number of B. The same currency uses identity. Inversion requires a known opposite pair and a positive rate. Do not silently substitute a different path.

### Three storage layers

| Layer | Contents | Validation |
| --- | --- | --- |
| Raw | Original provider body bytes, request identity without credentials, receipt time, content type and digest | Preserve the body before semantic decoding. Separate HTTP and decoding failures. |
| Canonical | Ordered validated EOD prices and FX observations, subject, provider and rejection report | Reject impossible dates and duplicate accepted dates. Count invalid rows with source index and reason. |
| Derived | Base-currency returns, forecasts, breaches, backtest summaries and diagnostics | Include run, portfolio, coverage, model and input references. JSON for the API, Parquet for tabular downloads. |

An invalid document fails its series. A malformed row in a valid array can be rejected without discarding its neighbors. Prices require a positive finite close. Validate non-null open, high, low and adjusted close as positive finite values, and volume as finite and nonnegative. Preserve missing adjusted close in canonical storage. Decide separately whether a series can support total returns. FX uses the positive finite close as the rate. A series with no usable observations fails. Bound input sizes, rejected-row details and error reports.

Handle invalid credentials and exhausted provider quota distinctly from a missing symbol, timeout, rate limit or transient server error. Use bounded concurrency and backoff with a retry budget. Never log the full request URL when it carries a token. The provider account sets the quota. Introduce coordination across runs if overlapping requests would exceed it.

## 5. Financial conventions

**Proposed defaults pending fixture review.** Quarry left valuation, calendar alignment and the production model set open. Resolve them with hand-worked examples and record the accepted policy version before integrating the engines. Never change those choices silently in a replay.

### Returns and dates

- A snapshot dated t takes effect at that close. The interval ending at t uses the latest snapshot on or before the previous close. A deposit or trade at t does not count as market performance over that interval. Before inception there is no return.
- Proposed security performance uses beginning market value weights and adjusted total-return factors. For a local total-return factor F and direct FX rates X, the base-currency factor is F × X(t) / X(t−1). Beginning values use actual holdings and contemporaneous prices. Never apply the same dividend or split twice. Document how quantities change after corporate actions. If the required adjustment history is unavailable, emit a reason and withhold the affected result.
- Example for a single foreign asset with no flows. A local move from 100 to 102 and a rate change from 1.10 to 1.12 gives a base return of (102 × 1.12) / (100 × 1.10) − 1, about 3.854545%. A deposit made at the ending close leaves this return unchanged. For foreign cash with no interest, only the FX factor applies.
- Define the portfolio calendar, close cutoffs, fixing source, stale-price limit and holiday handling explicitly. A closed market may carry a prior local price while FX moves. A missing quote on an open day is a data-quality event. Never use a future quote, silently drop a missing position, renormalize surviving weights or clip a suspected outlier without a declared rule.
- Keep each portfolio's valid history independent. A shorter portfolio must not truncate another's forecasts. Require the same output whether a portfolio runs alone or in a batch. Flag nonpositive starting value and undefined rates explicitly. Include split, dividend, rebalance, cash, zero-value and holiday cases in review.

### Forecasts and backtests

Start with the model pair explored in [Quarry's provisional scope](https://github.com/maxime-filippini/quarry/blob/5c6fdf9e3021bc0b800496fc354ba8864f6b4779/packages/codegen/src/provisional.ts). Persist the concrete model settings, including confidence, window, interpolation, mean, decay and warm-up, in every run plan.

1. Historical simulation uses the lower empirical quantile at 1 − confidence over the trailing window through t. Start with 99% confidence, 250 returns and linear interpolation between adjacent order statistics.
2. Gaussian EWMA starts with a 20-return mean-square backcast, then updates variance with decay 0.94 and the current squared return. The forecast equals configured mean plus current volatility times the lower standard normal quantile. Specify zero-volatility and insufficient-history outcomes. Verify both zero and nonzero means.
3. A signed return threshold computed at close t forecasts the next eligible return. Store forecast origin and target separately. An exception occurs only when the realized return is strictly below the prior threshold. Equality is not a breach. Exclude missing comparisons and report their count.
4. Implement the whole-sample Kupiec proportion-of-failures test. Report comparison count, exception count, expected and observed rates, likelihood ratio, p-value and sample dates. Cover no observations, no breaches and all breaches. Produce a diagnostic for insufficient data.

Use [pinned tail-lib regression cases](https://github.com/maxime-filippini/tail-lib/blob/9c44c9e2e79899c5e18981a489a0e8f9fd04a3d4/tests/test_regression.py) as an independent check where permitted. Keep public fixtures synthetic and document provenance. Match dates, missingness and counts exactly. For the finite reference cases use relative tolerance 1e-10 and zero absolute tolerance. Define separate error bounds for new numerical cases. An earlier forecast must be invariant to later returns. Agreement with a fixture establishes implementation parity only.

## 6. Run lifecycle

A scheduled event and a manual request enter the same Workflow. Deduplicate scheduled events by stage and scheduled instant, and manual retries by an idempotency key scoped to the caller. Return a run ID immediately. Assign the run and its Workflow instance a stable association. Track queued, running, complete, partial and failed states in D1 with times, step attempts, counts, object references and sanitized reasons.

1. **Freeze.** Capture as-of cutoff, requested range, catalog revision, resolved subjects, snapshots, calendar rules, model settings, contract version and engine build identity. Persist that immutable plan before fetching.
2. **Acquire.** Fetch bounded groups of distinct series. Write the successful original responses to R2. Persist an input manifest with versions and checksums. Replay reads this manifest without provider access.
3. **Canonicalize.** Run Blood once per bounded input. Write ordered results and diagnostics. Map failures to dependent portfolios. Avoid materializing the full universe in the Worker.
4. **Compute.** Read only the projected columns required for a portfolio or a small shared group. Compute returns, forecasts and backtests in Blood. Emit API-ready JSON and flat Parquet. Write a small, escaped HTML diagnostic report from result data. Keep presentation logic independent of the model.
5. **Verify and publish.** Check membership, schemas, checksums, row counts, date bounds and expected outputs. Write the immutable run manifest last within the run. Advance the global pointer only for an eligible complete run, then reconcile D1 status.

All changing I/O, clock reads and ID generation belong inside durable steps or the recorded trigger. Persist keys, counts and compact error summaries in Workflow state. Store bulk data in R2. Retrying one stage should reuse verified successful outputs. A run with some successful portfolios and some failures is partial. A fatal planning failure or no usable portfolio is failed. Systemic errors must be visible separately from a data-quality failure.

### Storage, concurrency and recovery

Example object keys illustrate the ownership of each artifact. Clients use the API.

```text
runs/<run>/plan.json
runs/<run>/raw/<provider>/<dataset>/<subject>/<digest>.json
runs/<run>/inputs.json
runs/<run>/canonical/<dataset>/<subject>/<attempt>/rows.json
runs/<run>/derived/<portfolio>/<attempt>/returns.parquet
runs/<run>/derived/<portfolio>/<attempt>/forecasts.json
runs/<run>/derived/<portfolio>/<attempt>/backtests.json
runs/<run>/manifest.json
latest.json
```

- Use immutable keys and a recorded winning attempt per operation. Define an operation by frozen inputs, engine build, settings and subject. A stale attempt cannot overwrite an accepted artifact. Preserve the observed data vintage even if the provider revises its history.
- A single [conditional R2 write](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) updates the latest pointer. Use create-if-absent initially and compare the prior ETag thereafter. On conflict, reread and compare a deterministic ordering of cutoff and run sequence. A replay is ineligible for automatic promotion. An older run that finishes late cannot regress latest.
- Latest points to one complete manifest. Partial results remain available by explicit run ID and include coverage and failure details. Never mix portfolios from different runs into an apparently complete response. Resolve a pointer once per request. A client making multiple requests can pin the returned run ID.
- The publication pointer is authoritative for latest. Repair D1 from committed manifests after interrupted status updates. Test termination before and after each commit point, duplicate dispatch, concurrent manual and scheduled runs, and lost completion notifications. Retain all artifacts reachable from a supported manifest. Collect only unreferenced attempts under a documented retention policy.

## 7. HTTP and access

Use Cloudflare Access for operator and service identities. Enforce authorization in the Worker, including when a request bypasses the intended hostname. Separate reader and administrator permissions. No public raw-bucket route, arbitrary object writes or tokens embedded in the web bundle. Use separate staging and production resources, credentials and state. Redact provider keys, financial inputs and secrets in logs and errors.

| Proposed endpoints | Permission and behavior |
| --- | --- |
| `POST /assets`, `GET /assets` | Admin registers or lists assets, symbols and routing. Conflicting identities return a conflict. |
| `POST /portfolios`, `GET /portfolios`, `GET /portfolios/:id` | Admin writes complete snapshots and inspects a portfolio's history. |
| `POST /runs` | Admin starts a refresh or an explicit replay. Return 202, the run ID and a status URL. |
| `GET /runs`, `GET /runs/:id` | Authorized run metadata, stage status, rejection counts and scoped failures. Paginate lists. |
| `GET /datasets/:kind/:subject` | Authorized canonical or derived data, subject to entitlement. Default JSON. |
| `GET /var/:portfolio/forecasts`, `GET /var/:portfolio/backtests` | Benchmark consumer reads a consistent published result. Support JSON and Parquet. |
| `GET /var/:portfolio/report` | Authorized diagnostic HTML for a single run, outside the stable machine-readable result contract. |

Result reads accept an explicit `runId` or resolve latest. Expose run ID, as-of, version and content type even on streamed downloads. Use typed failures for invalid input, unauthorized or forbidden access, missing resources, incomplete artifacts and unavailable latest. Never return an empty success for a failed calculation. Document retryability and avoid exposing raw exception stacks. Include an authenticated client smoke test against staging.

## 8. Deployment and compute policy

Use an Alchemy-managed TypeScript Worker, Access policies, D1 migrations, private R2, a Cloudflare Workflow and one configurable cron schedule. Preserve parity between manual and scheduled entrypoints. Keep staging fixtures and production credentials separate. The first staging proof must deploy the actual bundled module, read R2, execute Blood and verify the resulting object. A local Wasm test alone cannot close that milestone.

Measure CPU, wall time, concurrency, memory growth, bytes copied, subrequests, retries and cost by stage. Keep the CPU budget distinct from elapsed network time. Consult [Worker limits](https://developers.cloudflare.com/workers/platform/limits/), [Workflow limits](https://developers.cloudflare.com/workflows/reference/limits/) and [Wasm support](https://developers.cloudflare.com/workers/runtime-apis/webassembly/) for the target plan. Initial engineering targets on Workers Paid are under ten seconds p95 CPU per normal step and roughly 64 MB for the whole isolate under representative overlap. Measure or explicitly bound JS and Wasm allocations together. These targets reserve headroom and must be revisited with staging data.

Start with separate batches per asset and portfolio. Avoid rereading every asset for every portfolio when portfolios overlap. Measure the effect of sharing projections. Use a Durable Object only for an explicit coordination need such as a shared provider limit or a [container lifecycle](https://developers.cloudflare.com/containers/concepts/architecture/). It runs Worker code and cannot turn an oversized synchronous Wasm call into an unbounded job.

If an indivisible job remains over budget, move that job to the same Blood engine compiled for Linux amd64. Keep the input manifest, checkpoints and output protocol unchanged. A container-owning Durable Object manages the process. A restricted [outbound binding adapter](https://developers.cloudflare.com/containers/configuration/workers-connections/) can authorize access to the named inputs and attempt prefix. The Workflow waits for a completion event, checks persisted status on timeout and fences stale attempts. Prove a forced restart cannot publish twice. Escalate this work to a release blocker only if the capacity test requires it.

## 9. Release checklist

- [ ] A clean checkout builds pinned native and Wasm targets without optional source checkouts or Python. CI rejects contract and binding drift.
- [ ] Local replay and deployed staging agree on a synthetic portfolio, pinned forecast checks and malformed inputs. Parquet files round-trip in an independent reader.
- [ ] Idempotent registration and full refresh work at the target universe size. An isolated failed symbol or missing FX affects only dependent portfolios. A partial run never replaces the latest complete run.
- [ ] An authorized operator can inspect or replay a run. A service identity can retrieve one coherent portfolio's forecasts and backtests as JSON and Parquet. Invalid or insufficient permissions fail closed.
- [ ] Capacity and recovery drills cover overlap, late completion and storage interruption. Record deployment versions, resource use, retention, recovery steps and rollback evidence.
- [ ] An unattended production cron run completes, the benchmark client verifies it, and an operator can trace a result to its inputs. Keep sensitive release evidence outside the public repository.

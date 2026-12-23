# Evidence behind the design

Bloodstone starts from [Quarry's scope](https://github.com/maxime-filippini/quarry/blob/ce765d9bd3694243a12250ec9fde46eda83cac39/docs/SCOPE.md). That revision has a [Worker and platform bindings](https://github.com/maxime-filippini/quarry/blob/ce765d9bd3694243a12250ec9fde46eda83cac39/infra/quarry/src/worker.ts), a catalog and a [processing health endpoint](https://github.com/maxime-filippini/quarry/blob/ce765d9bd3694243a12250ec9fde46eda83cac39/services/processing/src/quarry_processing/app.py). Its planned portfolio pipeline is largely new work. The separate [Workflow](https://github.com/maxime-filippini/quarry/blob/99e5662809437535612b7c28d68c6be24e2cb355/infra/quarry/src/daily-run.ts) and [code generation](https://github.com/maxime-filippini/quarry/blob/5c6fdf9e3021bc0b800496fc354ba8864f6b4779/packages/codegen/src/provisional.ts) experiments informed the design.

## Earlier local probes

These results come from a separate feasibility study using Blood 0.0.19 and workerd 2026-10-26. They are motivation for the first implementation milestones. The probes are outside this repository.

- A freestanding Blood Wasm module decoded synthetic seven-field JSON bars and calculated a scalar variance inside a Worker and a SQLite-backed Durable Object. A native CLI reproduced the scalar on Linux and in Docker.
- Processing the same 5,000-row input 200 times sequentially exercised one million observations. Observed Wasm linear memory reached about 2.56 MiB. The input was synthetic and repeated. This excludes the rest of the isolate, output encoding, real provider responses, remote storage and overlapping jobs.
- A second module evaluated historical simulation and Gaussian EWMA on [two pinned 600-date return series](https://github.com/maxime-filippini/tail-lib/blob/9c44c9e2e79899c5e18981a489a0e8f9fd04a3d4/tests/test_regression.py). It matched 1,864 finite forecast values and 16 Kupiec outputs at relative tolerance 1e-10, plus 536 warm-up positions. A larger repeated-input run exercised 50 portfolios × 5,000 dates × two models. Only the smaller case was compared against saved reference values.
- No live deployment, portfolio valuation, full real-data run, generation of shared types or interoperable Parquet export was established by those tests.

## Decisions these results support

Try [compiled Wasm in a TypeScript Worker](https://developers.cloudflare.com/workers/runtime-apis/webassembly/javascript/) before provisioning continuous compute. Validate the actual Alchemy deployment early. Keep financial conventions and generated contracts testable independently of hosting.

Blood exposes [compile-time schema reflection](https://github.com/anomalyco/blood/blob/032e1c4ae9e4f613381895612f519292c8dff3a8/std/meta.blood) and [declaration generation examples](https://github.com/anomalyco/blood/blob/032e1c4ae9e4f613381895612f519292c8dff3a8/pkg/abi/bridge_derive.blood). The [Effect Schema generator](CONTRACTS.md) builds on both. [Arrow](https://github.com/anomalyco/blood/blob/032e1c4ae9e4f613381895612f519292c8dff3a8/pkg/arrow/README.md) provides useful column and IPC facilities. The reviewed [Parquet package](https://github.com/anomalyco/blood/blob/032e1c4ae9e4f613381895612f519292c8dff3a8/pkg/parquet/README.md) is read-only. Plan for a writer and independent interoperability tests.

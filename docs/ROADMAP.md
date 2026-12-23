# Delivery plan

Start with [#1](https://github.com/maxime-filippini/bloodstone/issues/1) for the workspace, [#2](https://github.com/maxime-filippini/bloodstone/issues/2) for the financial fixtures and [#3](https://github.com/maxime-filippini/bloodstone/issues/3) for staging. These can proceed independently. One contributor can take them sequentially. Once the relevant inputs land, follow each issue's direct blockers. **There is no need to wait for an entire milestone or row to finish.**

[GitHub issues](https://github.com/maxime-filippini/bloodstone/issues) hold implementation checklists and live blocker relationships. The tables record the planned order. [The specification](SPEC.md) defines acceptance criteria. Each issue belongs to one outcome and may start early if its prerequisites are ready.

## Parallel work

| Earliest wave | Independent work once direct blockers close |
| --- | --- |
| 1 | [#1](https://github.com/maxime-filippini/bloodstone/issues/1) Bootstrap the Blood and TypeScript workspace · [#2](https://github.com/maxime-filippini/bloodstone/issues/2) Settle valuation, calendar and risk rules with synthetic examples · [#3](https://github.com/maxime-filippini/bloodstone/issues/3) Design and provision an isolated Alchemy staging stack |
| 2 | [#4](https://github.com/maxime-filippini/bloodstone/issues/4) Generate shared Effect Schemas from Blood definitions · [#5](https://github.com/maxime-filippini/bloodstone/issues/5) Implement the Worker-to-Blood Wasm binding · [#7](https://github.com/maxime-filippini/bloodstone/issues/7) Normalize daily security and FX responses in Blood · [#8](https://github.com/maxime-filippini/bloodstone/issues/8) Build the portfolio planner and base-currency return engine · [#9](https://github.com/maxime-filippini/bloodstone/issues/9) Implement historical VaR, Gaussian EWMA and Kupiec in Blood · [#16](https://github.com/maxime-filippini/bloodstone/issues/16) Write interoperable flat Parquet datasets in Blood |
| 3 | [#6](https://github.com/maxime-filippini/bloodstone/issues/6) Deploy a real Blood Wasm step through Alchemy · [#10](https://github.com/maxime-filippini/bloodstone/issues/10) Replay one complete portfolio offline from captured bytes · [#11](https://github.com/maxime-filippini/bloodstone/issues/11) Persist the catalog, portfolio snapshots and registration API · [#12](https://github.com/maxime-filippini/bloodstone/issues/12) Fetch full EODHD histories and retain original response bytes · [#13](https://github.com/maxime-filippini/bloodstone/issues/13) Implement immutable runs and safe manifest publication |
| 4 | [#14](https://github.com/maxime-filippini/bloodstone/issues/14) Expose authenticated run and dataset reads through Effect HttpApi |
| 5 | [#15](https://github.com/maxime-filippini/bloodstone/issues/15) Demonstrate the same portfolio locally and on staging |
| 6 | [#17](https://github.com/maxime-filippini/bloodstone/issues/17) Orchestrate the daily refresh and isolate portfolio failures |
| 7 | [#18](https://github.com/maxime-filippini/bloodstone/issues/18) Measure full-scale staging capacity and exercise recovery |
| 8 | [#19](https://github.com/maxime-filippini/bloodstone/issues/19) Release an unattended daily run to the benchmark consumer |

### Integration points

- **Runtime.** [#6](https://github.com/maxime-filippini/bloodstone/issues/6) joins the staging stack and Wasm binding. One synthetic R2 input must produce a verified deployed result before the larger integration.
- **Financial results.** [#10](https://github.com/maxime-filippini/bloodstone/issues/10) joins ingestion semantics, valuation, models and shared records in the offline CLI. Use synthetic canonical inputs to develop the three calculations separately.
- **First usable service.** [#15](https://github.com/maxime-filippini/bloodstone/issues/15) checks one portfolio end to end against the CLI. The HTTP team can work with seeded manifests before any provider account is configured.
- **Daily operation.** [#17](https://github.com/maxime-filippini/bloodstone/issues/17) joins the tested portfolio path with registration, transport and Parquet output. Run the capacity and recovery exercise before releasing.
- **Optional work.** The web app can start after [#15](https://github.com/maxime-filippini/bloodstone/issues/15). Filtered historical simulation can follow [#9](https://github.com/maxime-filippini/bloodstone/issues/9). If [#18](https://github.com/maxime-filippini/bloodstone/issues/18) demonstrates a hard limit, move [#21](https://github.com/maxime-filippini/bloodstone/issues/21) into the release milestone and add it as a blocker of [#19](https://github.com/maxime-filippini/bloodstone/issues/19). Otherwise keep native compute local.

## Milestones and direct prerequisites

### [M1 · Engine boundary](https://github.com/maxime-filippini/bloodstone/milestone/1)

Prove the Worker runtime, agree on financial semantics, and derive contracts from Blood.

| Issue | Area | Depends on |
| --- | --- | --- |
| [#1](https://github.com/maxime-filippini/bloodstone/issues/1) Bootstrap the Blood and TypeScript workspace | platform | Ready |
| [#2](https://github.com/maxime-filippini/bloodstone/issues/2) Settle valuation, calendar and risk rules with synthetic examples | verification | Ready |
| [#3](https://github.com/maxime-filippini/bloodstone/issues/3) Design and provision an isolated Alchemy staging stack | platform | Ready |
| [#4](https://github.com/maxime-filippini/bloodstone/issues/4) Generate shared Effect Schemas from Blood definitions | contracts | [#1](https://github.com/maxime-filippini/bloodstone/issues/1) |
| [#5](https://github.com/maxime-filippini/bloodstone/issues/5) Implement the Worker-to-Blood Wasm binding | contracts | [#1](https://github.com/maxime-filippini/bloodstone/issues/1) |
| [#6](https://github.com/maxime-filippini/bloodstone/issues/6) Deploy a real Blood Wasm step through Alchemy | platform | [#3](https://github.com/maxime-filippini/bloodstone/issues/3), [#5](https://github.com/maxime-filippini/bloodstone/issues/5) |

### [M2 · Reproducible portfolio](https://github.com/maxime-filippini/bloodstone/milestone/2)

Replay one portfolio from raw bytes through VaR, then serve a run-scoped result on staging.

| Issue | Area | Depends on |
| --- | --- | --- |
| [#7](https://github.com/maxime-filippini/bloodstone/issues/7) Normalize daily security and FX responses in Blood | engine | [#1](https://github.com/maxime-filippini/bloodstone/issues/1), [#2](https://github.com/maxime-filippini/bloodstone/issues/2) |
| [#8](https://github.com/maxime-filippini/bloodstone/issues/8) Build the portfolio planner and base-currency return engine | engine | [#1](https://github.com/maxime-filippini/bloodstone/issues/1), [#2](https://github.com/maxime-filippini/bloodstone/issues/2) |
| [#9](https://github.com/maxime-filippini/bloodstone/issues/9) Implement historical VaR, Gaussian EWMA and Kupiec in Blood | engine | [#1](https://github.com/maxime-filippini/bloodstone/issues/1), [#2](https://github.com/maxime-filippini/bloodstone/issues/2) |
| [#10](https://github.com/maxime-filippini/bloodstone/issues/10) Replay one complete portfolio offline from captured bytes | engine | [#4](https://github.com/maxime-filippini/bloodstone/issues/4), [#7](https://github.com/maxime-filippini/bloodstone/issues/7), [#8](https://github.com/maxime-filippini/bloodstone/issues/8), [#9](https://github.com/maxime-filippini/bloodstone/issues/9) |
| [#13](https://github.com/maxime-filippini/bloodstone/issues/13) Implement immutable runs and safe manifest publication | platform | [#3](https://github.com/maxime-filippini/bloodstone/issues/3), [#4](https://github.com/maxime-filippini/bloodstone/issues/4) |
| [#14](https://github.com/maxime-filippini/bloodstone/issues/14) Expose authenticated run and dataset reads through Effect HttpApi | api | [#13](https://github.com/maxime-filippini/bloodstone/issues/13) |
| [#15](https://github.com/maxime-filippini/bloodstone/issues/15) Demonstrate the same portfolio locally and on staging | verification | [#6](https://github.com/maxime-filippini/bloodstone/issues/6), [#10](https://github.com/maxime-filippini/bloodstone/issues/10), [#14](https://github.com/maxime-filippini/bloodstone/issues/14) |

### [M3 · Daily service](https://github.com/maxime-filippini/bloodstone/milestone/3)

Automate registered portfolios and publish complete, queryable runs with failure isolation.

| Issue | Area | Depends on |
| --- | --- | --- |
| [#11](https://github.com/maxime-filippini/bloodstone/issues/11) Persist the catalog, portfolio snapshots and registration API | api | [#3](https://github.com/maxime-filippini/bloodstone/issues/3), [#4](https://github.com/maxime-filippini/bloodstone/issues/4) |
| [#12](https://github.com/maxime-filippini/bloodstone/issues/12) Fetch full EODHD histories and retain original response bytes | platform | [#3](https://github.com/maxime-filippini/bloodstone/issues/3), [#7](https://github.com/maxime-filippini/bloodstone/issues/7) |
| [#16](https://github.com/maxime-filippini/bloodstone/issues/16) Write interoperable flat Parquet datasets in Blood | engine | [#1](https://github.com/maxime-filippini/bloodstone/issues/1), [#2](https://github.com/maxime-filippini/bloodstone/issues/2) |
| [#17](https://github.com/maxime-filippini/bloodstone/issues/17) Orchestrate the daily refresh and isolate portfolio failures | platform | [#11](https://github.com/maxime-filippini/bloodstone/issues/11), [#12](https://github.com/maxime-filippini/bloodstone/issues/12), [#15](https://github.com/maxime-filippini/bloodstone/issues/15), [#16](https://github.com/maxime-filippini/bloodstone/issues/16) |

### [M4 · Production verdict](https://github.com/maxime-filippini/bloodstone/milestone/4)

Verify capacity, authenticated consumption, recovery and an unattended production run.

| Issue | Area | Depends on |
| --- | --- | --- |
| [#18](https://github.com/maxime-filippini/bloodstone/issues/18) Measure full-scale staging capacity and exercise recovery | verification | [#17](https://github.com/maxime-filippini/bloodstone/issues/17) |
| [#19](https://github.com/maxime-filippini/bloodstone/issues/19) Release an unattended daily run to the benchmark consumer | platform | [#18](https://github.com/maxime-filippini/bloodstone/issues/18) |

### [Extensions](https://github.com/maxime-filippini/bloodstone/milestone/5)

Independent additions after their own prerequisites. Native offload is conditional on measurements.

| Issue | Area | Depends on |
| --- | --- | --- |
| [#20](https://github.com/maxime-filippini/bloodstone/issues/20) Build the TypeScript operator web app | api | [#15](https://github.com/maxime-filippini/bloodstone/issues/15) |
| [#21](https://github.com/maxime-filippini/bloodstone/issues/21) Add a resumable native container runner if measurements require it | platform | [#18](https://github.com/maxime-filippini/bloodstone/issues/18) |
| [#22](https://github.com/maxime-filippini/bloodstone/issues/22) Extend the benchmark with filtered historical simulation | engine | [#9](https://github.com/maxime-filippini/bloodstone/issues/9) |

## Coordinating changes

Keep the root toolchain and CI in the workspace issue. Own generated files through their generator. Financial fixtures live in [`fixtures/financial`](../fixtures/financial/README.md). Agree on the versioned message shapes before merging producers and consumers. Keep one author responsible for each D1 migration range and serialize changes to the deployment entrypoint. Parallel work can use fixtures and adapters at these boundaries.

A completed issue includes the relevant tests, any contract or documentation changes and a way to reproduce the result. For staging or production work, record a sanitized outcome and the build identity. Never paste secrets or real portfolios into public issues.

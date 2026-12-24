# Bloodstone

Bloodstone turns daily security prices, FX rates and dated portfolio holdings into reproducible returns, value-at-risk forecasts and backtests. Its first consumer is a separate VaR benchmark application.

**Project status** — early implementation. The workspace builds and tests. The service has not shipped.

Bloodstone is a rewrite of [Quarry](https://github.com/maxime-filippini/quarry). Blood owns the financial rules and data processing. A TypeScript Worker runs the compiled Blood module **on Cloudflare**. A native CLI runs the same engine for local replay. Effect and Alchemy handle the service and its infrastructure. The web client uses generated contracts and an authenticated HTTP API. The browser never has to load the engine.

## Start here

- [Product and engineering specification](docs/SPEC.md) defines the first release, interfaces and recovery rules.
- [Financial conventions](docs/CONVENTIONS.md) hold the accepted valuation, calendar and risk rules, with worked examples.
- [Contracts](docs/CONTRACTS.md) explain the records shared by Blood and TypeScript, and how to change one.
- [Parquet datasets](docs/DATASETS.md) list the columns and metadata of the returns, forecasts and backtests files, and how to write one.
- [Staging](docs/STAGING.md) covers its setup, access rules, secrets and teardown.
- [Delivery plan](docs/ROADMAP.md) lists the work that can proceed independently and the tests that bring it together.
- [GitHub issues](https://github.com/maxime-filippini/bloodstone/issues) track implementation and blockers. [Milestones](https://github.com/maxime-filippini/bloodstone/milestones) track release outcomes.
- [Feasibility evidence](docs/EVIDENCE.md) separates earlier local experiments from what still needs proving in Bloodstone.

## Build and test

Install these first. CI covers Linux x86-64. Blood also supports macOS 15+ on arm64, where this workspace is untested.

| Tool | Version pinned in | Install |
| --- | --- | --- |
| Blood 0.0.19 | `workspace.blood` | [Blood's installer](https://github.com/anomalyco/blood/blob/v0.0.19/tools/install/install.sh), `sh install.sh --version 0.0.19` |
| Clang and LLD 21.1.8 | `.llvm-version` | `sudo apt install clang-21 lld-21` on Ubuntu 26.04, [apt.llvm.org](https://apt.llvm.org) on older releases |
| Node.js 24 | `.node-version` | Any version manager |
| pnpm 12 | `package.json` | `corepack enable`, or any recent pnpm, which switches to the pinned version |

Put `~/.blood/bin` on your `PATH`, then run the following from a fresh checkout.

```sh
pnpm install --frozen-lockfile
pnpm run ready
```

`ready` runs the same three steps as CI. None of them needs a cloud account.

- `pnpm run check` checks formatting, lint and types in TypeScript, then type-checks and lints Blood. `pnpm run fix` applies the TypeScript fixes. Blood 0.0.19 has no formatter.
- `pnpm run build` compiles the engine to `packages/engine/dist/engine.wasm`, then builds the native CLI to `apps/cli/dist/bloodstone` and packages a Worker around that module. It also builds the tool that generates the TypeScript contracts. Packages build one at a time, because Blood cancels a command when another starts on the same store.
- `pnpm run test` recomputes the financial fixtures and runs the Blood unit tests, then checks the build. The Wasm module must import nothing from its host and agree with the native CLI. The risk models must match the same fixtures natively and in Wasm. DuckDB must read back the exact rows of the Parquet files that the Wasm module writes. The committed contracts must be the ones Blood generates, and records must survive the trip between the two languages. It also runs the staging stack on a local Workers runtime. It needs a build first, except for the contracts, whose tests rebuild their own tool.

Package scripts call `scripts/blood.sh` instead of `blood`. The wrapper stops if Clang or `wasm-ld` is not the pinned release. If yours are not on `PATH`, set `BLOOD_CC` and `BLOOD_WASM_LD`. TypeScript dependency versions live in the catalog in `pnpm-workspace.yaml`.

### Naming commits

Commits and pull request titles use [Conventional Commits](https://www.conventionalcommits.org) names, such as `fix(engine): reject unordered dates`. CI checks both on every pull request and ignores merge commits. `scripts/commit-names.sh` lists the accepted types.

### Adding a package

- For Blood, add the directory to `workspace.blood`. Give its `package.blood` a `src: "src"` line, because Blood refuses to load a directory containing pnpm's `node_modules` links.
- For TypeScript, create `packages/<name>` or `apps/<name>` with a `package.json`. Refer to external dependencies as `catalog:` and to workspace ones as `workspace:*`. The build follows those links, so a package that imports `engine.wasm` must depend on `@bloodstone/engine`.
- To export an engine function to Wasm, add it to a file of namespace `engine.abi`, such as `packages/engine/src/abi.blood`, to `ffi.symbols` in the manifest and to the export list in `packages/engine/test/wasm.test.ts`.

## Local reference repositories

The optional `upstream/` directory is ignored. The checkouts are for reading source, separate from the versions selected for a build. On a fresh checkout, populate it with the following commands.

```sh
mkdir -p upstream
git clone https://github.com/Effect-TS/effect.git upstream/effect
git clone https://github.com/anomalyco/blood.git upstream/blood
```

Builds and CI must work without either checkout. Use synthetic data for public examples. Keep credentials, actual holdings, licensed market data, run artifacts and infrastructure state out of version control.

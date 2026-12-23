# Bloodstone

Bloodstone turns daily security prices, FX rates and dated portfolio holdings into reproducible returns, value-at-risk forecasts and backtests. Its first consumer is a separate VaR benchmark application.

**Project status** — specification and implementation backlog. The service has not shipped.

Bloodstone is a rewrite of [Quarry](https://github.com/maxime-filippini/quarry). Blood owns the financial rules and data processing. A TypeScript Worker runs the compiled Blood module **on Cloudflare**. A native CLI runs the same engine for local replay. Effect and Alchemy handle the service and its infrastructure. The web client uses generated contracts and an authenticated HTTP API. The browser never has to load the engine.

## Start here

- [Product and engineering specification](docs/SPEC.md) defines the first release, interfaces and recovery rules.
- [Delivery plan](docs/ROADMAP.md) lists the work that can proceed independently and the tests that bring it together.
- [GitHub issues](https://github.com/maxime-filippini/bloodstone/issues) track implementation and blockers. [Milestones](https://github.com/maxime-filippini/bloodstone/milestones) track release outcomes.
- [Feasibility evidence](docs/EVIDENCE.md) separates earlier local experiments from what still needs proving in Bloodstone.

## Local reference repositories

The optional `upstream/` directory is ignored. The checkouts are for reading source, separate from the versions selected for a build. On a fresh checkout, populate it with the following commands.

```sh
mkdir -p upstream
git clone https://github.com/Effect-TS/effect.git upstream/effect
git clone https://github.com/anomalyco/blood.git upstream/blood
```

Builds and CI must work without either checkout. Use synthetic data for public examples. Keep credentials, actual holdings, licensed market data, run artifacts and infrastructure state out of version control.

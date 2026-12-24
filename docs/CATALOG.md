# Catalog

The catalog holds what a run is planned from: providers, markets with their closures, assets with their symbols and routes, and portfolios with dated snapshots. It lives in D1. Administrators fill it over HTTP.

| Part | Place |
| --- | --- |
| Records and refusals | [`catalog.blood`](../packages/contracts/blood/catalog.blood), which generates the TypeScript schemas |
| Endpoints and typed client | [`packages/api`](../packages/api/src/catalog.ts), safe to import in a browser |
| Rules, D1 statements, test double, synthetic data | [`packages/catalog`](../packages/catalog/src), without any Alchemy |
| Tables | [`infra/migrations`](../infra/migrations/0001_catalog.sql) |
| Handlers, roles and the D1 binding | [`infra/src`](../infra/src/api.ts) |

## Endpoints

All of them need an administrator. Register in this order, since each record needs the ones before it.

| Path | `POST` registers | `GET` lists |
| --- | --- | --- |
| `/providers` | A provider | Every provider |
| `/routes` | The default provider of a dataset: `prices`, `splits` or `fx` | The default routes |
| `/markets` | A market with its closures, and the dates they cover | Every market |
| `/assets` | A list of assets with their symbols and own routes, all or none | Every asset |
| `/portfolios` | A portfolio, with snapshots to add | Every portfolio, without holdings |
| `/portfolios/:id` | | One portfolio with all its snapshots |

A registration answers `{"revision": 7, "changed": true}`. Every answer names the revision it comes from. A body may have 1 MiB.

| Status | Meaning |
| --- | --- |
| 400 `InvalidRequest` | The body or ID does not have the declared shape. `fields` says where, without repeating a value. |
| 401, 403 | No valid identity, or not an administrator |
| 404 | No such portfolio or path |
| 409 | It contradicts the catalog. A symbol belongs to another asset, for example. |
| 413, 415 | The body is too large, or not declared as JSON |
| 422 | It makes no sense by itself, or names something unknown. A snapshot holds an asset twice, for example. |
| 503 `Unavailable` | The database did not answer. Send the same request again. |

## Rules

- **The same content again changes nothing**, whatever the order of its lists. It answers the current revision with `changed: false`.
- **A refusal leaves everything as it was**, including the other assets of the same request.
- **A registration replaces the record**, with its closures, symbols or routes. Portfolios are the exception, because their snapshots add up.
- **Some fields are fixed**: the kind of a market, the market and currency of an asset, and the base currency of a portfolio. Changing one would give another meaning to holdings already recorded. Register a new ID instead.
- **A symbol belongs to one asset per provider.** To move it, first register its owner without it, or send both assets in one request.
- **An asset's own route wins** over the default route. It needs a symbol at that provider. An asset without a usable symbol is an explicit `missing_route` when a run resolves it.
- **A snapshot is everything the portfolio holds** from that close on, with each asset and each cash currency at most once. A date has one snapshot. The same one again is fine, but other holdings on that date are a conflict. No endpoint corrects or deletes a snapshot yet.
- **Closures lie inside the covered dates.** A plan for other dates has to fail, so extend the range each year. One market has the kind `fx` and holds the calendar of all FX pairs.
- Quantities and money are decimal text in requests, in D1 and in answers. They come back digit for digit.

Only synthetic closures exist so far. Where real ones come from [is still open](CONVENTIONS.md#what-these-rules-require-of-other-work). FX pairs have no records of their own, only a default route and the calendar.

## Revisions

Each change adds one to the revision. D1 runs a batch of statements as one transaction, and two rules build on that.

- **Every read is one batch**, which also reads the revision. A change is either entirely in it or not at all. For a run, `capture` returns the whole catalog this way, with the snapshots inside an interval and the one still in force at its start. The run then writes what it read into its plan and does not come back, so later changes cannot reach it.
- **A registration reads, decides, then writes in a second batch.** The first statement of that batch fails when the revision has moved since the read. D1 then undoes the batch, and the registration starts again from the new state.

Two separate reads can see two revisions. Compare the numbers if that matters.

The rules run in one function that D1 and the test double share, and one set of tests runs against both. The tables repeat the main rules as constraints, in case something else ever writes to them.

## Migrations

Alchemy applies the files in `infra/migrations` in name order when it deploys, and refuses a new file that sorts before one already applied. If two branches each add a file, the one deployed second needs the higher number. Never edit a file that has been deployed.

## Synthetic data

`syntheticUniverse` makes 200 assets and 50 portfolios from a fixed seed. To load them into staging, run this from `infra` after a deployment. Running it again changes nothing.

```sh
pnpm run staging:seed
```

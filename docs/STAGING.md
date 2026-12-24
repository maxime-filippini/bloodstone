# Staging

Staging is one isolated copy of the service's infrastructure. It holds synthetic data only. The stack in [`infra/alchemy.run.ts`](../infra/alchemy.run.ts) refuses to deploy any stage except `staging`, so a production deployment needs a deliberate change.

The Worker does not run the Blood engine yet. It serves a health check, the [catalog](CATALOG.md) and a **probe**, a temporary Workflow in [`infra/src/workflows`](../infra/src/workflows/probe.ts). The probe is a smoke test for Workflows and the resources they bind to. It writes, reads and deletes one synthetic object and queries the database. Remove it, with its routes, once a real Workflow uses the same bindings.

## What gets deployed

| Resource | Purpose |
| --- | --- |
| `Service` | The Worker. It has a `workers.dev` address and no preview URLs or cron. |
| `Database` | D1, with the tables of [`infra/migrations`](../infra/migrations). |
| `Artifacts` | R2 bucket without a public address. |
| `Probe` | The Workflow, started by hand. |
| `Access` | Cloudflare Access application in front of every address of the Worker. |
| `AdminToken`, `ReaderToken` | Access service tokens, valid for 90 days. |

Alchemy puts the stage and a random suffix in each name. Its state is in a store of staging's own, a Worker named `bloodstone-staging-state`. Every project in an account otherwise shares one store.

## Access matrix

| Request | Reader token | Operator or admin token | Anyone else |
| --- | --- | --- | --- |
| `GET /health` | Yes | Yes | No |
| `GET /probes/:id` | Yes | Yes | No |
| `POST /probes` | No, 403 | Yes | No |
| Every [catalog endpoint](CATALOG.md#endpoints) | No, 403 | Yes | No |
| Anything else | No, 404 | No, 404 | No |

An operator is a person whose address is in `ACCESS_ADMIN_EMAILS`. Routes and their roles are declared in [`routes.ts`](../infra/src/routes.ts). An API endpoint without a role does not compile.

Two checks stand in the way of a request. Cloudflare Access admits only the operators and the two tokens. The Worker then verifies the signature, issuer, audience and expiry of the token that Access adds, and maps the identity to a role. A request that somehow skips Access gets a 401. The Worker's check has no bypass. Local runs have no Access in front, so the tests sign tokens with their own keys.

## Set up

1. Create a [Cloudflare API token](https://dash.cloudflare.com/profile/api-tokens) limited to one account, with **Edit** on Workers Scripts, D1, Workers R2 Storage, Access: Apps and Policies, Access: Service Tokens, and Secrets Store. The account needs Zero Trust enabled. These permissions cover the whole account, so the token can also change its other projects. A separate account is the only stronger boundary.
2. From `infra`, store the token in an Alchemy profile. The token is read from standard input, which keeps it out of the shell history.

   ```sh
   pnpm exec alchemy profile create bloodstone-staging
   pnpm exec alchemy profile edit --profile bloodstone-staging --add Cloudflare \
     --method stored --set accountId=<ACCOUNT_ID> --set apiToken=- < token-file
   ```

3. Copy `.env.example` to `.env.staging`, make it readable by you only and fill it in.

## Deploy and verify

Run these from `infra`.

```sh
pnpm run staging:plan
pnpm run staging:deploy
pnpm run staging:verify
```

The first command that needs state creates the state store, and that includes `staging:plan`. `staging:verify` checks the matrix from outside, the Worker's bindings and one probe run. It prints check names only, so its output is safe to publish. A new address takes a minute or so to reach all of Cloudflare's edge, and the script waits for that. The deploy output contains the Worker's address and resource names. Keep it private.

`pnpm run staging:seed` then loads the [synthetic catalog](CATALOG.md#synthetic-data).

## Secrets

| Secret | Comes from | Goes to |
| --- | --- | --- |
| Cloudflare API token | You | The profile in `~/.alchemy`. The Worker never gets it. |
| `ACCESS_ADMIN_EMAILS`, `EODHD_API_TOKEN` | `.env.staging` | Secret bindings of the staging Worker |
| Service token secrets | Cloudflare, on creation | The staging state store |

`EODHD_API_TOKEN` is any synthetic text for now. To change a value in `.env.staging`, edit it and deploy again.

To give a client the reader token, read it from the state store and pass it on privately. This prints the secret.

```sh
pnpm exec alchemy state read Bloodstone/staging/ReaderToken --reveal \
  --profile bloodstone-staging --env-file .env.staging
```

The client sends the two values as `CF-Access-Client-Id` and `CF-Access-Client-Secret`.

## Tear down

```sh
pnpm run staging:destroy
```

This deletes every resource in the table above, with the database's contents. It fails on a bucket that still holds objects, so empty the bucket first. The state store stays for the next deployment. To remove it too, delete the `bloodstone-staging-state` Worker in the Cloudflare dashboard, and the two secrets in the account's Secrets Store whose names start with `AlchemyStateStore` and end with `_bloodstone_staging_state`. Leave the ones without that ending, which belong to other projects. Then revoke the API token. This last part has not been rehearsed.

## Recorded result

On 2026-12-23, with Alchemy 2.0.0-beta.88, staging was deployed, verified, destroyed and deployed again. A second plan without changes reported none. After the teardown, no Bloodstone resource was left except the state store. Both deployments created seven resources and ended with this result. Right after the second one, some edge servers did not know the new address yet and answered 404, which is why the script now waits.

```text
pass  no credentials: refused
pass  wrong service token secret: refused
pass  forged Access assertion: refused
pass  reader: reads health
pass  reader: cannot start a probe
pass  admin: probe writes and reads the bucket and queries the database
pass  bindings: only this stage's bucket, database and Workflow
pass  secrets: provider token and operator addresses are bound as secrets
pass  bucket: no public address
pass  cron and preview URLs: off
```

Signing in as an operator in a browser was not part of this run. It also predates the catalog, whose tables and endpoints have only run locally.

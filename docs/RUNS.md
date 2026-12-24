# Runs

A run turns one frozen plan into one set of results. [`packages/pipeline`](../packages/pipeline) stores it, so that an interrupted or repeated run cannot damage what readers see. [Section 6 of the specification](SPEC.md#6-run-lifecycle) states the rules. This page explains how the code meets them.

The package knows nothing about Workflows, HTTP or Alchemy. It needs two services, [`ObjectStore` and `SqlStore`](../packages/pipeline/src/storage.ts). [`infra/src/run-storage.ts`](../infra/src/run-storage.ts) provides them from the stage's bucket and database.

## A run from start to end

```ts
const { state } = yield* Runs.start({ stage, request }); // the same request gives the same run
const run = yield* Runs.freeze(plan); // or Runs.open(id) in a later step

yield* Steps.perform(run, engine, Steps.acquire(series), (write) => …);
const inputs = yield* Steps.commitInputs(run);
yield* Steps.perform(run, engine, Steps.canonicalize(series, document), (write) => …);
yield* Steps.perform(run, engine, Steps.compute(portfolio, canonical), (write) => …);
const finished = yield* Publication.publish(run);
```

Every call may be repeated, and that is the whole recovery plan for a Workflow: **do the step again**. The run ID follows from the request, so give the Workflow instance the same ID.

| Record | Where | Written |
| --- | --- | --- |
| Plan, `RunPlan` | `runs/<run>/plan.json` | Once, before anything is fetched. A retry with a newer catalog gets the first plan back. |
| Inputs, `InputManifest` | `runs/<run>/inputs.json` | Once every `acquire` step has settled |
| Files of an attempt | `raw/`, `canonical/`, `derived/` under the run | Never overwritten |
| Result, `RunManifest` | `runs/<run>/manifest.json` | Last within the run |
| Pointer, `LatestRun` | `latest.json` | After the manifest, by a conditional write |
| Status and steps | D1, [`0002_runs.sql`](../infra/migrations/0002_runs.sql) | Along the way. The final status comes after the pointer. |

[The contracts](../packages/contracts/blood/run.blood) are defined in Blood. A name in a key is escaped, so `EUR/USD` is stored as `EUR%2FUSD`.

## Steps and attempts

A step is `acquire`, `canonicalize` or `compute` for one subject. Its identity is a digest of the plan, the engine build, the subject and the digests of what it reads. The plan holds the settings.

- Each call to `perform` is a new attempt, with file keys of its own. The first attempt to finish is recorded as the winner in one D1 transaction. A slower one gets the winner's outcome back, and nothing refers to its files.
- A step that has settled returns its outcome without doing the work again.
- Work that fails leaves the step open. `giveUp` settles it as failed, and a later success does not reopen it.
- Reasons are short codes such as `missing_symbol`. A message, a URL or a token does not fit in one.

A replay does not fetch. `commitInputs` copies the original's list of documents and failures, so both runs name the same objects.

## Publication

`publish` first compares everything with the plan. It refuses to publish and lists the problems if any of these fails.

- Every planned series and portfolio has settled, and nothing else ran.
- Each step read exactly what its inputs produced.
- The planned files exist, with the recorded size and SHA-256. R2 checked that digest when it took the file.
- Row counts add up, and dates lie within the run.

The store never opens a data file. Rows and dates are those that the writer declared, so whoever writes a file must take them from its contents.

A portfolio whose series failed has failed too. A run with at least one failed portfolio is partial, and one without any result fails and gets no manifest.

**Latest** moves only to a complete run that is not a replay, and only forward: by cutoff, then by the order in which runs were requested. If another run changes the pointer in between, the write fails, and the order is checked again.

## Recovery

| Stopped | What readers see | What to do |
| --- | --- | --- |
| Before the manifest | Nothing new | Repeat the Workflow |
| After the manifest, before the pointer | The run by ID, and the previous latest | Repeat, or `Publication.reconcile` |
| After the pointer, before D1 | The new latest. D1 still says `running`. | Repeat, or `Publication.reconcile` |

`reconcile` looks for manifests of runs that D1 does not list as finished, moves the pointer if needed and corrects the row. The manifest wins over a row that says `failed`. It also restores rows that D1 lost, but not their steps: the manifest names the winning attempts. After restoring an old copy of the database, reconcile **before** starting a run, so that new runs get later sequence numbers.

## Retention

`Retention.collectable` lists what may be deleted. **Nothing deletes yet**, and nothing calls it on a schedule. It returns only files that meet all of these conditions.

- An attempt wrote it, and its run has ended.
- No run manifest and no input manifest names it.
- It is older than **30 days**. A Workflow instance can keep its state for [at most 30 days](https://developers.cloudflare.com/workflows/reference/limits/), so no attempt comes back for its files later.

Plans, both kinds of manifest and all documents in an input manifest stay for good, so every run whose inputs were stored can be replayed, including a failed one. If any manifest cannot be read, the call fails instead of guessing.

## Tests

The tests run on [doubles](../packages/pipeline/src/testing/doubles.ts): a bucket in memory and the real migrations in SQLite. They stop a run on both sides of every write and then recover it. A local run tries a sample of those points, and CI tries them all.

[`probes.ts`](../packages/pipeline/src/testing/probes.ts) asks storage itself about conditional writes, races and transactions. CI puts the same questions to R2 and D1 on local workerd and compares the answers with the doubles. To do that here, run `CI=true pnpm --filter @bloodstone/infra exec vp test run run-storage`.

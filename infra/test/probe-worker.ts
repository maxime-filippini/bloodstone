// Runs the storage probes inside workerd, on the bindings a deployed Worker would use.
import * as Cloudflare from "@alchemy.run/cloudflare";
import { runProbes } from "@bloodstone/pipeline/testing/probes";
import { Effect, Layer } from "effect";
import { HttpServerResponse } from "effect/http";
import { bindRunStorage } from "../src/run-storage.ts";

export default class StorageProbes extends Cloudflare.Worker<StorageProbes>()(
  "StorageProbes",
  { main: import.meta.url, compatibility: { date: "2026-11-17" } },
  Effect.gen(function* () {
    const storage = yield* bindRunStorage;
    const fetch = runProbes.pipe(
      Effect.map((answers) => HttpServerResponse.jsonUnsafe(answers)),
      Effect.catchCause((cause) =>
        Effect.succeed(HttpServerResponse.text(String(cause), { status: 500 })),
      ),
      Effect.provide(storage),
    );
    return { fetch };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Cloudflare.R2.ReadWriteBucketBinding, Cloudflare.D1.QueryDatabaseBinding),
    ),
  ),
) {}

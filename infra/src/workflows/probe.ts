import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Layer } from "effect";
import { Artifacts, Database } from "../resources.ts";

/**
 * A smoke test for Workflows and the resources they bind to.
 *
 * Deploying proves only that the resources exist. One run of this proves that a Workflow starts,
 * completes its steps and reaches both bindings: it writes a synthetic object to the bucket, reads
 * it back, queries the database and deletes the object. It returns whether each came back intact.
 *
 * Temporary. Delete it, with its `/probes` routes, once a real Workflow uses the same bindings.
 * Nothing should depend on it, and it must never handle real data.
 */
export default class Probe extends Cloudflare.Workflow<Probe>()(
  "Probe",
  Effect.gen(function* () {
    const bucket = yield* Cloudflare.R2.ReadWriteBucket(Artifacts);
    const database = yield* Cloudflare.D1.QueryDatabase(Database);

    return Effect.fn(function* () {
      const { instanceId } = yield* Cloudflare.Workflows.WorkflowEvent;
      const key = `probes/${instanceId}.txt`;
      const text = `synthetic ${instanceId}`;

      yield* Cloudflare.Workflows.task("write", Effect.asVoid(bucket.put(key, text)));
      const stored = yield* Cloudflare.Workflows.task(
        "read",
        Effect.gen(function* () {
          const object = yield* bucket.get(key);
          return object !== null && (yield* object.text()) === text;
        }),
      );
      const queried = yield* Cloudflare.Workflows.task(
        "query",
        Effect.map(
          database.prepare("select ? as id").bind(instanceId).first<string>("id"),
          (id) => id === instanceId,
        ),
      );
      yield* Cloudflare.Workflows.task("clean up", bucket.delete(key));
      return { stored, queried };
    });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Cloudflare.R2.ReadWriteBucketBinding, Cloudflare.D1.QueryDatabaseBinding),
    ),
  ),
) {}

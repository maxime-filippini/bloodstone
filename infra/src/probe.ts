import * as Cloudflare from "@alchemy.run/cloudflare";
import { Effect, Layer } from "effect";
import { Artifacts, Database } from "./resources.ts";

/** Runs one durable round trip through the bucket and the database, on synthetic text. */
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

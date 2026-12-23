import * as Cloudflare from "@alchemy.run/cloudflare";
import { Artifacts, Database } from "@bloodstone/workflows/resources";
import * as Alchemy from "alchemy";
import { Effect } from "effect";
import { checkedStage } from "./src/stage.ts";
import Service from "./src/worker.ts";

export const bloodstone = Effect.gen(function* () {
  const { stage } = yield* checkedStage;
  const bucket = yield* Artifacts;
  const database = yield* Database;
  const service = yield* Service;
  return {
    stage,
    url: service.url,
    worker: service.workerName,
    bucket: bucket.bucketName,
    database: database.databaseName,
  };
});

export default Alchemy.Stack(
  "Bloodstone",
  {
    providers: Cloudflare.providers(),
    // A store of staging's own, apart from the account's shared one and from production's.
    state: Cloudflare.state({ workerName: "bloodstone-staging-state" }),
  },
  bloodstone,
);

import * as Cloudflare from "@alchemy.run/cloudflare";
import Probe from "./workflows/probe.ts";
import { Artifacts, Database } from "./resources.ts";
import { Effect, Layer, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { AccessSettings, makeAuthenticate, parseEmails } from "./access.ts";
import { makeApi } from "./api.ts";
import { CatalogLive } from "./catalog-store.ts";
import { gate, refuse } from "./gate.ts";
import { stageProps } from "./stage.ts";

const props = Effect.gen(function* () {
  return {
    ...(yield* stageProps),
    main: import.meta.url,
    compatibility: { date: "2026-11-17" },
    // No preview URLs and no cron: the manual path has to work first.
    workersDev: { enabled: true, previewsEnabled: false },
    crons: [],
    observability: { enabled: true, logs: { enabled: true, invocationLogs: false } },
  };
});

const accessSettings = (env: Record<string, unknown>) =>
  Schema.decodeUnknownEffect(AccessSettings)({
    issuer: env["ACCESS_ISSUER"],
    audience: env["ACCESS_AUDIENCE"],
    adminEmails: parseEmails(String(env["ACCESS_ADMIN_EMAILS"] ?? "")),
    adminClientId: env["ACCESS_ADMIN_CLIENT_ID"],
    readerClientId: env["ACCESS_READER_CLIENT_ID"],
  });

/** Cloudflare reports an unknown Workflow instance only in the message of a nested error. */
const isMissingInstance = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message.includes("instance.not_found") || isMissingInstance(error.cause));

export default class Service extends Cloudflare.Worker<Service>()(
  "Service",
  props,
  Effect.gen(function* () {
    const bucket = yield* Cloudflare.R2.ReadWriteBucket(Artifacts);
    const database = yield* Cloudflare.D1.QueryDatabase(Database);
    const probe = yield* Probe;
    const api = yield* makeApi;
    let check: ReturnType<typeof makeAuthenticate> | undefined;

    const authenticate = Effect.fnUntraced(function* (token: string | undefined) {
      const env = yield* Cloudflare.WorkerEnvironment;
      check ??= makeAuthenticate(yield* accessSettings(env));
      return yield* check(token);
    });

    const fetch = gate(authenticate, (route, role) =>
      Effect.gen(function* () {
        switch (route.name) {
          case "health": {
            const env = yield* Cloudflare.WorkerEnvironment;
            yield* bucket.head("health");
            yield* database.prepare("select 1").first();
            return HttpServerResponse.jsonUnsafe({ stage: env["ALCHEMY_STAGE"], role });
          }
          case "startProbe": {
            const { id } = yield* probe.create();
            return HttpServerResponse.jsonUnsafe({ id }, { status: 202 });
          }
          case "readProbe": {
            return yield* probe.get(route.id).pipe(
              Effect.flatMap((instance) => instance.status()),
              Effect.map(({ status, output }) => HttpServerResponse.jsonUnsafe({ status, output })),
              Effect.catchDefect((defect) =>
                isMissingInstance(defect)
                  ? Effect.succeed(refuse(404, "NotFound"))
                  : Effect.die(defect),
              ),
            );
          }
          case "api":
            return yield* api;
        }
      }),
    );
    return { fetch };
  }).pipe(
    Effect.provide(
      CatalogLive.pipe(
        Layer.provideMerge(
          Layer.mergeAll(Cloudflare.R2.ReadWriteBucketBinding, Cloudflare.D1.QueryDatabaseBinding),
        ),
      ),
    ),
  ),
) {}

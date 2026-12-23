import * as Cloudflare from "@alchemy.run/cloudflare";
import Probe from "@bloodstone/workflows/probe";
import { Artifacts, Database } from "@bloodstone/workflows/resources";
import { Effect, Layer, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { AccessSettings, allows, makeAuthenticate, parseEmails, tokenHeader } from "./access.ts";
import { matchRoute } from "./routes.ts";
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

const refuse = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status });

export default class Service extends Cloudflare.Worker<Service>()(
  "Service",
  props,
  Effect.gen(function* () {
    const bucket = yield* Cloudflare.R2.ReadWriteBucket(Artifacts);
    const database = yield* Cloudflare.D1.QueryDatabase(Database);
    const probe = yield* Probe;
    let authenticate: ReturnType<typeof makeAuthenticate> | undefined;

    const fetch = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const env = yield* Cloudflare.WorkerEnvironment;
      authenticate ??= makeAuthenticate(yield* accessSettings(env));
      const role = yield* authenticate(request.headers[tokenHeader]);

      const { pathname } = new URL(request.url, "http://worker");
      const route = matchRoute(request.method, pathname);
      if (route === undefined) return refuse(404, "NotFound");
      if (!allows(role, route.role)) return refuse(403, "Forbidden");

      switch (route.name) {
        case "health": {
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
      }
    }).pipe(
      Effect.catchTags({
        Unauthenticated: () => Effect.succeed(refuse(401, "Unauthenticated")),
        Forbidden: () => Effect.succeed(refuse(403, "Forbidden")),
      }),
      Effect.catchCause((cause) =>
        Effect.as(Effect.logError("Request failed", cause), refuse(500, "Internal")),
      ),
    );
    return { fetch };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Cloudflare.R2.ReadWriteBucketBinding, Cloudflare.D1.QueryDatabaseBinding),
    ),
  ),
) {}

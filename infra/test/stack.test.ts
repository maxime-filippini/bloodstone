// Runs the whole stack on local workerd, without a Cloudflare account.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { makeClient } from "@bloodstone/api";
import { Effect, Schedule } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { afterAll, beforeAll, expect } from "vite-plus/test";
import { bloodstone } from "../alchemy.run.ts";
import { seedOverHttp } from "../seed.ts";
import { tokenHeader } from "../src/access.ts";
import { startFakeAccess, type FakeAccess } from "./fake-access.ts";

const { test } = Test.make({ providers: Cloudflare.providers(), dev: true, stage: "test-stack" });

let access: FakeAccess;
beforeAll(async () => {
  access = await startFakeAccess();
  process.env["ACCESS_ISSUER"] = access.issuer;
  process.env["ACCESS_ADMIN_EMAILS"] = "operator@example.com";
  process.env["EODHD_API_TOKEN"] = "synthetic";
});
afterAll(() => access.close());

const reader = { common_name: "local-reader" };
const operator = { email: "operator@example.com" };

test.provider(
  "readers read, admins start a probe and fill the catalog, and nobody else gets in",
  (stack) =>
    Effect.gen(function* () {
      const { url = "" } = yield* stack.deploy(bloodstone);
      const call = (method: string, path: string, claims?: Record<string, unknown>) =>
        Effect.promise(async () => {
          const headers = claims ? { [tokenHeader]: await access.sign(claims) } : {};
          const response = await fetch(new URL(path, url), {
            method,
            headers,
            signal: AbortSignal.timeout(10_000),
          });
          return { status: response.status, body: (await response.json()) as Record<string, any> };
        });

      expect((yield* call("GET", "/health")).status).toBe(401);
      expect((yield* call("POST", "/probes")).status).toBe(401);
      expect((yield* call("GET", "/health", { email: "someone@example.com" })).status).toBe(403);
      expect((yield* call("POST", "/probes", reader)).status).toBe(403);
      expect((yield* call("DELETE", "/health", operator)).status).toBe(404);

      const health = yield* call("GET", "/health", reader);
      expect(health).toEqual({ status: 200, body: { stage: "test-stack", role: "reader" } });

      expect((yield* call("GET", "/probes/unknown", reader)).status).toBe(404);

      const started = yield* call("POST", "/probes", operator);
      expect(started.status).toBe(202);
      const finished = yield* call("GET", `/probes/${started.body["id"]}`, reader).pipe(
        Effect.repeat({
          until: ({ body }) => !["queued", "running", "waiting"].includes(body["status"]),
          times: 60,
          schedule: Schedule.spaced("250 millis"),
        }),
      );
      expect(finished.body).toEqual({
        status: "complete",
        output: { stored: true, queried: true },
      });

      // The catalog, through the typed client, the Worker's binding and the migrated database.
      expect((yield* call("POST", "/assets")).status).toBe(401);
      expect((yield* call("POST", "/assets", reader)).status).toBe(403);
      expect((yield* call("GET", "/assets", reader)).status).toBe(403);
      const token = yield* Effect.promise(() => access.sign(operator));
      const http = yield* HttpClient.HttpClient;
      const client = yield* makeClient(url).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.mapRequest(http, HttpClientRequest.setHeader(tokenHeader, token)),
        ),
      );
      const { changed, revision } = yield* seedOverHttp(client);
      expect(changed).toBe(revision);
      expect(yield* seedOverHttp(client)).toEqual({ changed: 0, revision });
      const { assets } = yield* client.catalog.listAssets();
      expect(assets).toHaveLength(200);
      const { portfolios } = yield* client.catalog.listPortfolios();
      expect(portfolios).toHaveLength(50);

      const [first, second] = assets;
      const refusal = yield* Effect.flip(
        client.catalog.registerAssets({
          payload: {
            assets: [
              { ...first!, name: "Renamed" },
              { ...second!, symbols: first!.symbols },
            ],
          },
        }),
      );
      expect(refusal).toMatchObject({ _tag: "symbol_taken", asset: first!.id });
      expect(yield* client.catalog.listAssets()).toEqual({ revision, assets });
    }).pipe(Effect.provide(FetchHttpClient.layer)),
  { timeout: 60_000 },
);

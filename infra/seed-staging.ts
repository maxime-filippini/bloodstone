// Loads the synthetic universe into the deployed staging stage, as its admin service token. Prints
// counts and error names only, never an address, identifier or credential.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { makeClient } from "@bloodstone/api";
import { Console, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { seedOverHttp } from "./seed.ts";
import { CheckFailed, readState, tokenHeaders } from "./staging-state.ts";

const program = Effect.gen(function* () {
  const state = yield* readState;
  const headers = tokenHeaders(state["Bloodstone/staging/AdminToken"]);
  const http = yield* HttpClient.HttpClient;
  const client = yield* makeClient(state["Bloodstone/staging/Service"].attr.url).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.mapRequest(http, HttpClientRequest.setHeaders(headers)),
    ),
  );
  const { changed, revision } = yield* seedOverHttp(client);
  yield* Console.log(`${changed} registrations changed the catalog, now at revision ${revision}.`);
}).pipe(
  Effect.catch((error) =>
    Effect.gen(function* () {
      // Other errors can quote a request or a response, so only their tag is printed.
      yield* Console.error(error instanceof CheckFailed ? error.reason : error._tag);
      process.exitCode = 1;
    }),
  ),
);

NodeRuntime.runMain(
  program.pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))),
);

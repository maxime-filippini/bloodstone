// The HTTP API as its clients see it. Safe to import in a browser. The Worker decides who may call
// each endpoint, in infra/src/routes.ts.
import { HttpApi, HttpApiClient } from "effect/http-api";
import { CatalogApi } from "./catalog.ts";
import { Boundary } from "./errors.ts";

export * from "./errors.ts";

/** Both sides refuse a key they do not know, as docs/CONTRACTS.md says. */
export const BloodstoneApi = HttpApi.make("bloodstone")
  .add(CatalogApi)
  .middleware(Boundary)
  .annotate(HttpApi.ParseOptions, { onExcessProperty: "error", errors: "all" });

export type BloodstoneClient = HttpApiClient.ForApi<typeof BloodstoneApi>;

/** A typed client. It needs an `HttpClient`, which is also where a caller adds its credentials. */
export const makeClient = (baseUrl: string) => HttpApiClient.make(BloodstoneApi, { baseUrl });

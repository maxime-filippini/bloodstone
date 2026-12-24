// The catalog's binding to D1. packages/catalog holds the statements.
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Catalog, DatabaseError, makeSql } from "@bloodstone/catalog";
import type { D1Database } from "@cloudflare/workers-types";
import { Effect, Layer } from "effect";
import { Database } from "./resources.ts";

export const CatalogLive = Layer.effect(
  Catalog,
  Effect.gen(function* () {
    const { raw } = yield* Cloudflare.D1.QueryDatabase(Database);
    // Alchemy types the binding so that only a running handler reads it. Only a handler calls the
    // catalog, which knows nothing of Alchemy.
    const binding = raw as Effect.Effect<D1Database>;
    return makeSql((statements) =>
      Effect.flatMap(binding, (d1) =>
        // Alchemy's own `batch` turns an error into a defect, and the catalog has to read it.
        Effect.tryPromise({
          try: () => d1.batch(statements.map(({ sql, params }) => d1.prepare(sql).bind(...params))),
          catch: DatabaseError.from,
        }),
      ).pipe(Effect.map((results) => results.map((result) => result.results))),
    );
  }),
);

// Runs the D1 statements on Node's own SQLite, for a quick answer while editing them.
// `infra/test/catalog-d1.test.ts` runs the same suite on real D1.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { DatabaseError, type Batch } from "../src/index.ts";

const migration = readFileSync(
  new URL("../../../infra/migrations/0001_catalog.sql", import.meta.url),
  "utf8",
);

export const openSqlite = () => {
  const database = new DatabaseSync(":memory:");
  database.exec(migration);
  const batch: Batch = (statements) =>
    // Another fiber gets a turn before each batch, as it would with a real database.
    Effect.andThen(
      Effect.yieldNow,
      Effect.try({
        try: () => {
          database.exec("begin");
          try {
            const results = statements.map(({ sql, params }) =>
              database.prepare(sql).all(...params),
            );
            database.exec("commit");
            return results;
          } catch (error) {
            database.exec("rollback");
            throw error;
          }
        },
        catch: DatabaseError.from,
      }),
    );
  return { batch, database };
};

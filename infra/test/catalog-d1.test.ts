// The catalog on real D1, which workerd runs here without the rest of the stack. The statements go
// to D1's own query protocol, because the local proxy cannot pass a batch of prepared statements.
// `stack.test.ts` reaches the same database through the Worker's binding.
import { readFile } from "node:fs/promises";
import * as D1 from "@alchemy.run/cloudflare-runtime/core/bindings/d1/D1";
import { getPlatformProxy } from "@alchemy.run/cloudflare-runtime/core/platform-proxy/getPlatformProxy";
import { DatabaseError, makeSql, type Batch } from "@bloodstone/catalog";
import { catalogSuite } from "@bloodstone/catalog/testing";
import { Effect } from "effect";
import { afterAll, beforeAll } from "vite-plus/test";

interface QueryService {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
}
type Answer = { readonly success: boolean; readonly error?: string; readonly results: unknown[] };

/** One database per test, all in one workerd. */
const names = Array.from({ length: 20 }, (_, index) => `DB_${index}`);
let proxy: Awaited<ReturnType<typeof getPlatformProxy<Record<string, QueryService>>>>;
let migration: string;

beforeAll(async () => {
  migration = await readFile(new URL("../migrations/0001_catalog.sql", import.meta.url), "utf8");
  proxy = await getPlatformProxy({ bindings: names.map((binding) => D1.raw({ binding })) });
}, 60_000);
afterAll(() => proxy.dispose());

/** D1 runs a list of queries as one transaction. */
const batchOn =
  (d1: QueryService): Batch =>
  (statements) =>
    Effect.tryPromise({
      try: async () => {
        const body = JSON.stringify(statements);
        const response = await d1.fetch("http://d1/query", { method: "POST", body });
        const answers = [(await response.json()) as Answer | Answer[]].flat();
        const failed = answers.find(({ success }) => !success);
        if (failed !== undefined) throw new Error(failed.error);
        return answers.map(({ results }) => results);
      },
      catch: DatabaseError.from,
    });

catalogSuite("the catalog on D1", async () => {
  const batch = batchOn(proxy.env[names.pop()!]!);
  await Effect.runPromise(batch([{ sql: migration, params: [] }]));
  return makeSql(batch);
});

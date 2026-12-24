// The run store's storage on the stage's own bucket and database.
import * as Cloudflare from "@alchemy.run/cloudflare";
import {
  type NewObject,
  ObjectStore,
  type Row,
  type SqlValue,
  SqlStore,
  StorageError,
} from "@bloodstone/pipeline";
import type { D1Database, R2Bucket, R2Conditional } from "@cloudflare/workers-types";
import { Context, Effect, Layer } from "effect";
import { Artifacts, Database } from "./resources.ts";

const attempt = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new StorageError({ operation, cause }) });

export const objectStoreOf = (bucket: R2Bucket): ObjectStore["Service"] => {
  /** R2 answers null when the condition fails, and checks the bytes against the digest. */
  const put = (
    operation: string,
    key: string,
    { bytes, digest, mediaType }: NewObject,
    onlyIf: R2Conditional,
  ) =>
    attempt(operation, async () => {
      const options = { onlyIf, sha256: digest, httpMetadata: { contentType: mediaType } };
      return (await bucket.put(key, bytes, options)) !== null;
    });
  return {
    get: (key) =>
      attempt("get", async () => {
        const object = await bucket.get(key);
        if (object === null) return undefined;
        return { bytes: new Uint8Array(await object.arrayBuffer()), etag: object.etag };
      }),
    head: (key) =>
      attempt("head", async () => {
        const object = await bucket.head(key);
        if (object === null) return undefined;
        return { key, bytes: object.size, digest: object.checksums.toJSON().sha256 };
      }),
    create: (key, object) => put("create", key, object, { etagDoesNotMatch: "*" }),
    replace: (key, etag, object) => put("replace", key, object, { etagMatches: etag }),
    list: ({ prefix, delimiter, cursor }) =>
      attempt("list", async () => {
        const page = await bucket.list({
          prefix,
          ...(delimiter !== undefined && { delimiter }),
          ...(cursor !== undefined && { cursor }),
        });
        return {
          objects: page.objects.map(({ key, uploaded }) => ({
            key,
            uploadedAt: uploaded.getTime(),
          })),
          prefixes: page.delimitedPrefixes,
          cursor: page.truncated ? page.cursor : undefined,
        };
      }),
  };
};

export const sqlStoreOf = (database: D1Database): SqlStore["Service"] => ({
  batch: (statements) =>
    attempt("batch", async () => {
      const results = await database.batch<Record<string, SqlValue>>(
        statements.map(({ sql, values }) => database.prepare(sql).bind(...values)),
      );
      return results.map(({ results }): ReadonlyArray<Row> => results);
    }),
});

/**
 * Binds the bucket and the database to the Worker or Workflow that is being declared. Yield it
 * there, and provide the layer it returns to what runs inside.
 */
export const bindRunStorage = Effect.gen(function* () {
  const bucket = yield* Cloudflare.R2.ReadWriteBucket(Artifacts);
  const database = yield* Cloudflare.D1.QueryDatabase(Database);
  return Layer.effectContext(
    Effect.gen(function* () {
      return Context.make(ObjectStore, objectStoreOf(yield* bucket.raw)).pipe(
        Context.add(SqlStore, sqlStoreOf(yield* database.raw)),
      );
    }),
  );
});

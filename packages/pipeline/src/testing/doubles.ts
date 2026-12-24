// R2 and D1 in memory, with the same conditional writes and transactions. The probes in
// `probes.ts` run against these and against the real ones in workerd, and must agree.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Clock, Context, Effect, Layer } from "effect";
import { type NewObject, ObjectStore, type Row, SqlStore, StorageError } from "../storage.ts";

/** One call to storage. `target` is the key, or the SQL of the first statement. */
export interface Call {
  readonly store: "objects" | "database";
  readonly operation: string;
  readonly target: string;
  readonly writes: boolean;
}

/** Wraps every call, to fail it, delay it or run something else around it. */
export type Intercept = <A>(
  call: Call,
  effect: Effect.Effect<A, StorageError>,
) => Effect.Effect<A, StorageError>;

interface Held {
  readonly object: NewObject;
  readonly etag: string;
  readonly uploadedAt: number;
}

/** Fresh storage. `objects` is the bucket itself, for a test to look at or to damage. */
export const makeStorage = (options: { intercept?: Intercept; pageSize?: number } = {}) => {
  const { pageSize = 1000 } = options;
  const held = new Map<string, Held>();
  const database = new DatabaseSync(":memory:");
  const migrations = new URL("../../../../infra/migrations/", import.meta.url);
  for (const file of readdirSync(migrations).sort()) {
    database.exec(readFileSync(new URL(file, migrations), "utf8"));
  }

  const call = <A>(call: Call, evaluate: (time: number) => A) => {
    // Yielding first lets another fiber in between two calls, as a network would.
    const effect = Effect.yieldNow.pipe(
      Effect.andThen(Clock.currentTimeMillis),
      Effect.flatMap((time) =>
        Effect.try({
          try: () => evaluate(time),
          catch: (cause) => new StorageError({ operation: call.operation, cause }),
        }),
      ),
    );
    return options.intercept ? options.intercept(call, effect) : effect;
  };
  const onObjects = <A>(
    operation: string,
    target: string,
    writes: boolean,
    evaluate: (time: number) => A,
  ) => call({ store: "objects", operation, target, writes }, evaluate);

  const put = (key: string, object: NewObject, uploadedAt: number) => {
    if (createHash("sha256").update(object.bytes).digest("hex") !== object.digest) {
      throw new Error("The SHA-256 checksum you specified did not match what we received.");
    }
    const etag = createHash("md5").update(object.bytes).digest("hex");
    held.set(key, { object: { ...object, bytes: object.bytes.slice() }, etag, uploadedAt });
    return true;
  };

  const objectStore = ObjectStore.of({
    get: (key) =>
      onObjects("get", key, false, () => {
        const found = held.get(key);
        return found && { bytes: found.object.bytes.slice(), etag: found.etag };
      }),
    head: (key) =>
      onObjects("head", key, false, () => {
        const found = held.get(key);
        return found && { key, bytes: found.object.bytes.length, digest: found.object.digest };
      }),
    create: (key, object) =>
      onObjects("create", key, true, (time) => !held.has(key) && put(key, object, time)),
    replace: (key, etag, object) =>
      onObjects(
        "replace",
        key,
        true,
        (time) => held.get(key)?.etag === etag && put(key, object, time),
      ),
    list: ({ prefix, delimiter, cursor }) =>
      onObjects("list", prefix, false, () => {
        const objects = [];
        const prefixes = new Set<string>();
        let last: string | undefined;
        for (const key of [...held.keys()].sort()) {
          if (!key.startsWith(prefix)) continue;
          const end = delimiter ? key.indexOf(delimiter, prefix.length) : -1;
          const entry = end < 0 ? key : key.slice(0, end + 1);
          if ((cursor !== undefined && entry <= cursor) || prefixes.has(entry)) continue;
          if (objects.length + prefixes.size === pageSize) {
            return { objects, prefixes: [...prefixes], cursor: last };
          }
          if (end < 0) objects.push({ key, uploadedAt: held.get(key)!.uploadedAt });
          else prefixes.add(entry);
          last = entry;
        }
        return { objects, prefixes: [...prefixes], cursor: undefined };
      }),
  });

  const sqlStore = SqlStore.of({
    batch: (statements) =>
      call(
        {
          store: "database",
          operation: "batch",
          target: statements[0]?.sql ?? "",
          writes: statements.some(({ sql }) => !/^\s*select/i.test(sql)),
        },
        () => {
          database.exec("begin immediate");
          try {
            const results = statements.map(({ sql, values }) =>
              database
                .prepare(sql)
                .all(...values)
                .map((row) => ({ ...row }) as Row),
            );
            database.exec("commit");
            return results;
          } catch (error) {
            database.exec("rollback");
            throw error;
          }
        },
      ),
  });

  const context = Context.make(ObjectStore, objectStore).pipe(Context.add(SqlStore, sqlStore));
  return { objects: held, database, layer: Layer.succeedContext(context) };
};

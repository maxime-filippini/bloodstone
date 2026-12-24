// What the run store needs from R2 and D1, and nothing else. `infra/src/run-storage.ts` binds the
// real ones and `testing/doubles.ts` stands in for them.
import { Context, type Effect, Schema } from "effect";

/** Storage did not answer. The write may or may not have happened, so the caller tries again. */
export class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

export interface StoredObject {
  readonly bytes: Uint8Array;
  readonly etag: string;
}

export interface ObjectInfo {
  readonly key: string;
  readonly bytes: number;
  /** SHA-256 in hexadecimal, which storage checked when it took the object. */
  readonly digest: string | undefined;
}

export interface NewObject {
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly mediaType: string;
}

export interface ListedObject {
  readonly key: string;
  readonly uploadedAt: number;
}

export interface ListedPage {
  readonly objects: ReadonlyArray<ListedObject>;
  /** With a delimiter, the distinct starts of the keys that contain it after the prefix. */
  readonly prefixes: ReadonlyArray<string>;
  readonly cursor: string | undefined;
}

/** Objects by key. Nothing here can overwrite unconditionally or delete. */
export class ObjectStore extends Context.Service<
  ObjectStore,
  {
    readonly get: (key: string) => Effect.Effect<StoredObject | undefined, StorageError>;
    readonly head: (key: string) => Effect.Effect<ObjectInfo | undefined, StorageError>;
    /** Writes only if the key is free. Returns whether it did. */
    readonly create: (key: string, object: NewObject) => Effect.Effect<boolean, StorageError>;
    /** Writes only if the object still has this ETag. Returns whether it did. */
    readonly replace: (
      key: string,
      etag: string,
      object: NewObject,
    ) => Effect.Effect<boolean, StorageError>;
    /** One page in key order. */
    readonly list: (options: {
      readonly prefix: string;
      readonly delimiter?: string;
      readonly cursor?: string | undefined;
    }) => Effect.Effect<ListedPage, StorageError>;
  }
>()("bloodstone/ObjectStore") {}

export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;

export interface Statement {
  readonly sql: string;
  readonly values: ReadonlyArray<SqlValue>;
}

export class SqlStore extends Context.Service<
  SqlStore,
  {
    /** Runs the statements in order as one transaction. Returns the rows of each. */
    readonly batch: (
      statements: ReadonlyArray<Statement>,
    ) => Effect.Effect<ReadonlyArray<ReadonlyArray<Row>>, StorageError>;
  }
>()("bloodstone/SqlStore") {}

export const sql = (text: string, ...values: ReadonlyArray<SqlValue>): Statement => ({
  sql: text,
  values,
});

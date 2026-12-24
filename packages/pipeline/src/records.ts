// Contracts as immutable objects. The first writer of a key decides what it holds.
import { fromJson, type ObjectRef, toJson } from "@bloodstone/contracts";
import { Clock, Effect, type Schema } from "effect";
import { InvalidRecord } from "./errors.ts";
import { ObjectStore } from "./storage.ts";

/** A contract without requirements, as all generated ones are. */
type Contract<A> = Schema.Codec<A, unknown>;

/** A record together with the object that holds it. */
export interface Stored<A> {
  readonly value: A;
  readonly ref: ObjectRef;
}

const json = "application/json";

export const digestOf = (bytes: Uint8Array): Effect.Effect<string> =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>)).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

export const digestOfText = (text: string) => digestOf(new TextEncoder().encode(text));

/** The time as contracts write it. */
export const now = Effect.map(Clock.currentTimeMillis, (time) => new Date(time).toISOString());

/** Dies if a caller's value breaks its contract, before any of it is stored. */
export const check = <A>(schema: Contract<A>, value: A) =>
  Effect.asVoid(Effect.orDie(toJson(schema)(value)));

/** The record as an object to store. A value of ours that breaks its own contract is a defect. */
export const encodeRecord = <A>(schema: Contract<A>, value: A) =>
  Effect.gen(function* () {
    const bytes = new TextEncoder().encode(yield* Effect.orDie(toJson(schema)(value)));
    return { bytes, digest: yield* digestOf(bytes), mediaType: json };
  });

export const readRecord = <A>(schema: Contract<A>, key: string) =>
  Effect.gen(function* () {
    const objects = yield* ObjectStore;
    const object = yield* objects.get(key);
    if (object === undefined) return undefined;
    const value = yield* fromJson(schema)(new TextDecoder().decode(object.bytes)).pipe(
      Effect.mapError((error) => new InvalidRecord({ key, problem: error.message })),
    );
    const ref = { key, digest: yield* digestOf(object.bytes), bytes: object.bytes.length };
    return { value, ref, etag: object.etag };
  });

/** Writes the record unless its key is taken, and returns what the key holds either way. */
export const commitRecord = <A>(schema: Contract<A>, key: string, value: A) =>
  Effect.gen(function* () {
    const objects = yield* ObjectStore;
    const object = yield* encodeRecord(schema, value);
    if (yield* objects.create(key, object)) {
      const ref = { key, digest: object.digest, bytes: object.bytes.length };
      return { value, ref } satisfies Stored<A>;
    }
    const existing = yield* readRecord(schema, key);
    // Nothing in the service deletes a record.
    return existing ?? (yield* Effect.die(new Error(`${key} vanished`)));
  });

/** Reads an object and checks that it still is what the reference says. */
export const readObject = (ref: ObjectRef) =>
  Effect.gen(function* () {
    const objects = yield* ObjectStore;
    const object = yield* objects.get(ref.key);
    if (object === undefined) {
      return yield* new InvalidRecord({ key: ref.key, problem: "missing" });
    }
    if ((yield* digestOf(object.bytes)) !== ref.digest) {
      return yield* new InvalidRecord({ key: ref.key, problem: "wrong checksum" });
    }
    return object.bytes;
  });

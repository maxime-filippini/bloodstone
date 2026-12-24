import { Schema } from "effect";

// Blood refuses an unknown key. Effect drops one unless told otherwise, on each call.
const options = { onExcessProperty: "error" } as const;

/** Reads the JSON text of a contract. Use this instead of a bare decoder, which drops unknown keys. */
export const fromJson = <S extends Schema.Constraint>(schema: S) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema), options);

/** Writes a contract as JSON text, after checking it. */
export const toJson = <S extends Schema.Constraint>(schema: S) =>
  Schema.encodeEffect(Schema.fromJsonString(schema), options);

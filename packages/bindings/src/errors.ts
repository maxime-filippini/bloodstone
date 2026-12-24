import { Schema } from "effect";

/** The module is not the one the signatures were generated from, or it cannot start. */
export class EngineMismatch extends Schema.TaggedError<EngineMismatch>()("EngineMismatch", {
  problem: Schema.String,
}) {}

/** A number that its parameter cannot hold. Nothing was called. */
export class InvalidArgument extends Schema.TaggedError<InvalidArgument>()("InvalidArgument", {
  export: Schema.String,
  parameter: Schema.String,
  expected: Schema.String,
}) {}

/** The inputs or the outputs of a call exceed their limit. An input that does was never copied. */
export class TooLarge extends Schema.TaggedError<TooLarge>()("TooLarge", {
  export: Schema.String,
  side: Schema.Literals(["input", "output"]),
  bytes: Schema.Number,
  limit: Schema.Number,
}) {}

/** The engine had no memory left for the buffers of a call. */
export class EngineOutOfMemory extends Schema.TaggedError<EngineOutOfMemory>()(
  "EngineOutOfMemory",
  { export: Schema.String },
) {}

/** The export returned a status other than 0. Its documentation in Blood lists them. */
export class EngineRefused extends Schema.TaggedError<EngineRefused>()("EngineRefused", {
  export: Schema.String,
  status: Schema.Number,
}) {}

/**
 * The engine stopped on a defect, and its instance was discarded. A job that fails this way reports
 * the `engine_trap` error of the contracts, which has no fields.
 */
export class EngineTrap extends Schema.TaggedError<EngineTrap>()("EngineTrap", {
  export: Schema.String,
  /** The kind of trap, by Blood's numbering: 1 for an integer overflow, 4 for a bad index. */
  code: Schema.optional(Schema.Number),
  cause: Schema.Defect(),
}) {}

export type CallError =
  | EngineMismatch
  | InvalidArgument
  | TooLarge
  | EngineOutOfMemory
  | EngineRefused
  | EngineTrap;

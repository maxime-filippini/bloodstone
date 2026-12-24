// Every failure is a value of a schema, so a Workflow step can carry it across a restart.
import { Failure } from "@bloodstone/contracts";
import { Schema } from "effect";

/** A stored record is damaged, or has a version this code does not know. */
export class InvalidRecord extends Schema.TaggedError<InvalidRecord>()("InvalidRecord", {
  key: Schema.String,
  problem: Schema.String,
}) {}

export class RunNotFound extends Schema.TaggedError<RunNotFound>()("RunNotFound", {
  run: Schema.String,
}) {}

/** The run has ended, or was never planned, so it takes no more work. */
export class RunClosed extends Schema.TaggedError<RunClosed>()("RunClosed", {
  run: Schema.String,
}) {}

/** The caller used one idempotency key for two different requests. */
export class RequestConflict extends Schema.TaggedError<RequestConflict>()("RequestConflict", {
  run: Schema.String,
}) {}

export class PlanRejected extends Schema.TaggedError<PlanRejected>()("PlanRejected", {
  problems: Schema.Array(Schema.String),
}) {}

/** This build of the engine is not the one the plan names. */
export class EngineMismatch extends Schema.TaggedError<EngineMismatch>()("EngineMismatch", {
  planned: Schema.String,
  actual: Schema.String,
}) {}

/** The step was started with other inputs. */
export class StepConflict extends Schema.TaggedError<StepConflict>()("StepConflict", {
  step: Schema.String,
  subject: Schema.String,
}) {}

/** What the work of a step fails with. Building one with anything but a short code throws. */
export class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", {
  ...Failure.fields,
}) {}

/** Something the plan asks for is missing or wrong, so nothing was published. */
export class NotPublishable extends Schema.TaggedError<NotPublishable>()("NotPublishable", {
  run: Schema.String,
  problems: Schema.Array(Schema.String),
}) {}

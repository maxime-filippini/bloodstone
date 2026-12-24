import { Schema } from "effect";
import { HttpApiMiddleware } from "effect/http-api";

/** No valid identity. */
export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()(
  "Unauthenticated",
  {},
  { httpApiStatus: 401 },
) {}

/** A valid identity without a role, or with one that is too weak. */
export class Forbidden extends Schema.TaggedError<Forbidden>()(
  "Forbidden",
  {},
  { httpApiStatus: 403 },
) {}

/** The request does not have the declared shape. `fields` says where, never what was sent. */
export class InvalidRequest extends Schema.TaggedError<InvalidRequest>()(
  "InvalidRequest",
  { fields: Schema.Array(Schema.String) },
  { httpApiStatus: 400 },
) {}

export class RequestTooLarge extends Schema.TaggedError<RequestTooLarge>()(
  "RequestTooLarge",
  { limit_bytes: Schema.Int },
  { httpApiStatus: 413 },
) {}

/** A fault that may pass. Sending the same request again is safe. */
export class Unavailable extends Schema.TaggedError<Unavailable>()(
  "Unavailable",
  {},
  { httpApiStatus: 503 },
) {}

/** Declares the errors that every endpoint can answer with. The Worker implements it. */
export class Boundary extends HttpApiMiddleware.Service<Boundary>()("bloodstone/Boundary", {
  error: [Unauthenticated, Forbidden, InvalidRequest, RequestTooLarge, Unavailable],
}) {}

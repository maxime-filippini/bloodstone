// Who sent a request, proven from the token Cloudflare Access adds to it. The Worker checks the
// token itself, so a request that reaches it without passing Access is still refused.
import { Effect, Schema } from "effect";
import { createRemoteJWKSet, jwtVerify } from "jose";

/** `admin` may do everything `reader` may, and may change state. */
export type Role = "reader" | "admin";

export const AccessSettings = Schema.Struct({
  /** The team's Access origin, which signs the tokens and publishes the keys. */
  issuer: Schema.String,
  /** The audience tag of this stage's Access application. */
  audience: Schema.NonEmptyString,
  adminEmails: Schema.NonEmptyArray(Schema.NonEmptyString),
  /** Client IDs of this stage's service tokens. */
  adminClientId: Schema.NonEmptyString,
  readerClientId: Schema.NonEmptyString,
});
export type AccessSettings = typeof AccessSettings.Type;

/** No valid token. */
export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()("Unauthenticated", {}) {}

/** A valid token whose identity has no role, or a role that is too weak. */
export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {}) {}

export const tokenHeader = "cf-access-jwt-assertion";

/** Splits the comma-separated address list a stage is configured with. */
export const parseEmails = (list: string): ReadonlyArray<string> =>
  list
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email !== "");

/** Access puts the address in `email` for a person and the client ID in `common_name` for a token. */
const roleOf = (
  settings: AccessSettings,
  { email, common_name: clientId }: Record<string, unknown>,
): Role | undefined => {
  if (typeof email === "string") {
    return settings.adminEmails.includes(email.toLowerCase()) ? "admin" : undefined;
  }
  if (clientId === settings.adminClientId) return "admin";
  if (clientId === settings.readerClientId) return "reader";
  return undefined;
};

/** Builds the check once per isolate, so the signing keys are fetched rarely. */
export const makeAuthenticate = (settings: AccessSettings) => {
  const keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", settings.issuer));
  return Effect.fn("authenticate")(function* (token: string | undefined) {
    if (token === undefined) return yield* new Unauthenticated();
    // Unreachable keys refuse the request like a bad token does.
    const { payload } = yield* Effect.tryPromise({
      try: () =>
        jwtVerify(token, keys, {
          algorithms: ["RS256"],
          issuer: settings.issuer,
          audience: settings.audience,
          requiredClaims: ["exp"],
        }),
      catch: () => new Unauthenticated(),
    });
    const role = roleOf(settings, payload);
    return role ?? (yield* new Forbidden());
  });
};

export const allows = (actual: Role, required: Role): boolean =>
  actual === "admin" || actual === required;

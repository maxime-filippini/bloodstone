// What stands before and after every handler: the caller's role, and a safe answer to any error.
import { Forbidden } from "@bloodstone/api";
import { Cause, Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { allows, tokenHeader, type Role } from "./access.ts";
import { matchRoute } from "./routes.ts";

export type MatchedRoute = NonNullable<ReturnType<typeof matchRoute>>;

export const refuse = (status: number, tag: string) =>
  HttpServerResponse.jsonUnsafe({ _tag: tag }, { status });

/** An error's name and where it was thrown. Its message can quote a holding or a request. */
const describe = (cause: Cause.Cause<unknown>) =>
  Cause.prettyErrors(cause).map((error) => {
    const frames = (error.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line));
    return [error.name, ...frames].join("\n");
  });

/** Calls `handle` only for a listed route and a caller with the role it needs. */
export const gate = <E1, R1, E2, R2>(
  authenticate: (token: string | undefined) => Effect.Effect<Role, E1, R1>,
  handle: (
    route: MatchedRoute,
    role: Role,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E2, R2>,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const role = yield* authenticate(request.headers[tokenHeader]);
    const { pathname } = new URL(request.url, "http://worker");
    const route = matchRoute(request.method, pathname);
    if (route === undefined) return refuse(404, "NotFound");
    if (!allows(role, route.role)) return yield* new Forbidden();
    return yield* handle(route, role);
  }).pipe(
    Effect.catchCause((cause) => {
      const error = Cause.squash(cause);
      const tag = typeof error === "object" && error !== null && "_tag" in error ? error._tag : "";
      if (tag === "Unauthenticated") return Effect.succeed(refuse(401, tag));
      if (tag === "Forbidden") return Effect.succeed(refuse(403, tag));
      return Effect.as(
        Effect.logError("Request failed", ...describe(cause)),
        refuse(500, "Internal"),
      );
    }),
  );

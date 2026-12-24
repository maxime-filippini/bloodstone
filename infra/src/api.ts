// Answers the endpoints that packages/api declares. The gate has already checked the caller.
import {
  BloodstoneApi,
  Boundary,
  InvalidRequest,
  RequestTooLarge,
  Unavailable,
} from "@bloodstone/api";
import { Catalog, CatalogUnavailable } from "@bloodstone/catalog";
import { ByteSize, Effect, Layer, SchemaIssue } from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
  type HttpServerError,
} from "effect/http";
import { HttpApiBuilder, HttpApiMiddleware, type HttpApiError } from "effect/http-api";
import { refuse } from "./gate.ts";

/** D1 takes at most 2 MB of text in one parameter, and a registration travels as one. */
const maxBodyBytes = 1024 * 1024;
const maxReportedFields = 20;

const answer = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, CatalogUnavailable> | Unavailable, R> =>
  effect.pipe(
    Effect.tapError((error) =>
      error instanceof CatalogUnavailable
        ? Effect.logError("Catalog unavailable", error.reason)
        : Effect.void,
    ),
    Effect.mapError((error) =>
      error instanceof CatalogUnavailable
        ? new Unavailable()
        : (error as Exclude<E, CatalogUnavailable>),
    ),
  );

const catalogHandlers = HttpApiBuilder.group(
  BloodstoneApi,
  "catalog",
  Effect.fnUntraced(function* (handlers) {
    const catalog = yield* Catalog;
    return handlers.handleAll({
      registerProvider: ({ payload }) =>
        answer(catalog.register({ _tag: "provider", provider: payload })),
      listProviders: () => answer(catalog.providers),
      registerMarket: ({ payload }) =>
        answer(catalog.register({ _tag: "market", market: payload })),
      listMarkets: () => answer(catalog.markets),
      registerRoute: ({ payload }) => answer(catalog.register({ _tag: "route", route: payload })),
      listRoutes: () => answer(catalog.routes),
      registerAssets: ({ payload }) =>
        answer(catalog.register({ _tag: "assets", assets: payload.assets })),
      listAssets: () => answer(catalog.assets),
      registerPortfolio: ({ payload }) =>
        answer(catalog.register({ _tag: "portfolio", portfolio: payload })),
      listPortfolios: () => answer(catalog.portfolios),
      readPortfolio: ({ params }) => answer(catalog.portfolio(params.id)),
    });
  }),
);

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/** Where a request breaks its schema. The formatter's messages quote the request, so they stay out. */
const invalidFields = ({ cause }: HttpApiError.HttpApiSchemaError) => {
  const fields = formatIssues(cause.issue).issues.map(({ path }) =>
    (path ?? []).map((step) => String(typeof step === "object" ? step.key : step)).join("."),
  );
  return [...new Set(fields)].slice(0, maxReportedFields);
};

const boundary = HttpApiMiddleware.layerSchemaErrorTransform(Boundary, (error) =>
  // A response that breaks its schema is a fault of the service, not a bad request.
  error.kind === "Body" || error.kind === "ResponseHeaders"
    ? Effect.fail(error)
    : Effect.fail(new InvalidRequest({ fields: invalidFields(error) })),
);

/** Builds the handler of every endpoint once. It needs the catalog. */
export const makeApi = HttpApiBuilder.layer(BloodstoneApi).pipe(
  Layer.provide(catalogHandlers),
  Layer.provide(boundary),
  Layer.provide(HttpServer.layerServices),
  HttpRouter.toHttpEffect,
  Effect.map((handler) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      // Reads the body under its limit. The endpoint then finds it already read.
      yield* request.text;
      const response = yield* handler;
      // Effect answers this one in plain text.
      return response.status === 415 ? refuse(415, "UnsupportedMediaType") : response;
    }).pipe(
      Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(maxBodyBytes)),
      Effect.catchTag("HttpServerError", ({ reason }: HttpServerError.HttpServerError) => {
        if (reason._tag === "RouteNotFound") return Effect.succeed(refuse(404, "NotFound"));
        if (reason._tag === "RequestParseError" && reason.reason === "BodyTooLarge") {
          const error = new RequestTooLarge({ limit_bytes: maxBodyBytes });
          return Effect.succeed(
            HttpServerResponse.jsonUnsafe({ ...error, _tag: error._tag }, { status: 413 }),
          );
        }
        return Effect.succeed(refuse(400, "InvalidRequest"));
      }),
    ),
  ),
);

// The API behind its gate, with the catalog's double instead of D1.
import { BloodstoneApi } from "@bloodstone/api";
import {
  Catalog,
  CatalogUnavailable,
  makeMemory,
  makeSql,
  syntheticUniverse,
  type Registration,
} from "@bloodstone/catalog";
import { Effect, Logger } from "effect";
import { HttpEffect } from "effect/http";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { makeAuthenticate, tokenHeader } from "../src/access.ts";
import { makeApi } from "../src/api.ts";
import { gate } from "../src/gate.ts";
import { matchRoute, routes } from "../src/routes.ts";
import { audience, startFakeAccess, type FakeAccess } from "./fake-access.ts";

let access: FakeAccess;
let tokens: Record<"admin" | "reader" | "stranger", string>;

beforeAll(async () => {
  access = await startFakeAccess();
  tokens = {
    admin: await access.sign({ common_name: "admin.access" }),
    reader: await access.sign({ common_name: "reader.access" }),
    stranger: await access.sign({ email: "someone@example.com" }),
  };
});
afterAll(() => access.close());

/** Serves the API over one catalog, and keeps what it logs. */
const serve = async (catalog: Catalog["Service"] = makeMemory()) => {
  const logs: Array<string> = [];
  const authenticate = makeAuthenticate({
    issuer: access.issuer,
    audience,
    adminEmails: ["operator@example.com"],
    adminClientId: "admin.access",
    readerClientId: "reader.access",
  });
  const api = await Effect.runPromise(
    makeApi.pipe(Effect.provideService(Catalog, catalog), Effect.scoped),
  );
  const handler = HttpEffect.toWebHandler(
    gate(authenticate, () => api).pipe(
      Effect.provide(
        Logger.layer([Logger.make(({ message }) => void logs.push(JSON.stringify(message)))]),
      ),
    ),
  );
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    as: keyof typeof tokens | "nobody" = "admin",
    contentType = "application/json",
  ) => {
    const response = await handler(
      new Request(`http://worker${path}`, {
        method,
        headers: {
          ...(as === "nobody" ? {} : { [tokenHeader]: tokens[as] }),
          ...(body === undefined ? {} : { "content-type": contentType }),
        },
        ...(body === undefined
          ? {}
          : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      }),
    );
    return { status: response.status, body: JSON.parse(await response.text()) as unknown };
  };
  return { call, catalog, logs };
};

const provider = { id: "one", name: "One" };
const market = {
  id: "NORTH",
  name: "North",
  kind: "exchange",
  covered_from: "2024-01-01",
  covered_to: "2024-12-31",
  closures: ["2024-03-07"],
};
const asset = {
  id: "BETA",
  name: "Beta",
  market: "NORTH",
  currency: "USD",
  symbols: [{ provider: "one", symbol: "BETA.N" }],
  routes: [],
};
const holding = { _tag: "security", asset: "BETA", quantity: "9007199254740993" };
const cash = { _tag: "cash", currency: "EUR", amount: "-12345678901234567890.10" };
const portfolio = {
  id: "week",
  name: "Week",
  base_currency: "USD",
  status: "active",
  snapshots: [{ date: "2024-03-04", holdings: [holding, cash] }],
};
const writes = [
  ["/providers", provider],
  ["/routes", { dataset: "prices", provider: "one" }],
  ["/markets", market],
  ["/assets", { assets: [asset] }],
  ["/portfolios", portfolio],
] as const;
const reads = ["/providers", "/routes", "/markets", "/assets", "/portfolios", "/portfolios/week"];

test("an admin registers each kind of record, reads it back and repeats it safely", async () => {
  const { call, logs } = await serve();
  for (const [index, [path, body]] of writes.entries()) {
    expect(await call("POST", path, body)).toEqual({
      status: 200,
      body: { revision: index + 1, changed: true },
    });
  }
  for (const [path, body] of writes) {
    expect(await call("POST", path, body)).toEqual({
      status: 200,
      body: { revision: 5, changed: false },
    });
  }
  const bodies = await Promise.all(reads.map(async (path) => (await call("GET", path)).body));
  expect(bodies).toEqual([
    { revision: 5, providers: [provider] },
    { revision: 5, routes: [{ dataset: "prices", provider: "one" }] },
    { revision: 5, markets: [market] },
    { revision: 5, assets: [asset] },
    {
      revision: 5,
      portfolios: [
        {
          id: "week",
          name: "Week",
          base_currency: "USD",
          status: "active",
          snapshot_count: 1,
          first_snapshot: "2024-03-04",
          last_snapshot: "2024-03-04",
        },
      ],
    },
    { revision: 5, portfolio },
  ]);
  expect(logs).toEqual([]);
});

test("nobody but an admin reaches the catalog, whatever they send", async () => {
  const { call, catalog } = await serve();
  for (const [as, status, tag] of [
    ["nobody", 401, "Unauthenticated"],
    ["stranger", 403, "Forbidden"],
    ["reader", 403, "Forbidden"],
  ] as const) {
    const refused = { status, body: { _tag: tag } };
    for (const [path, body] of writes) {
      expect(await call("POST", path, body, as), `${as}: POST ${path}`).toEqual(refused);
      expect(await call("POST", path, "not JSON", as), `${as}: POST ${path}`).toEqual(refused);
    }
    for (const path of reads) {
      expect(await call("GET", path, undefined, as), `${as}: GET ${path}`).toEqual(refused);
    }
  }
  expect(await Effect.runPromise(catalog.providers)).toEqual({ revision: 0, providers: [] });
});

test("every endpoint of the API is one route, and every write needs an admin", () => {
  const endpoints = Object.values(BloodstoneApi.groups).flatMap((group) =>
    Object.values(group.endpoints),
  );
  expect(routes.filter(({ name }) => name === "api")).toHaveLength(endpoints.length);
  for (const { method, path } of endpoints) {
    const sample = path.replaceAll(/:\w+/g, "sample");
    const matches = routes.filter((route) => route.method === method && route.path.test(sample));
    // With two matches, the role checked could belong to another endpoint than the one that runs.
    expect(matches, `${method} ${path}`).toHaveLength(1);
  }
  for (const { method, path, role } of routes) {
    if (method !== "GET") expect(role, `${method} ${path}`).toBe("admin");
  }
});

test.each([
  ["DELETE", "/assets"],
  ["GET", "/assets/"],
  ["GET", "/assets/BETA"],
  ["GET", "/portfolios/week/snapshots"],
  ["GET", "/openapi.json"],
])("%s %s does not exist", async (method, path) => {
  expect(matchRoute(method, path)).toBeUndefined();
  const { call } = await serve();
  expect(await call(method, path)).toEqual({ status: 404, body: { _tag: "NotFound" } });
});

test("a refusal has its status and reason, and changes nothing", async () => {
  const { call, catalog, logs } = await serve();
  for (const [path, body] of writes) await call("POST", path, body);

  const other = { ...asset, id: "GAMMA" };
  expect(await call("POST", "/assets", { assets: [other] })).toEqual({
    status: 409,
    body: { _tag: "symbol_taken", provider: "one", symbol: "BETA.N", asset: "BETA" },
  });
  const twice = { date: "2024-03-05", holdings: [holding, holding] };
  expect(await call("POST", "/portfolios", { ...portfolio, snapshots: [twice] })).toEqual({
    status: 422,
    body: { _tag: "duplicate_holding", date: "2024-03-05", asset: "BETA" },
  });
  const changed = { date: "2024-03-04", holdings: [] };
  expect(await call("POST", "/portfolios", { ...portfolio, snapshots: [changed] })).toEqual({
    status: 409,
    body: { _tag: "snapshot_exists", portfolio: "week", date: "2024-03-04" },
  });
  expect(await call("GET", "/portfolios/month")).toEqual({
    status: 404,
    body: { _tag: "portfolio_not_found", portfolio: "month" },
  });
  expect((await Effect.runPromise(catalog.assets)).revision).toBe(writes.length);
  expect(logs).toEqual([]);
});

const withHolding = (each: unknown) => ({
  ...portfolio,
  snapshots: [{ date: "2024-03-05", holdings: [each] }],
});
test.each<[string, string, unknown, string]>([
  ["a number for a quantity", "/portfolios", withHolding({ ...holding, quantity: 10 }), "quantity"],
  [
    "a fraction of a share",
    "/portfolios",
    withHolding({ ...holding, quantity: "1.5" }),
    "quantity",
  ],
  [
    "a quantity past 64 bits",
    "/portfolios",
    withHolding({ ...holding, quantity: "9223372036854775808" }),
    "quantity",
  ],
  ["an amount with an exponent", "/portfolios", withHolding({ ...cash, amount: "1e3" }), "amount"],
  ["a lowercase currency", "/portfolios", withHolding({ ...cash, currency: "eur" }), "currency"],
  [
    "a date that does not exist",
    "/portfolios",
    { ...portfolio, snapshots: [{ date: "2023-02-29", holdings: [] }] },
    "snapshots.0.date",
  ],
  [
    "a date with a time",
    "/markets",
    { ...market, covered_from: "2024-01-01T00:00:00Z" },
    "covered_from",
  ],
  ["an unknown field", "/providers", { ...provider, secret: "987654" }, "secret"],
  ["a missing field", "/providers", { id: "one" }, "name"],
  ["an ID that is a path", "/providers", { ...provider, id: "../one" }, "id"],
  ["text that is not JSON", "/providers", '{"id": "987654', ""],
])("%s is refused without repeating it", async (_, path, body, field) => {
  const { call, logs } = await serve();
  const { status, body: answer } = await call("POST", path, body);
  expect(status).toBe(400);
  expect(answer).toMatchObject({ _tag: "InvalidRequest" });
  const { fields } = answer as { fields: ReadonlyArray<string> };
  expect(
    fields.some((each) => each.endsWith(field)),
    fields.join(),
  ).toBe(true);
  expect(JSON.stringify(answer)).not.toMatch(/987654|1\.5|1e3|\.\.\/|9223372036854775808/);
  expect(logs).toEqual([]);
});

test("an ID in a path is checked like any other", async () => {
  const { call } = await serve();
  const invalid = { status: 400, body: { _tag: "InvalidRequest", fields: ["id"] } };
  expect(await call("GET", "/portfolios/%2e%2e%2fone")).toEqual(invalid);
  expect(await call("GET", `/portfolios/${"x".repeat(65)}`)).toEqual(invalid);
  expect([400, 404]).toContain((await call("GET", "/portfolios/%zz")).status);
  expect([400, 404]).toContain((await call("GET", `/portfolios/${"x".repeat(500)}`)).status);
});

test("a body that is not declared as JSON is refused", async () => {
  const { call } = await serve();
  expect(await call("POST", "/providers", provider, "admin", "text/plain")).toEqual({
    status: 415,
    body: { _tag: "UnsupportedMediaType" },
  });
});

test("a body past the limit is refused", async () => {
  const { call, logs } = await serve();
  expect(await call("POST", "/providers", { ...provider, name: "x".repeat(1024 * 1024) })).toEqual({
    status: 413,
    body: { _tag: "RequestTooLarge", limit_bytes: 1024 * 1024 },
  });
  expect(logs).toEqual([]);
});

test("a fault is logged by name, without the holdings that were sent", async () => {
  const memory = makeMemory();
  const unavailable = await serve({
    ...memory,
    register: () => Effect.fail(new CatalogUnavailable({ reason: "SQLITE_BUSY" })),
  });
  expect(await unavailable.call("POST", "/portfolios", portfolio)).toEqual({
    status: 503,
    body: { _tag: "Unavailable" },
  });
  expect(unavailable.logs).toEqual(['["Catalog unavailable","SQLITE_BUSY"]']);

  const broken = await serve({
    ...memory,
    register: (registration) => Effect.die(new Error(`broken by ${JSON.stringify(registration)}`)),
    // An answer that breaks its contract.
    portfolio: () =>
      Effect.succeed({
        revision: 1,
        portfolio: withHolding({ ...cash, amount: "987654321,5" }) as never,
      }),
  });
  const failed = { status: 500, body: { _tag: "Internal" } };
  expect(await broken.call("POST", "/portfolios", portfolio)).toEqual(failed);
  expect(await broken.call("GET", "/portfolios/week")).toEqual(failed);
  expect(broken.logs).toHaveLength(2);
  expect(broken.logs[0]).toContain("Request failed");
  expect(broken.logs.join()).not.toMatch(/9007199254740993|12345678901234567890|987654321/);
});

test("a stored row that breaks its contract is a fault that does not quote the row", async () => {
  const row = { id: "one", name: "", note: 987654 };
  const { call, logs } = await serve(makeSql(() => Effect.succeed([[{ revision: 1 }], [row]])));
  expect((await call("GET", "/providers")).status).toBe(500);
  expect(logs).toHaveLength(1);
  expect(logs[0]).not.toContain("987654");
});

test("the largest synthetic registration fits in a request", () => {
  const size = (registration: Registration) => JSON.stringify(registration).length;
  expect(Math.max(...syntheticUniverse().map(size))).toBeLessThan(1024 * 1024);
});

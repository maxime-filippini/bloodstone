import { fileURLToPath } from "node:url";
import { CatalogConflict, type CatalogPortfolio } from "@bloodstone/contracts";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { rolldown } from "rolldown";
import { expect, test } from "vite-plus/test";
import { makeClient } from "../src/index.ts";

const portfolio: CatalogPortfolio = {
  id: "week",
  name: "Week",
  base_currency: "USD",
  status: "active",
  snapshots: [
    {
      date: "2024-03-04",
      holdings: [{ _tag: "cash", currency: "EUR", amount: "-12345678901234567890.10" }],
    },
  ],
};

/** A client whose every request gets this answer, and the requests it sent. */
const answering = async (status: number, body: unknown) => {
  const sent: Array<string> = [];
  const http = HttpClient.make((request, url) => {
    sent.push(`${request.method} ${url.href}`);
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body, { status })));
  });
  const client = await Effect.runPromise(
    makeClient("https://bloodstone.test").pipe(Effect.provideService(HttpClient.HttpClient, http)),
  );
  return { client, sent };
};

test("the client reads a typed answer without rounding", async () => {
  const { client, sent } = await answering(200, { revision: 3, portfolio });
  const history = await Effect.runPromise(client.catalog.readPortfolio({ params: { id: "week" } }));
  expect(history).toEqual({ revision: 3, portfolio });
  expect(sent).toEqual(["GET https://bloodstone.test/portfolios/week"]);
});

test.each([
  [401, { _tag: "Unauthenticated" }],
  [403, { _tag: "Forbidden" }],
  [400, { _tag: "InvalidRequest", fields: ["id"] }],
  [413, { _tag: "RequestTooLarge", limit_bytes: 1048576 }],
  [503, { _tag: "Unavailable" }],
  [409, { _tag: "snapshot_exists", portfolio: "week", date: "2024-03-04" }],
  [422, { _tag: "unknown_asset", asset: "GAMMA" }],
])("the client turns a %s into its typed error", async (status, body) => {
  const { client } = await answering(status, body);
  const error = await Effect.runPromise(
    Effect.flip(client.catalog.registerPortfolio({ payload: portfolio })),
  );
  expect(error).toMatchObject(body);
});

test("the client refuses to send a record that breaks its contract", async () => {
  const { client, sent } = await answering(200, { revision: 1, changed: true });
  const payload = { ...portfolio, base_currency: "usd" };
  await Effect.runPromise(Effect.flip(client.catalog.registerPortfolio({ payload })));
  expect(sent).toEqual([]);
});

test("a conflict is one of the generated contracts", () => {
  expect(Object.keys(CatalogConflict.cases)).toContain("snapshot_exists");
});

test("the package loads in a browser, without a platform or a credential", async () => {
  const bundle = await rolldown({
    input: fileURLToPath(new URL("../src/index.ts", import.meta.url)),
    platform: "browser",
  });
  const { output } = await bundle.generate({ format: "esm" });
  const [chunk] = output;
  expect(output).toHaveLength(1);
  expect(chunk.imports).toEqual([]);
  const allowed =
    /[\\/]packages[\\/](?:api|contracts)[\\/]src[\\/]|[\\/]node_modules[\\/]effect[\\/]/;
  const outside = chunk.moduleIds.filter((id) => !id.startsWith("\0") && !allowed.test(id));
  expect(outside).toEqual([]);
  // A failed match prints the whole bundle, so ask for a boolean.
  expect(/from ["']node:|cf-access|ACCESS_/.test(chunk.code)).toBe(false);
});

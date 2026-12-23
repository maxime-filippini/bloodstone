import { Effect } from "effect";
import { UnsecuredJWT } from "jose";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { allows, makeAuthenticate } from "../src/access.ts";
import { audience, startFakeAccess, type FakeAccess } from "./fake-access.ts";

let access: FakeAccess;
let authenticate: ReturnType<typeof makeAuthenticate>;

beforeAll(async () => {
  access = await startFakeAccess();
  authenticate = makeAuthenticate({
    issuer: access.issuer,
    audience,
    adminEmails: ["operator@example.com"],
    adminClientId: "admin.access",
    readerClientId: "reader.access",
  });
});
afterAll(() => access.close());

/** The role a token gets, or the tag of its refusal. */
const outcome = (token: string | undefined) =>
  Effect.runPromise(authenticate(token).pipe(Effect.catch((error) => Effect.succeed(error._tag))));

test.each([
  ["an operator", { email: "Operator@example.com" }, "admin"],
  ["the admin service token", { common_name: "admin.access", sub: "" }, "admin"],
  ["the reader service token", { common_name: "reader.access", sub: "" }, "reader"],
  ["another person", { email: "someone@example.com" }, "Forbidden"],
  ["another service token", { common_name: "other.access" }, "Forbidden"],
  [
    "a person who also names a token",
    { email: "x@example.com", common_name: "admin.access" },
    "Forbidden",
  ],
  ["nobody", {}, "Forbidden"],
])("%s", async (_, claims, expected) => {
  expect(await outcome(await access.sign(claims))).toBe(expected);
});

test("a token that does not prove an identity for this application is refused", async () => {
  const claims = { email: "operator@example.com" };
  const refused = [
    undefined,
    "",
    "not a token",
    await access.sign(claims, { audience: "production" }),
    await access.sign(claims, { issuer: "https://other.cloudflareaccess.com" }),
    await access.sign(claims, { expiresIn: "-1m" }),
    await access.sign(claims, { expiresIn: null }),
    await access.sign(claims, { forged: true }),
    new UnsecuredJWT(claims).setIssuer(access.issuer).setAudience(audience).encode(),
  ];
  for (const token of refused) expect(await outcome(token)).toBe("Unauthenticated");
});

test("tokens are refused while the signing keys are unreachable", async () => {
  const unreachable = makeAuthenticate({
    issuer: "http://127.0.0.1:1",
    audience,
    adminEmails: ["operator@example.com"],
    adminClientId: "admin.access",
    readerClientId: "reader.access",
  });
  const token = await access.sign({ email: "operator@example.com" });
  const error = await Effect.runPromise(Effect.flip(unreachable(token)));
  expect(error._tag).toBe("Unauthenticated");
});

test("only an admin passes an admin check", () => {
  expect(allows("reader", "admin")).toBe(false);
  expect(allows("admin", "admin")).toBe(true);
  expect(allows("admin", "reader")).toBe(true);
  expect(allows("reader", "reader")).toBe(true);
});

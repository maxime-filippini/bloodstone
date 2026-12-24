import { BloodstoneApi } from "@bloodstone/api";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import type { Role } from "./access.ts";

type Groups = typeof BloodstoneApi extends HttpApi.HttpApi<string, infer G> ? G : never;
type Endpoint<Group> = HttpApiGroup.Endpoints<Group>["identifier"];

/** The role that each endpoint of the API needs. One that is missing here does not compile. */
const apiRoles: {
  readonly [Id in HttpApiGroup.Identifier<Groups>]: {
    readonly [Name in Endpoint<HttpApiGroup.WithIdentifier<Groups, Id>>]: Role;
  };
} = {
  catalog: {
    registerProvider: "admin",
    listProviders: "admin",
    registerMarket: "admin",
    listMarkets: "admin",
    registerRoute: "admin",
    listRoutes: "admin",
    registerAssets: "admin",
    listAssets: "admin",
    registerPortfolio: "admin",
    listPortfolios: "admin",
    readPortfolio: "admin",
  },
};

export interface Route {
  /** Who answers: a handler of the Worker's own, or the API. */
  readonly name: "health" | "startProbe" | "readProbe" | "api";
  readonly method: string;
  readonly path: RegExp;
  readonly role: Role;
}

/** Every route and the role it needs. A path that is not listed does not exist. */
export const routes: ReadonlyArray<Route> = [
  { name: "health", method: "GET", path: /^\/health$/, role: "reader" },
  { name: "startProbe", method: "POST", path: /^\/probes$/, role: "admin" },
  { name: "readProbe", method: "GET", path: /^\/probes\/(?<id>[\w-]{1,100})$/, role: "reader" },
  ...Object.values(BloodstoneApi.groups).flatMap((group) =>
    Object.values(group.endpoints).map(({ identifier, method, path }): Route => ({
      name: "api",
      method,
      path: pattern(path),
      role: apiRoles[group.identifier][identifier],
    })),
  ),
];

/** Matches the paths of an endpoint such as `/portfolios/:id`. A parameter is one whole segment. */
function pattern(path: string): RegExp {
  const segments = path.split("/").map((segment) => {
    if (/^:\w+$/.test(segment)) return "[^/]+";
    if (/^[\w-]*$/.test(segment)) return segment;
    throw new Error(`The route table cannot read the path ${path}.`);
  });
  return new RegExp(`^${segments.join("/")}$`);
}

export const matchRoute = (method: string, pathname: string) => {
  for (const { name, method: expected, path, role } of routes) {
    const match = method === expected ? path.exec(pathname) : null;
    if (match) return { name, role, id: match.groups?.["id"] ?? "" };
  }
  return undefined;
};

import type { Role } from "./access.ts";

/** Every route and the role it needs. A path that is not listed does not exist. */
export const routes = [
  { name: "health", method: "GET", path: /^\/health$/, role: "reader" },
  { name: "startProbe", method: "POST", path: /^\/probes$/, role: "admin" },
  { name: "readProbe", method: "GET", path: /^\/probes\/(?<id>[\w-]{1,100})$/, role: "reader" },
] as const satisfies ReadonlyArray<{ name: string; method: string; path: RegExp; role: Role }>;

export const matchRoute = (method: string, pathname: string) => {
  for (const { name, method: expected, path, role } of routes) {
    const match = method === expected ? path.exec(pathname) : null;
    if (match) return { name, role, id: match.groups?.["id"] ?? "" };
  }
  return undefined;
};

// Checks the deployed staging stage from outside: who gets in, what the Worker can reach and one
// Workflow run. Prints check names and results only, never an address, identifier or credential.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

type Json = Record<string, any>;

const profile = "bloodstone-staging";
const alchemyHome = process.env["ALCHEMY_HOME"] ?? join(homedir(), ".alchemy");
const credentials: Json = JSON.parse(
  await readFile(join(alchemyHome, "profiles", profile, "cloudflare.json"), "utf8"),
).values;

// Only the state store has the service tokens' secrets. They stay in this process's memory.
const state: Record<string, Json> = JSON.parse(
  execFileSync(
    "alchemy",
    ["state", "read", "Bloodstone/staging", "--recursive", "--reveal", "--no-input"].concat(
      ["--profile", profile],
      ["--env-file", ".env.staging"],
    ),
    { cwd: import.meta.dirname, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ),
);
const attributes = (id: string): Json => {
  const resource = state[`Bloodstone/staging/${id}`];
  if (!resource) throw new Error(`Staging has no ${id}. Deploy it first.`);
  return resource["attr"];
};

const service = attributes("Service");
const bucket: string = attributes("Artifacts")["bucketName"];
const database: string = attributes("Database")["databaseId"];
const workflow: string = attributes("Probe")["workflowName"];

const credentialsOf = (id: string): Record<string, string> => ({
  "cf-access-client-id": attributes(id)["clientId"],
  "cf-access-client-secret": attributes(id)["clientSecret"]["__redacted__"],
});
const reader = credentialsOf("ReaderToken");
const admin = credentialsOf("AdminToken");

// Some edge servers answer this for a minute or so after the Worker is first deployed. The request
// reached neither Access nor the Worker, so repeating it is safe.
const notServedYet = "error code: 1042";
const deadline = Date.now() + 90_000;

const call = async (
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Json }> => {
  const response = await fetch(new URL(path, service["url"]), {
    method,
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  if (response.status === 404 && text.trim() === notServedYet && Date.now() < deadline) {
    await sleep(2_000);
    return call(method, path, headers);
  }
  const json = response.headers.get("content-type")?.includes("application/json");
  return { status: response.status, body: json ? JSON.parse(text) : {} };
};

const cloudflare = async (path: string): Promise<any> => {
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${credentials["accountId"]}${path}`,
    {
      headers: { authorization: `Bearer ${credentials["apiToken"]}` },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) throw new Error(`Cloudflare answered ${response.status}`);
  return ((await response.json()) as Json)["result"];
};

/** Access answers a request it does not admit itself, with a login redirect or a refusal. */
const blocked = ({ status }: { status: number }) => {
  if ([302, 401, 403].includes(status)) return true;
  throw new Error(`answered ${status}`);
};
const script = `/workers/scripts/${service["workerName"]}`;

const checks: Record<string, () => Promise<boolean>> = {
  "no credentials: refused": async () =>
    blocked(await call("GET", "/health")) && blocked(await call("POST", "/probes")),
  "wrong service token secret: refused": async () =>
    blocked(await call("GET", "/health", { ...reader, "cf-access-client-secret": "wrong" })),
  "forged Access assertion: refused": async () =>
    blocked(await call("GET", "/health", { "cf-access-jwt-assertion": "e30.e30.e30" })),
  "reader: reads health": async () => {
    const { status, body } = await call("GET", "/health", reader);
    if (status !== 200) throw new Error(`answered ${status}`);
    return body["stage"] === "staging" && body["role"] === "reader";
  },
  "reader: cannot start a probe": async () => {
    const { status, body } = await call("POST", "/probes", reader);
    if (status !== 403) throw new Error(`answered ${status}`);
    return body["error"] === "Forbidden";
  },
  "admin: probe writes and reads the bucket and queries the database": async () => {
    const started = await call("POST", "/probes", admin);
    if (started.status !== 202) throw new Error(`answered ${started.status}`);
    for (let attempt = 0; attempt < 40; attempt++) {
      const { body } = await call("GET", `/probes/${started.body["id"]}`, reader);
      if (body["status"] === "complete") {
        return body["output"]["stored"] === true && body["output"]["queried"] === true;
      }
      if (body["status"] === "errored" || body["status"] === "terminated") return false;
      await sleep(1_000);
    }
    return false;
  },
  "bindings: only this stage's bucket, database and Workflow": async () => {
    const { bindings } = (await cloudflare(`${script}/settings`)) as { bindings: Json[] };
    const reachable = bindings
      .filter(({ type }) => !["plain_text", "secret_text", "json"].includes(type))
      .map(
        (each) => `${each["type"]} ${each["bucket_name"] ?? each["id"] ?? each["workflow_name"]}`,
      );
    const expected = [`d1 ${database}`, `r2_bucket ${bucket}`, `workflow ${workflow}`];
    return JSON.stringify(reachable.sort()) === JSON.stringify(expected);
  },
  "secrets: provider token and operator addresses are bound as secrets": async () => {
    const { bindings } = (await cloudflare(`${script}/settings`)) as { bindings: Json[] };
    const secrets = bindings.filter(({ type }) => type === "secret_text").map(({ name }) => name);
    return secrets.includes("EODHD_API_TOKEN") && secrets.includes("ACCESS_ADMIN_EMAILS");
  },
  "bucket: no public address": async () => {
    const [managed, custom] = await Promise.all([
      cloudflare(`/r2/buckets/${bucket}/domains/managed`),
      cloudflare(`/r2/buckets/${bucket}/domains/custom`),
    ]);
    return managed.enabled === false && custom.domains.length === 0;
  },
  "cron and preview URLs: off": async () => {
    const [cron, subdomain] = await Promise.all([
      cloudflare(`${script}/schedules`),
      cloudflare(`${script}/subdomain`),
    ]);
    return cron.schedules.length === 0 && subdomain.previews_enabled === false;
  },
};

const results = await Promise.all(
  Object.entries(checks).map(async ([name, check]) => {
    const passed = await check().catch((error: unknown) => {
      console.error(`${name}: ${error instanceof Error ? error.message : "failed"}`);
      return false;
    });
    return { name, passed };
  }),
);
for (const { name, passed } of results) console.log(`${passed ? "pass" : "FAIL"}  ${name}`);
if (results.some(({ passed }) => !passed)) process.exitCode = 1;

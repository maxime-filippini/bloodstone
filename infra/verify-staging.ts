// Checks the deployed staging stage from outside: who gets in, what the Worker can reach and one
// Workflow run. Prints check names and results only, never an address, identifier or credential.
import { homedir } from "node:os";
import { join } from "node:path";
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Config, Console, Effect, FileSystem, Layer, Redacted, Schedule, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  type HttpMethod,
} from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** `reason` is printed, so it must not hold an address, identifier or credential. */
class CheckFailed extends Schema.TaggedError<CheckFailed>()("CheckFailed", {
  reason: Schema.String,
}) {}

/** An edge server that does not serve the Worker yet. */
class NotServedYet extends Schema.TaggedError<NotServedYet>()("NotServedYet", {}) {}

const profile = "bloodstone-staging";

const Credentials = Schema.Struct({
  values: Schema.Struct({
    accountId: Schema.String,
    apiToken: Schema.RedactedFromValue(Schema.String),
  }),
});

const readCredentials = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const home = yield* Config.String("ALCHEMY_HOME").pipe(
    Config.withDefault(join(homedir(), ".alchemy")),
  );
  const text = yield* files.readFileString(join(home, "profiles", profile, "cloudflare.json"));
  return (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Credentials))(text)).values;
}).pipe(
  Effect.mapError(() => new CheckFailed({ reason: `Could not read the ${profile} profile.` })),
);

const resource = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct({ attr: Schema.Struct(fields) });

const ServiceToken = resource({
  clientId: Schema.String,
  clientSecret: Schema.Struct({ __redacted__: Schema.RedactedFromValue(Schema.String) }),
});

const State = Schema.Struct({
  "Bloodstone/staging/Service": resource({ url: Schema.String, workerName: Schema.String }),
  "Bloodstone/staging/Artifacts": resource({ bucketName: Schema.String }),
  "Bloodstone/staging/Database": resource({ databaseId: Schema.String }),
  "Bloodstone/staging/Probe": resource({ workflowName: Schema.String }),
  "Bloodstone/staging/ReaderToken": ServiceToken,
  "Bloodstone/staging/AdminToken": ServiceToken,
});

/** Only the state store has the service tokens' secrets. They stay in this process's memory. */
const readState = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const text = yield* spawner.string(
    ChildProcess.make(
      "alchemy",
      ["state", "read", "Bloodstone/staging", "--recursive", "--reveal", "--no-input"].concat(
        ["--profile", profile],
        ["--env-file", ".env.staging"],
      ),
      { cwd: import.meta.dirname, stdin: "ignore", stderr: "ignore" },
    ),
  );
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(State))(text);
}).pipe(
  Effect.mapError(
    () => new CheckFailed({ reason: "Could not read staging's state. Deploy it first." }),
  ),
);

/** Decodes the body of a response with the expected status. */
const expectBody = <S extends Schema.Constraint>(status: number, schema: S) =>
  Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
    if (response.status !== status) {
      return yield* new CheckFailed({ reason: `answered ${response.status}` });
    }
    return yield* HttpClientResponse.schemaBodyJson(schema)(response);
  });

/** Access answers a request it does not admit itself, with a login redirect or a refusal. */
const expectBlocked = ({ status }: HttpClientResponse.HttpClientResponse) =>
  [302, 401, 403].includes(status)
    ? Effect.succeed(true)
    : Effect.fail(new CheckFailed({ reason: `answered ${status}` }));

const Refusal = Schema.Struct({ error: Schema.String });
const Health = Schema.Struct({ stage: Schema.String, role: Schema.String });
const StartedProbe = Schema.Struct({ id: Schema.String });
const ProbeStatus = Schema.Struct({
  status: Schema.String,
  output: Schema.optional(Schema.Unknown),
});
const ProbeOutput = Schema.Struct({ stored: Schema.Boolean, queried: Schema.Boolean });

const Settings = Schema.Struct({
  bindings: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      name: Schema.String,
      bucket_name: Schema.optional(Schema.String),
      id: Schema.optional(Schema.String),
      workflow_name: Schema.optional(Schema.String),
    }),
  ),
});

const makeChecks = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const [credentials, state] = yield* Effect.all([readCredentials, readState], {
    concurrency: "unbounded",
  });
  const service = state["Bloodstone/staging/Service"].attr;
  const { bucketName } = state["Bloodstone/staging/Artifacts"].attr;
  const { databaseId } = state["Bloodstone/staging/Database"].attr;
  const { workflowName } = state["Bloodstone/staging/Probe"].attr;

  const tokenHeaders = ({ attr }: typeof ServiceToken.Type) => ({
    "cf-access-client-id": attr.clientId,
    "cf-access-client-secret": Redacted.value(attr.clientSecret.__redacted__),
  });
  const reader = tokenHeaders(state["Bloodstone/staging/ReaderToken"]);
  const admin = tokenHeaders(state["Bloodstone/staging/AdminToken"]);

  const call = (method: HttpMethod.HttpMethod, path: string, headers = {}) =>
    http
      .execute(
        HttpClientRequest.make(method)(new URL(path, service.url)).pipe(
          HttpClientRequest.setHeaders(headers),
        ),
      )
      .pipe(
        Effect.tap((response) =>
          response.status === 404
            ? Effect.flatMap(response.text, (text) =>
                text.trim() === "error code: 1042" ? new NotServedYet() : Effect.void,
              )
            : Effect.void,
        ),
        Effect.timeout("15 seconds"),
        // Some edge servers answer this for a minute or so after the Worker is first deployed. The
        // request reached neither Access nor the Worker, so repeating it is safe.
        Effect.retry({
          while: ({ _tag }) => _tag === "NotServedYet",
          schedule: Schedule.spaced("2 seconds"),
          times: 45,
        }),
      );

  const account = `https://api.cloudflare.com/client/v4/accounts/${credentials.accountId}`;
  const script = `/workers/scripts/${service.workerName}`;
  const cloudflare = <S extends Schema.Constraint>(path: string, result: S) =>
    http
      .execute(
        HttpClientRequest.get(`${account}${path}`).pipe(
          HttpClientRequest.bearerToken(credentials.apiToken),
        ),
      )
      .pipe(
        Effect.flatMap(expectBody(200, Schema.Struct({ result: Schema.Unknown }))),
        Effect.timeout("15 seconds"),
        Effect.flatMap((body) => Schema.decodeUnknownEffect(result)(body.result)),
      );

  return {
    "no credentials: refused": Effect.gen(function* () {
      yield* expectBlocked(yield* call("GET", "/health"));
      return yield* expectBlocked(yield* call("POST", "/probes"));
    }),
    "wrong service token secret: refused": Effect.flatMap(
      call("GET", "/health", { ...reader, "cf-access-client-secret": "wrong" }),
      expectBlocked,
    ),
    "forged Access assertion: refused": Effect.flatMap(
      call("GET", "/health", { "cf-access-jwt-assertion": "e30.e30.e30" }),
      expectBlocked,
    ),
    "reader: reads health": call("GET", "/health", reader).pipe(
      Effect.flatMap(expectBody(200, Health)),
      Effect.map(({ stage, role }) => stage === "staging" && role === "reader"),
    ),
    "reader: cannot start a probe": call("POST", "/probes", reader).pipe(
      Effect.flatMap(expectBody(403, Refusal)),
      Effect.map(({ error }) => error === "Forbidden"),
    ),
    "admin: probe writes and reads the bucket and queries the database": Effect.gen(function* () {
      const started = yield* call("POST", "/probes", admin);
      const { id } = yield* expectBody(202, StartedProbe)(started);
      const { status, output } = yield* call("GET", `/probes/${id}`, reader).pipe(
        Effect.flatMap(expectBody(200, ProbeStatus)),
        Effect.repeat({
          until: (probe) => ["complete", "errored", "terminated"].includes(probe.status),
          schedule: Schedule.spaced("1 second"),
          times: 40,
        }),
      );
      if (status !== "complete") return yield* new CheckFailed({ reason: `ended ${status}` });
      const { stored, queried } = yield* Schema.decodeUnknownEffect(ProbeOutput)(output);
      return stored && queried;
    }),
    "bindings: only this stage's bucket, database and Workflow": Effect.map(
      cloudflare(`${script}/settings`, Settings),
      ({ bindings }) => {
        const reachable = bindings
          .filter(({ type }) => !["plain_text", "secret_text", "json"].includes(type))
          .map((each) => `${each.type} ${each.bucket_name ?? each.id ?? each.workflow_name}`);
        const expected = [
          `d1 ${databaseId}`,
          `r2_bucket ${bucketName}`,
          `workflow ${workflowName}`,
        ];
        return JSON.stringify(reachable.sort()) === JSON.stringify(expected);
      },
    ),
    "secrets: provider token and operator addresses are bound as secrets": Effect.map(
      cloudflare(`${script}/settings`, Settings),
      ({ bindings }) => {
        const secrets = bindings
          .filter(({ type }) => type === "secret_text")
          .map(({ name }) => name);
        return secrets.includes("EODHD_API_TOKEN") && secrets.includes("ACCESS_ADMIN_EMAILS");
      },
    ),
    "bucket: no public address": Effect.gen(function* () {
      const domains = `/r2/buckets/${bucketName}/domains`;
      const managed = yield* cloudflare(
        `${domains}/managed`,
        Schema.Struct({ enabled: Schema.Boolean }),
      );
      const custom = yield* cloudflare(
        `${domains}/custom`,
        Schema.Struct({ domains: Schema.Array(Schema.Unknown) }),
      );
      return !managed.enabled && custom.domains.length === 0;
    }),
    "cron and preview URLs: off": Effect.gen(function* () {
      const cron = yield* cloudflare(
        `${script}/schedules`,
        Schema.Struct({ schedules: Schema.Array(Schema.Unknown) }),
      );
      const subdomain = yield* cloudflare(
        `${script}/subdomain`,
        Schema.Struct({ previews_enabled: Schema.Boolean }),
      );
      return cron.schedules.length === 0 && !subdomain.previews_enabled;
    }),
  };
});

const runCheck = (name: string, check: Effect.Effect<boolean, { readonly _tag: string }>) =>
  check.pipe(
    // Other errors can quote a request or a response, so only their tag is printed.
    Effect.catch((error) =>
      Effect.as(
        Console.error(`${name}: ${error instanceof CheckFailed ? error.reason : error._tag}`),
        false,
      ),
    ),
    Effect.map((passed) => ({ name, passed })),
  );

const verify = Effect.gen(function* () {
  const checks = yield* makeChecks;
  const results = yield* Effect.forEach(
    Object.entries(checks),
    ([name, check]) => runCheck(name, check),
    { concurrency: "unbounded" },
  );
  for (const { name, passed } of results) {
    yield* Console.log(`${passed ? "pass" : "FAIL"}  ${name}`);
  }
  return results.every(({ passed }) => passed);
}).pipe(
  Effect.catchTag("CheckFailed", ({ reason }) => Effect.as(Console.error(reason), false)),
  Effect.tap((passed) =>
    Effect.sync(() => {
      if (!passed) process.exitCode = 1;
    }),
  ),
);

NodeRuntime.runMain(
  verify.pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        FetchHttpClient.layer,
        // A login redirect is an answer to check, not one to follow.
        Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" }),
      ),
    ),
  ),
);

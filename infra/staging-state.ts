// Reads how to reach the deployed staging stage from its state store. For the scripts that act on it
// from outside.
import { Effect, Redacted, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

/** `reason` is printed, so it must not hold an address, identifier or credential. */
export class CheckFailed extends Schema.TaggedError<CheckFailed>()("CheckFailed", {
  reason: Schema.String,
}) {}

export const profile = "bloodstone-staging";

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
export const readState = Effect.gen(function* () {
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

/** What Cloudflare Access asks of a service token. */
export const tokenHeaders = ({ attr }: typeof ServiceToken.Type) => ({
  "cf-access-client-id": attr.clientId,
  "cf-access-client-secret": Redacted.value(attr.clientSecret.__redacted__),
});

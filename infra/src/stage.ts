// What differs between the staging stage and a local run. Each deployed stage gets its own Access
// application and tokens, so nothing here can name another stage's.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import { Config, Effect } from "effect";
import { parseEmails } from "./access.ts";

const localStage = /^(local|test-[a-z0-9-]+)$/;
const teamOrigin = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;

/** Dies before anything is declared unless this stage may run in this mode. */
export const checkedStage = Effect.gen(function* () {
  const { dev } = yield* Alchemy.AlchemyContext;
  const stage = yield* Alchemy.Stage;
  if (dev ? localStage.test(stage) : stage === "staging") return { dev, stage };
  return yield* Effect.die(
    new Error(
      dev
        ? `Local runs use stage "local" or "test-*", not "${stage}".`
        : `Only stage "staging" can be deployed, not "${stage}".`,
    ),
  );
});

const issuer = Config.String("ACCESS_ISSUER");
const adminEmails = Config.String("ACCESS_ADMIN_EMAILS");

/** The Access application in front of the deployed Worker, and the service tokens it admits. */
const deployedAccess = Effect.gen(function* () {
  const origin = yield* issuer;
  const emails = parseEmails(yield* adminEmails);
  if (!teamOrigin.test(origin)) {
    return yield* Effect.die(
      new Error("ACCESS_ISSUER must look like https://<team>.cloudflareaccess.com."),
    );
  }
  if (emails.length === 0) {
    return yield* Effect.die(new Error("ACCESS_ADMIN_EMAILS lists no address."));
  }

  const admin = yield* Cloudflare.Access.ServiceToken("AdminToken", { duration: "2160h" });
  const reader = yield* Cloudflare.Access.ServiceToken("ReaderToken", { duration: "2160h" });
  const application = yield* Cloudflare.Access.Application("Access", {
    type: "self_hosted",
    sessionDuration: "8h",
    appLauncherVisible: false,
    policies: [
      { name: "Operators", decision: "allow", include: emails.map((email) => ({ email })) },
      {
        name: "Service tokens",
        decision: "non_identity",
        include: [{ serviceToken: admin.serviceTokenId }, { serviceToken: reader.serviceTokenId }],
      },
    ],
  });

  return {
    access: application,
    env: {
      ACCESS_ISSUER: origin,
      ACCESS_AUDIENCE: application.aud,
      ACCESS_ADMIN_CLIENT_ID: admin.clientId,
      ACCESS_READER_CLIENT_ID: reader.clientId,
    },
  };
});

/** A local run has no Access in front of it. The caller supplies the issuer, so tests sign tokens. */
const localAccess = Effect.gen(function* () {
  return {
    env: {
      ACCESS_ISSUER: yield* issuer,
      ACCESS_AUDIENCE: "local",
      ACCESS_ADMIN_CLIENT_ID: "local-admin",
      ACCESS_READER_CLIENT_ID: "local-reader",
    },
  };
});

/**
 * The Worker settings that depend on the stage. The Worker evaluates this again at runtime, where
 * only the stage name is known. Any name that is not a local one gets the deployed settings.
 */
export const stageProps = Effect.gen(function* () {
  const stage = yield* Alchemy.Stage;
  const { env, ...rest } = yield* localStage.test(stage) ? localAccess : deployedAccess;
  return {
    ...rest,
    env: {
      ...env,
      ACCESS_ADMIN_EMAILS: Config.Redacted("ACCESS_ADMIN_EMAILS"),
      EODHD_API_TOKEN: Config.Redacted("EODHD_API_TOKEN"),
    },
  };
});

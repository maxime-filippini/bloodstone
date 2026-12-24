// Asks real R2 and D1, on local workerd, the questions that packages/pipeline asks its doubles.
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { makeStorage } from "@bloodstone/pipeline/testing";
import { runProbes } from "@bloodstone/pipeline/testing/probes";
import { Effect } from "effect";
import { expect } from "vite-plus/test";
import StorageProbes from "./probe-worker.ts";

const { test } = Test.make({ providers: Cloudflare.providers(), dev: true, stage: "test-storage" });

// Starting workerd takes several seconds, so only CI does it. To run it here, set `CI=true`.
test.provider.skipIf(!process.env["CI"])(
  "R2 and D1 answer every probe as the doubles do",
  (stack) =>
    Effect.gen(function* () {
      const { url } = yield* stack.deploy(StorageProbes);
      const answers = yield* Effect.promise(async () => {
        const response = await fetch(url!, { signal: AbortSignal.timeout(30_000) });
        return response.ok ? response.json() : response.text();
      });
      const expected = yield* runProbes.pipe(Effect.provide(makeStorage().layer));
      expect(answers).toEqual(expected);
    }),
  { timeout: 60_000 },
);

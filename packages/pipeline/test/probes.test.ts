// The same probes run against real R2 and D1 in infra/test/run-storage.test.ts.
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vite-plus/test";
import { makeStorage } from "../src/testing/doubles.ts";
import { runProbes } from "../src/testing/probes.ts";

it.live("the doubles keep the promises of R2 and D1", () =>
  Effect.gen(function* () {
    const answers = yield* runProbes.pipe(Effect.provide(makeStorage().layer));
    expect(answers).toMatchObject({
      conditionalWrites: {
        missing: false,
        created: true,
        again: false,
        replaced: true,
        stale: false,
        text: "third",
      },
      racingWrites: { created: 1, replaced: 1, winnerStands: true },
      wrongChecksum: { refused: true, stored: false },
      transactions: { repeated: true, orphan: true, left: [{ id: "probe-1" }] },
      duplicateStarts: { created: 1, runs: 1, sequences: 1 },
      racingAttempts: { winners: 1, late: "accepted", status: "accepted" },
      racingPublications: { statuses: Array(8).fill("complete"), latestIsNewest: true },
      lifecycle: { repaired: 1, unreadable: [] },
    });
  }),
);

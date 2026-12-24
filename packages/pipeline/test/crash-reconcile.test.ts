import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vite-plus/test";
import { Publication } from "../src/index.ts";
import { manifestKey } from "../src/keys.ts";
import { everywhere, outcome, scenarios, timeout, visible } from "./crashing.ts";

it.effect.each(scenarios)(
  "%s is finished by reconciliation if its manifest exists, and untouched if not",
  ([, scenario]) =>
    everywhere(scenario, ({ storage, expected, point }) =>
      Effect.gen(function* () {
        const before = yield* visible;
        const committed = expected.runs.filter(({ run }) => storage.objects.has(manifestKey(run)));
        // A reader never sees a run whose manifest is not there.
        expect(storage.objects.has(manifestKey(before.latest!)), point).toBe(true);
        yield* Publication.reconcile();
        const after = yield* visible;
        if (committed.length === 2) expect(outcome(after), point).toEqual(expected);
        else expect(after, point).toEqual(before);
        // Nothing is left to repair.
        expect(yield* Publication.reconcile(), point).toEqual({ repaired: [], unreadable: [] });
      }),
    ),
  timeout,
);

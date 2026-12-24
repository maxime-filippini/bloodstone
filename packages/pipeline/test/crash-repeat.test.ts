import { it } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { expect } from "vite-plus/test";
import { makeStorage } from "../src/testing/doubles.ts";
import { execute } from "../src/testing/fixture.ts";
import { crashing, everywhere, outcome, scenarios, timeout, visible } from "./crashing.ts";

it.effect.each(scenarios)(
  "%s ends the same when the Workflow is repeated after a crash",
  ([, scenario]) =>
    everywhere(scenario, ({ expected, point }) =>
      Effect.gen(function* () {
        yield* execute(scenario);
        expect(outcome(yield* visible), point).toEqual(expected);
      }),
    ),
  timeout,
);

it.effect("a run that stops again and again still finishes", () =>
  Effect.gen(function* () {
    const crash = crashing();
    const { layer } = makeStorage(crash);
    yield* Effect.gen(function* () {
      let tries = 0;
      let exit: Exit.Exit<unknown, unknown>;
      do {
        // Each try stops one write later, on what all the earlier ones left behind.
        crash.plan(tries, tries % 2 === 0 ? "after" : "before");
        exit = yield* Effect.exit(execute());
        tries++;
      } while (Exit.isFailure(exit) && tries < 200);
      expect(Exit.isSuccess(exit)).toBe(true);
      expect(tries).toBeGreaterThan(10);
      expect((yield* visible).runs).toMatchObject([{ status: { _tag: "complete" } }]);
    }).pipe(Effect.provide(layer));
  }),
);

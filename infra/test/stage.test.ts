import * as Alchemy from "alchemy";
import { Effect, Exit } from "effect";
import { expect, test } from "vite-plus/test";
import { checkedStage } from "../src/stage.ts";

test.each([
  ["staging", false, true],
  ["prod", false, false],
  ["production", false, false],
  ["test-stack", false, false],
  ["local", true, true],
  ["test-stack", true, true],
  ["staging", true, false],
])("stage %s with dev=%s is accepted: %s", async (stage, dev, accepted) => {
  const exit = await Effect.runPromiseExit(
    checkedStage.pipe(
      Effect.provideService(Alchemy.Stage, stage),
      Effect.provideService(Alchemy.AlchemyContext, { dev } as Alchemy.AlchemyContext["Service"]),
    ),
  );
  expect(Exit.isSuccess(exit)).toBe(accepted);
});

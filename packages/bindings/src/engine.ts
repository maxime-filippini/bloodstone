import { Context, Effect, Layer } from "effect";
import { type Binding, defaultLimits, type Limits, makeBinding } from "./binding.ts";
import { signatures } from "./generated.ts";

/** The exports of the built engine. */
export class Engine extends Context.Service<Engine, Binding<typeof signatures>>()(
  "@bloodstone/bindings/Engine",
) {
  /**
   * Loads the module when the layer is built, not when this file is imported. Alchemy also imports
   * a Worker's files in Node.js, which cannot load a compiled module this way.
   */
  static readonly layer = (limits: Limits = defaultLimits) =>
    Layer.effect(
      Engine,
      Effect.gen(function* () {
        const { default: module } = yield* Effect.promise(
          () => import("@bloodstone/engine/engine.wasm"),
        );
        return yield* makeBinding(module, signatures, limits);
      }),
    );
}

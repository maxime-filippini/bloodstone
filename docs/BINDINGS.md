# Calling the engine from a Worker

[`packages/bindings`](../packages/bindings) is the only way TypeScript calls the compiled engine. It copies arguments in, copies answers out and turns every failure into a typed error.

```ts
import { Engine } from "@bloodstone/bindings";
import { Effect } from "effect";

const program = Effect.gen(function* () {
  const engine = yield* Engine;
  const { quantiles, reasons } = yield* engine.call("forecast_historical", {
    days, returns, present, confidence: 0.99, window: 250,
    quantiles: days.length, // An output takes the number of elements to make room for.
    reasons: days.length,
  });
}).pipe(Effect.provide(Engine.layer()));
```

Arguments go by name, and their types come from the export. What a call answers depends on the export's outputs, which are its `mut` arrays.

| The export has | It returns | The call answers |
| --- | --- | --- |
| No output | A value | That number |
| Outputs that the caller sizes | A status | The outputs by name |
| One output, `mut result: [u32]`, filled by `return_bytes` in [`abi_bytes.blood`](../packages/engine/src/abi_bytes.blood) | A status | The bytes |

A status other than 0 fails the call. A failure that belongs to the domain, such as an unreadable document, is part of the bytes and comes with status 0.

## Adding an export

1. Write the `@export` function in `packages/engine/src`, in the namespace `engine.abi`. Use only `u32`, `i32`, `f64` and arrays of `u8`, `i32`, `u32` or `f64`, and return `u32`. Keep no state between calls.
2. Add its name to `ffi.symbols` in `packages/engine/package.blood` and to the list in `packages/engine/test/wasm.test.ts`. The second is a reminder that the module's surface changed.
3. Run `pnpm --filter @bloodstone/bindings run generate` and commit `generated.ts`. The tests fail if it differs from what the build exports.

Never write a signature by hand. The generator stops, naming the parameter, on a type that the binding cannot pass.

## How signatures are checked

Blood writes a C header with the engine, which has the name and exact type of every parameter. A WebAssembly module keeps less. Its type section shows a `u32`, an `i32`, a pointer and a length all as `i32`. JavaScript sees less still: the names and kinds of the exports, and how many parameters each takes.

- **At build time** the generator reads the header, then compares each signature with the module's type section. It refuses a module that imports anything, and an export that the header lacks.
- **At run time** the binding compares the names, kinds and parameter counts when it starts an instance. A difference is an `EngineMismatch`. A changed type with the same count passes this check, so only the test on `generated.ts` catches it.

## Memory, limits and isolation

- One call uses one buffer for all its arrays. The binding allocates it, zeroes the outputs, and frees it whether the call succeeds or fails. Returned bytes are copied and then freed.
- Each layer holds one instance. Its constructors run once. A call never suspends, so concurrent jobs can share the instance and never meet inside it.
- After a trap the instance is thrown away without freeing anything in it, and the next call starts a new one. Other jobs only lose the instance, never data.
- By default the inputs of one call may total 8 MiB, and so may its outputs. Pass other limits to `Engine.layer`. They bound the buffers, not the memory the engine uses while it works.
- Memory grows and never shrinks until the instance goes. `memoryBytes` reads its size.

| Error | Meaning |
| --- | --- |
| `InvalidArgument` | A number that the parameter cannot hold, or the wrong kind of array |
| `TooLarge` | The inputs or outputs exceed their limit |
| `EngineRefused` | A status other than 0, listed in the export's Blood documentation |
| `EngineOutOfMemory` | No room for the call's buffers |
| `EngineTrap` | A defect in the engine, with Blood's number for the kind of trap where it records one |
| `EngineMismatch` | The module is not the one the signatures describe, or it cannot start |

A job that ends in `EngineTrap` reports `{ _tag: "engine_trap" }` from the [contracts](CONTRACTS.md). The export and the cause stay in the logs.

## Keeping the engine out of the browser

The package resolves only for a Worker, and for Node.js, where Alchemy reads a Worker's files before deploying it. A browser bundle that imports it fails to build. In Node.js the import works but `Engine.layer` does not, because Node.js cannot load the module that way. Browser code imports `@bloodstone/contracts`.

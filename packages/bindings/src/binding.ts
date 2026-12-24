// Calls the exports of a Blood module. Knows the calling convention, but no particular export.
import { Effect } from "effect";
import {
  type CallError,
  EngineMismatch,
  EngineOutOfMemory,
  EngineRefused,
  EngineTrap,
  InvalidArgument,
  TooLarge,
} from "./errors.ts";

interface Arrays {
  u8: Uint8Array;
  i32: Int32Array;
  u32: Uint32Array;
  f64: Float64Array;
}
export type Element = keyof Arrays;
export type Parameter = "i32" | "u32" | "f64" | `[${Element}]` | `mut [${Element}]`;

export interface Signature {
  /**
   * - `value`: the export has no outputs, and returns its answer.
   * - `columns`: it fills arrays that the caller sized, and returns a status.
   * - `bytes`: it allocates its answer as `engine.abi.return_bytes` does, and returns a status.
   */
  readonly returns: "value" | "columns" | "bytes";
  readonly parameters: Readonly<Record<string, Parameter>>;
}
export type Signatures = Readonly<Record<string, Signature>>;

type Outputs<S extends Signature> = {
  [K in keyof S["parameters"]]: S["parameters"][K] extends `mut ${string}` ? K : never;
}[keyof S["parameters"]];

/** Inputs by name. An output takes the number of elements to make room for. */
export type Arguments<S extends Signature> = {
  readonly [
    K in S["returns"] extends "bytes"
      ? Exclude<keyof S["parameters"], "result">
      : keyof S["parameters"]
  ]: S["parameters"][K] extends `[${infer E extends Element}]` ? Arrays[E] : number;
};

export type Answer<S extends Signature> = S["returns"] extends "value"
  ? number
  : S["returns"] extends "bytes"
    ? Uint8Array<ArrayBuffer>
    : {
        readonly [K in Outputs<S>]: S["parameters"][K] extends `mut [${infer E extends Element}]`
          ? Arrays[E]
          : never;
      };

export interface Limits {
  /** All the arrays that go into one call. */
  readonly inputBytes: number;
  /** All the arrays, or the bytes, that come out of one call. */
  readonly outputBytes: number;
}

/**
 * A buffer exists twice during a call, in JavaScript and in the engine. So these take at most 32 MiB
 * of the 64 MiB that docs/SPEC.md plans for a whole isolate, and leave the rest for the work.
 */
export const defaultLimits: Limits = { inputBytes: 8 * 2 ** 20, outputBytes: 8 * 2 ** 20 };

export interface Binding<S extends Signatures> {
  /**
   * Calls an export. The call never suspends, so concurrent jobs cannot meet inside the engine, and
   * the answer is a copy that belongs to the caller.
   */
  readonly call: <K extends keyof S & string>(
    name: K,
    args: Arguments<S[K]>,
  ) => Effect.Effect<Answer<S[K]>, CallError>;
  /** The memory of the current instance. It grows on demand and never shrinks. */
  readonly memoryBytes: Effect.Effect<number>;
}

interface Exports {
  readonly memory: WebAssembly.Memory;
  readonly blood_alloc: (size: number, align: number) => number;
  readonly blood_free: (pointer: number, size: number) => void;
  readonly functions: Readonly<Record<string, (...args: number[]) => number>>;
  readonly lastTrap: (() => number) | undefined;
}

const arrays = { u8: Uint8Array, i32: Int32Array, u32: Uint32Array, f64: Float64Array };
const elementOf = (parameter: Parameter) => /\[(\w+)\]/.exec(parameter)?.[1] as Element | undefined;

const ALIGNMENT = 16;
const align = (size: number) => Math.ceil(size / ALIGNMENT) * ALIGNMENT;

const ranges = {
  i32: [-(2 ** 31), 2 ** 31 - 1],
  u32: [0, 2 ** 32 - 1],
} as const;
const fits = (type: "i32" | "u32" | "f64", value: unknown): value is number =>
  typeof value === "number" &&
  (type === "f64" ||
    (Number.isInteger(value) && value >= ranges[type][0] && value <= ranges[type][1]));

/** One array of a call, at `offset` from the start of the call's buffer. */
interface Slot {
  readonly name: string;
  readonly element: Element;
  readonly offset: number;
  readonly length: number;
  readonly bytes: number;
  /** Absent for an output. */
  readonly input?: Uint8Array;
}

/** Checks the arguments and plans one buffer that holds every array of the call. */
const plan = Effect.fnUntraced(function* (
  name: string,
  { returns, parameters }: Signature,
  args: Readonly<Record<string, unknown>>,
  limits: Limits,
) {
  const slots: Slot[] = [];
  const passed: (number | Slot)[] = [];
  let size = 0;
  const used = { input: 0, output: 0 };
  for (const [parameter, type] of Object.entries(parameters)) {
    const given = args[parameter];
    const element = elementOf(type);
    const refuse = (expected: string) => new InvalidArgument({ export: name, parameter, expected });
    if (element === undefined) {
      const scalar = type as "i32" | "u32" | "f64";
      if (!fits(scalar, given)) return yield* refuse(scalar);
      passed.push(given);
      continue;
    }

    let input: Uint8Array | undefined;
    let length: number;
    const pointerAndLength = returns === "bytes" && parameter === "result";
    if (type.startsWith("mut ")) {
      const wanted = pointerAndLength ? 2 : given;
      if (!fits("u32", wanted)) return yield* refuse("a number of elements");
      length = wanted;
    } else {
      if (!(given instanceof arrays[element])) return yield* refuse(arrays[element].name);
      input = new Uint8Array(given.buffer, given.byteOffset, given.byteLength);
      length = given.length;
    }
    const bytes = length * arrays[element].BYTES_PER_ELEMENT;
    if (!pointerAndLength) used[input ? "input" : "output"] += bytes;
    const slot = { name: parameter, element, offset: size, length, bytes, ...(input && { input }) };
    slots.push(slot);
    passed.push(slot);
    size += align(bytes);
  }
  for (const side of ["input", "output"] as const) {
    const [bytes, limit] = [used[side], limits[`${side}Bytes`]];
    if (bytes > limit) return yield* new TooLarge({ export: name, side, bytes, limit });
  }
  return { slots, passed, size };
});

/** Starts an instance after comparing the module with the signatures. */
const start = (module: WebAssembly.Module, signatures: Signatures): Exports => {
  const kinds = new Map(WebAssembly.Module.exports(module).map(({ name, kind }) => [name, kind]));
  const { exports } = new WebAssembly.Instance(module);
  const read = (name: string, parameters: number) => {
    const found = exports[name];
    if (kinds.get(name) !== "function" || typeof found !== "function") {
      throw new Error(`The module does not export the function ${name}`);
    }
    if (found.length !== parameters) {
      throw new Error(`${name} takes ${found.length} parameters, not ${parameters}`);
    }
    return found as (...args: number[]) => number;
  };

  if (kinds.get("memory") !== "memory") throw new Error("The module does not export its memory");
  const functions = Object.fromEntries(
    Object.entries(signatures).map(([name, { parameters }]) => {
      // An array travels as a pointer and a length.
      const types = Object.values(parameters);
      return [name, read(name, types.length + types.filter(elementOf).length)];
    }),
  );
  const instance = {
    memory: exports["memory"] as WebAssembly.Memory,
    blood_alloc: read("blood_alloc", 2),
    blood_free: read("blood_free", 2),
    functions,
    // Blood leaves these two out of a module that needs none.
    lastTrap: kinds.has("__blood_last_trap_ptr") ? read("__blood_last_trap_ptr", 0) : undefined,
  };
  if (kinds.has("__wasm_call_ctors")) read("__wasm_call_ctors", 0)();
  return instance;
};

/** The kind of the trap that just stopped the instance. Blood does not record every kind. */
const trapCode = ({ lastTrap, memory }: Exports) => {
  const code = lastTrap && new DataView(memory.buffer).getInt32(lastTrap() >>> 0, true);
  return code ? { code } : {};
};

/**
 * Binds a module that exports `signatures`. It holds one instance, which runs its constructors once
 * and serves every call until a trap. The next call then starts a new one.
 */
export const makeBinding = Effect.fnUntraced(function* <const S extends Signatures>(
  module: WebAssembly.Module,
  signatures: S,
  limits: Limits = defaultLimits,
) {
  const instantiate = Effect.try({
    try: () => start(module, signatures),
    catch: (cause) => new EngineMismatch({ problem: String(cause) }),
  });
  let current: Exports | undefined = yield* instantiate;

  /** Everything between the allocation and the last free, in one synchronous step. */
  const run = (
    engine: Exports,
    name: string,
    { returns }: Signature,
    { slots, passed, size }: Effect.Success<ReturnType<typeof plan>>,
  ): Effect.Effect<unknown, CallError> => {
    try {
      const frame = size === 0 ? 0 : engine.blood_alloc(size, ALIGNMENT) >>> 0;
      if (size !== 0 && frame === 0) return Effect.fail(new EngineOutOfMemory({ export: name }));
      // Allocating may have moved the memory, and so may the call. A view lasts until either.
      const before = new Uint8Array(engine.memory.buffer);
      for (const { offset, bytes, input } of slots) {
        if (input) before.set(input, frame + offset);
        // The room may hold what an earlier call left there.
        else before.fill(0, frame + offset, frame + offset + bytes);
      }

      const status =
        engine.functions[name]!(
          ...passed.flatMap((argument) =>
            typeof argument === "number" ? [argument] : [frame + argument.offset, argument.length],
          ),
        ) >>> 0;

      const copy = (pointer: number, bytes: number) =>
        new Uint8Array(engine.memory.buffer, pointer, bytes).slice();
      const answer = (): Effect.Effect<unknown, CallError> => {
        if (returns === "value") return Effect.succeed(status);
        if (status !== 0) return Effect.fail(new EngineRefused({ export: name, status }));
        const outputs = slots.filter(({ input }) => !input);
        if (returns === "columns") {
          return Effect.succeed(
            Object.fromEntries(
              outputs.map((slot) => [
                slot.name,
                new arrays[slot.element](copy(frame + slot.offset, slot.bytes).buffer),
              ]),
            ),
          );
        }
        const result = new DataView(engine.memory.buffer, frame + outputs[0]!.offset);
        const [pointer, bytes] = [result.getUint32(0, true), result.getUint32(4, true)];
        const limit = limits.outputBytes;
        const owned =
          bytes > limit
            ? Effect.fail(new TooLarge({ export: name, side: "output", bytes, limit }))
            : Effect.succeed(copy(pointer, bytes));
        engine.blood_free(pointer, bytes);
        return owned;
      };
      const answered = answer();
      if (size !== 0) engine.blood_free(frame, size);
      return answered;
    } catch (cause) {
      // Its memory can be in any state, so nothing in it is freed or used again.
      current = undefined;
      return Effect.fail(new EngineTrap({ export: name, ...trapCode(engine), cause }));
    }
  };

  const call = Effect.fnUntraced(function* (name: string, args: Readonly<Record<string, unknown>>) {
    const signature = signatures[name]!;
    const planned = yield* plan(name, signature, args, limits);
    current ??= yield* instantiate;
    return yield* run(current, name, signature, planned);
  });
  return {
    call,
    memoryBytes: Effect.sync(() => current?.memory.buffer.byteLength ?? 0),
  } as unknown as Binding<S>;
});

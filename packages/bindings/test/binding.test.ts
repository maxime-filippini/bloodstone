// What does not depend on workerd: planning a call, starting an instance and generating signatures.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { rolldown } from "rolldown";
import { expect, test } from "vite-plus/test";
import { generate, modules } from "../generate.ts";
import { readSignatures } from "../signatures.ts";
import { EngineTrap, makeBinding, type Signatures } from "../src/index.ts";
import { signatures } from "./probe/generated.ts";

const bytes = await readFile(new URL(modules.probe.wasm));
const header = await readFile(new URL(modules.probe.header), "utf8");
const module = await WebAssembly.compile(bytes);
const probe = Effect.runSync(makeBinding(module, signatures));

const failure = <E>(effect: Effect.Effect<unknown, E>) => Effect.runSync(Effect.flip(effect));

test.each(Object.values(modules))("$source is what the build exports", async (target) => {
  // To update it: pnpm --filter @bloodstone/bindings run generate
  expect(await readFile(new URL(target.source), "utf8")).toBe(await generate(target));
});

test("a header that does not describe the module is refused", () => {
  const read = (from: string, to: string) => () => {
    expect(header).toContain(from);
    return readSignatures(header.replace(from, to), bytes);
  };
  expect(read("probe_refuse(uint32_t status", "probe_refuse(double status")).toThrow(
    "probe_refuse: the header says (f64 i32 i32) -> (i32), the module (i32 i32 i32) -> (i32)",
  );
  expect(read("probe_repeat(", "probe_other(")).toThrow("probe_other: the header says");
  expect(read("extern uint32_t probe_repeat", "// ")).toThrow("probe_repeat: not in the header");
  expect(read("uint32_t count", "uint64_t count")).toThrow(
    'probe_repeat: the binding cannot pass "uint64_t count"',
  );
  expect(read("uint32_t *result_ptr", "uint8_t *result_ptr")).toThrow('cannot pass "result"');
  expect(read("extern uint32_t probe_trap", "extern double probe_trap")).toThrow(
    "probe_trap: the binding cannot pass a result of type double",
  );
});

test("a module that does not match its signatures is refused before any call", () => {
  const problem = (expected: Signatures) => failure(makeBinding(module, expected)).problem;
  expect(problem({ probe_missing: { returns: "value", parameters: {} } })).toContain(
    "does not export the function probe_missing",
  );
  expect(problem({ memory: { returns: "value", parameters: {} } })).toContain(
    "does not export the function memory",
  );
  expect(problem({ probe_trap: { returns: "value", parameters: { input: "[u8]" } } })).toContain(
    "probe_trap takes 4 parameters, not 2",
  );
});

test("an argument its parameter cannot hold is refused", () => {
  const status = (value: number) =>
    failure(probe.call("probe_refuse", { status: value, written: 0 }));
  for (const value of [-1, 1.5, 2 ** 32, NaN]) {
    expect(status(value)).toMatchObject({ _tag: "InvalidArgument", parameter: "status" });
  }
  expect(status(2 ** 32 - 1)).toMatchObject({ _tag: "EngineRefused", status: 2 ** 32 - 1 });
  expect(failure(probe.call("probe_refuse", { status: 0, written: -1 }))).toMatchObject({
    _tag: "InvalidArgument",
    parameter: "written",
  });
  const text = "text" as unknown as Uint8Array;
  expect(failure(probe.call("probe_reply", { input: text }))).toMatchObject({
    _tag: "InvalidArgument",
    expected: "Uint8Array",
  });
});

test("an input that is a window into a larger buffer is copied alone", () => {
  const window = new Uint8Array([1, 97, 98, 2]).subarray(1, 3);
  const answer = Effect.runSync(probe.call("probe_reply", { input: window }));
  expect(new TextDecoder().decode(answer)).toBe("ok:ba");
});

test("an output holds zeros where the export wrote nothing, not an earlier call's data", () => {
  Effect.runSync(probe.call("probe_reply", { input: new Uint8Array(4096).fill(97) }));
  const { written } = Effect.runSync(probe.call("probe_refuse", { status: 0, written: 512 }));
  expect(written).toEqual(Float64Array.from({ length: 512 }, (_, i) => (i === 0 ? 1 : 0)));
});

/**
 * A module whose constructor adds 1 to a global. `count` returns the global and `stop` traps. No
 * engine export needs a constructor yet, so Blood leaves the real one empty.
 */
const counting = () => {
  const text = (value: string) => [value.length, ...new TextEncoder().encode(value)];
  const section = (id: number, items: number[][]) => {
    const content = [items.length, ...items.flat()];
    return [id, content.length, ...content];
  };
  const [i32, FUNCTION, MEMORY] = [0x7f, 0, 2];
  const code = (...body: number[]) => [body.length + 2, 0, ...body, 0x0b];
  const names = ["__wasm_call_ctors", "count", "stop", "blood_alloc", "blood_free"];
  return new WebAssembly.Module(
    Uint8Array.from([
      ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
      ...section(1, [
        [0x60, 0, 0],
        [0x60, 0, 1, i32],
        [0x60, 2, i32, i32, 1, i32],
        [0x60, 2, i32, i32, 0],
      ]),
      ...section(3, [[0], [1], [1], [2], [3]]),
      ...section(5, [[0, 1]]),
      ...section(6, [[i32, 1, 0x41, 0, 0x0b]]),
      ...section(7, [
        ...names.map((name, index) => [...text(name), FUNCTION, index]),
        [...text("memory"), MEMORY, 0],
      ]),
      ...section(10, [
        code(0x23, 0, 0x41, 1, 0x6a, 0x24, 0),
        code(0x23, 0),
        code(0x00),
        code(0x41, 0),
        code(),
      ]),
    ]),
  );
};

test("constructors run once in each instance, and a trap ends the instance", () => {
  const nothing = { returns: "value", parameters: {} } as const;
  const { call, memoryBytes } = Effect.runSync(
    makeBinding(counting(), { count: nothing, stop: nothing }),
  );
  expect(Effect.runSync(call("count", {}))).toBe(1);
  expect(Effect.runSync(call("count", {}))).toBe(1);

  const trap = failure(call("stop", {}));
  expect(trap).toBeInstanceOf(EngineTrap);
  expect(trap).toMatchObject({ export: "stop", cause: expect.any(WebAssembly.RuntimeError) });
  expect(Effect.runSync(memoryBytes)).toBe(0);
  expect(Effect.runSync(call("count", {}))).toBe(1);
});

test("an allocation the engine cannot make is a typed error", () => {
  // `blood_alloc` of this module always returns 0.
  const { call } = Effect.runSync(
    makeBinding(counting(), { blood_alloc: { returns: "value", parameters: { input: "[u8]" } } }),
  );
  expect(failure(call("blood_alloc", { input: new Uint8Array(1) }))).toMatchObject({
    _tag: "EngineOutOfMemory",
  });
});

test("a client bundle cannot take in the binding or the module", async () => {
  const bundle = await rolldown({
    input: "client.js",
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    platform: "browser",
    plugins: [
      {
        name: "client",
        resolveId: (id) => (id === "client.js" ? id : null),
        load: (id) =>
          id === "client.js" ? 'export { Engine } from "@bloodstone/bindings";' : null,
      },
    ],
  });
  await expect(bundle.generate()).rejects.toThrow("@bloodstone/bindings");
});

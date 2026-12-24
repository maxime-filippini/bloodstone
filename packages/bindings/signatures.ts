// Reads the exports of a built engine: their C header names and types every parameter, and the
// type section of the module confirms what was compiled.
import type { Element, Parameter, Signature } from "./src/binding.ts";

const elements: Record<string, Element> = {
  uint8_t: "u8",
  int32_t: "i32",
  uint32_t: "u32",
  double: "f64",
};
const scalars: Record<string, Parameter> = { int32_t: "i32", uint32_t: "u32", double: "f64" };

/** The signature of one C declaration. Refuses whatever the binding cannot pass. */
const readDeclaration = (result: string, name: string, list: string): Signature => {
  const refuse = (what: string) => new Error(`${name}: the binding cannot pass ${what}`);
  if (result !== "uint32_t") throw refuse(`a result of type ${result}`);

  const parameters: Record<string, Parameter> = {};
  const declared = list === "void" || list === "" ? [] : list.split(", ");
  for (let i = 0; i < declared.length; i++) {
    const parameter = declared[i]!;
    const [, readOnly, element, slice] = /^(const )?(\w+) \*(\w+)_ptr$/.exec(parameter) ?? [];
    const [, scalar, value] = /^(\w+) (\w+)$/.exec(parameter) ?? [];
    if (slice && elements[element!] && declared[i + 1] === `size_t ${slice}_len`) {
      parameters[slice] = `${readOnly ? "" : "mut "}[${elements[element!]!}]`;
      i++;
    } else if (value && scalars[scalar!]) {
      parameters[value] = scalars[scalar!]!;
    } else {
      throw refuse(`"${parameter}"`);
    }
  }

  const outputs = Object.keys(parameters).filter((key) => parameters[key]!.startsWith("mut "));
  if (!outputs.includes("result")) {
    return { returns: outputs.length === 0 ? "value" : "columns", parameters };
  }
  // The convention of `engine.abi.return_bytes`.
  if (outputs.length > 1 || parameters["result"] !== "mut [u32]") {
    throw refuse('"result" beside other outputs, or as anything but "mut [u32]"');
  }
  return { returns: "bytes", parameters };
};

const readHeader = (header: string): Record<string, Signature> => {
  const signatures: Record<string, Signature> = {};
  for (const [line] of header.matchAll(/^extern (?!"C").*$/gm)) {
    const [, result, name, list] = /^extern (\w+) \**(\w+)\((.*)\);$/.exec(line) ?? [];
    if (name === undefined) throw new Error(`Unexpected declaration: ${line}`);
    signatures[name] = readDeclaration(result!, name, list!);
  }
  return signatures;
};

const valueTypes: Record<number, string> = { 0x7f: "i32", 0x7e: "i64", 0x7d: "f32", 0x7c: "f64" };

/** Every exported function of a module without imports, such as `(i32 f64) -> (i32)`. */
const readModule = (wasm: Uint8Array): Map<string, string> => {
  let at = 8; // After the magic number and the version.
  const integer = () => {
    let value = 0;
    for (let shift = 0; ; shift += 7) {
      const byte = wasm[at++]!;
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
  };
  const list = <T>(read: () => T) => Array.from({ length: integer() }, read);
  const types = () => `(${list(() => valueTypes[wasm[at++]!] ?? "other").join(" ")})`;

  let signatures: string[] = [];
  let functions: number[] = [];
  const exports = new Map<string, string>();
  while (at < wasm.length) {
    const section = wasm[at++];
    const size = integer();
    const end = at + size;
    if (section === 1) {
      signatures = list(() => {
        if (wasm[at++] !== 0x60) throw new Error("Expected a plain function type");
        const parameters = types();
        return `${parameters} -> ${types()}`;
      });
    } else if (section === 2) {
      throw new Error("The module must import nothing from its host");
    } else if (section === 3) {
      functions = list(integer);
    } else if (section === 7) {
      list(() => {
        const length = integer();
        const name = new TextDecoder().decode(wasm.subarray(at, (at += length)));
        const kind = wasm[at++];
        const index = integer();
        if (kind === 0) exports.set(name, signatures[functions[index]!]!);
      });
    }
    at = end;
  }
  return exports;
};

/** What the binding will pass, in the notation of `readModule`. */
const compiled = ({ parameters }: Signature) => {
  const passed = Object.values(parameters).flatMap((parameter) =>
    parameter.includes("[") ? ["i32", "i32"] : [parameter === "f64" ? "f64" : "i32"],
  );
  return `(${passed.join(" ")}) -> (i32)`;
};

const runtime = /^(__wasm_call_ctors|__blood_last_trap_ptr|blood_alloc|blood_free)$/;

/** The signatures of a built module. Fails if the header does not describe that same module. */
export const readSignatures = (header: string, wasm: Uint8Array): Record<string, Signature> => {
  const signatures = readHeader(header);
  const exports = readModule(wasm);
  for (const [name, signature] of Object.entries(signatures)) {
    const [want, found] = [compiled(signature), exports.get(name)];
    if (want !== found) throw new Error(`${name}: the header says ${want}, the module ${found}`);
  }
  for (const name of exports.keys()) {
    if (!(name in signatures) && !runtime.test(name)) throw new Error(`${name}: not in the header`);
  }
  return signatures;
};

import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  CanonicalRows,
  fromJson,
  NormalizationReport,
  type NormalizationRequest,
  type Series,
} from "@bloodstone/contracts";
import { Effect } from "effect";
import { expect, test } from "vite-plus/test";

const bloodstone = fileURLToPath(new URL("../dist/bloodstone", import.meta.url));
const wasm = await WebAssembly.compile(
  await readFile(new URL(import.meta.resolve("@bloodstone/engine/engine.wasm"))),
);

interface Engine {
  memory: WebAssembly.Memory;
  __wasm_call_ctors(): void;
  blood_alloc(size: number, align: number): number;
  blood_free(pointer: number, size: number): void;
  normalize_document(...args: number[]): number;
}
const instantiate = async () => {
  const engine = (await WebAssembly.instantiate(wasm)).exports as unknown as Engine;
  engine.__wasm_call_ctors();
  return engine;
};
const engine = await instantiate();

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/** Calls the export as a host would, and checks that it left both inputs as they were. */
const inWasm = ({ memory, ...engine }: Engine, request: string, document: Uint8Array) => {
  const place = (bytes: Uint8Array) => {
    // An empty input still needs a pointer that is not null.
    const size = Math.max(bytes.length, 1);
    const pointer = engine.blood_alloc(size, 16) >>> 0;
    expect(pointer).not.toBe(0);
    new Uint8Array(memory.buffer, pointer, bytes.length).set(bytes);
    return { bytes, pointer, size };
  };
  const inputs = [place(encode(request)), place(document)];
  const slot = place(new Uint8Array(8));
  const status = engine.normalize_document(
    ...inputs.flatMap(({ pointer, bytes }) => [pointer, bytes.length]),
    slot.pointer,
    2,
  );
  // Memory may have grown, so every view here is new.
  const [pointer = 0, length = 0] = new Uint32Array(memory.buffer, slot.pointer, 2);
  const output = new Uint8Array(memory.buffer, pointer, length).slice();
  if (status === 0) engine.blood_free(pointer, length);
  for (const { bytes, pointer, size } of inputs) {
    const after = new Uint8Array(memory.buffer, pointer, bytes.length);
    expect(Buffer.compare(after, bytes)).toBe(0);
    engine.blood_free(pointer, size);
  }
  engine.blood_free(slot.pointer, slot.size);
  return { status, output };
};

const inNative = (request: string, document: Uint8Array) => {
  const { status, stdout, stderr } = spawnSync(bloodstone, ["normalize", request], {
    input: document,
    maxBuffer: 2 ** 26,
  });
  return { status, output: new Uint8Array(stdout), stderr: stderr.toString() };
};

type Kind = Series["_tag"];
const requestFor = (kind: Kind, asOf: string) =>
  JSON.stringify({
    version: 1,
    policy: 1,
    provider: "eodhd",
    series:
      kind === "fx_rates"
        ? { _tag: kind, base: "EUR", quote: "USD" }
        : { _tag: kind, asset: "ALFA" },
    as_of: asOf,
  } satisfies NormalizationRequest);

/** The output of both builds, which must be the same bytes, read with the shared contracts. */
const normalize = (kind: Kind, asOf: string, document: Uint8Array) => {
  const request = requestFor(kind, asOf);
  const native = inNative(request, document);
  expect(native).toMatchObject({ status: 0, stderr: "" });
  const { status, output } = inWasm(engine, request, document);
  expect(status).toBe(0);
  expect(decode(output)).toBe(decode(native.output));

  const lines = decode(output).split("\n");
  expect(lines.pop()).toBe("");
  const report = Effect.runSync(fromJson(NormalizationReport)(lines[0]!));
  const rows = lines[1] && Effect.runSync(fromJson(CanonicalRows)(lines[1])).observations;
  expect(lines).toHaveLength(report.outcome._tag === "accepted" ? 2 : 1);
  return { outcome: report.outcome, rows };
};

interface Bar {
  date: string;
  close: number;
  [field: string]: unknown;
}
const { cases } = JSON.parse(
  await readFile(new URL("../../../fixtures/financial/observations.json", import.meta.url), "utf8"),
) as {
  cases: {
    id: string;
    kind: Kind;
    asOf: string;
    body: Bar[];
    expected: {
      accepted: number[];
      rejected: { index: number; reason: string }[];
      afterCutoff: number;
      failure: string | null;
    };
  }[];
};

const canonicalRow = (kind: Kind, { date, split, ...row }: Bar) => {
  if (kind === "prices") return { date, ...row };
  if (kind === "fx_rates") return { date, rate: row.close };
  const [after, before] = String(split).split("/").map(Number);
  return { date, ratio: after! / before! };
};

test.each(cases)("$id is the same natively and in Wasm", ({ kind, asOf, body, expected }) => {
  const { outcome, rows } = normalize(kind, asOf, encode(JSON.stringify(body)));
  expect(outcome._tag).toBe(expected.failure ?? "accepted");
  if (outcome._tag === "unreadable_document") throw new Error("unreachable");
  const { rejected_by_reason, ...summary } = outcome.summary;
  expect(summary).toEqual({
    rows: body.length,
    accepted: expected.accepted.length,
    rejected: expected.rejected.length,
    after_cutoff: expected.afterCutoff,
    rejections: expected.rejected,
  });
  for (const [reason, count] of Object.entries(rejected_by_reason)) {
    expect(count).toBe(expected.rejected.filter((row) => row.reason === reason).length);
  }
  if (rows) {
    expect(rows._tag).toBe(kind);
    expect(rows.rows).toEqual(expected.accepted.map((index) => canonicalRow(kind, body[index]!)));
  }
});

test("one bad observation leaves its neighbours as they are without it", () => {
  const [good] = cases;
  const neighbours = [good!.body[1]!, good!.body[0]!];
  const spoiled = [
    neighbours[0],
    { ...neighbours[1], date: "2024-03-06", close: -1 },
    neighbours[1],
  ];
  const alone = normalize("prices", good!.asOf, encode(JSON.stringify(neighbours)));
  const beside = normalize("prices", good!.asOf, encode(JSON.stringify(spoiled)));
  expect(beside.rows).toEqual(alone.rows);
  expect(beside.outcome).toMatchObject({
    summary: { accepted: 2, rejections: [{ index: 1, reason: "invalid_close" }] },
  });
});

test.each<[string, Uint8Array, object]>([
  ["a truncated document", encode('[{"date":"2024-03-04","close":1}'), { _tag: "invalid_json" }],
  ["an empty document", encode(""), { _tag: "invalid_json", offset: 0 }],
  ["bytes that are not UTF-8", Uint8Array.of(91, 34, 0xe9, 34, 93), { _tag: "invalid_json" }],
  ["an error object", encode('{"code":404}'), { _tag: "not_an_array" }],
  [
    "a document that is too large",
    new Uint8Array(8 * 2 ** 20 + 1).fill(32),
    { _tag: "too_many_bytes", limit: 8 * 2 ** 20 },
  ],
  [
    "a document with too many rows",
    encode(`[${"0,".repeat(50_000)}0]`),
    { _tag: "too_many_rows", limit: 50_000 },
  ],
])("%s is a failed document, not rejected rows", (_, document, problem) => {
  expect(normalize("prices", "2024-03-08", document)).toMatchObject({
    outcome: { _tag: "unreadable_document", problem },
    rows: undefined,
  });
});

test("a bad call has a status of its own and the instance still works", () => {
  const document = encode("[]");
  const good = requestFor("splits", "2024-03-08");
  const otherPolicy = good.replace('"policy":1', '"policy":2');
  expect(inWasm(engine, "{}", document).status).toBe(3);
  expect(inWasm(engine, otherPolicy, document).status).toBe(4);
  expect(inNative("{}", document).status).toBe(2);
  expect(inNative(otherPolicy, document).status).toBe(2);
  expect(inWasm(engine, good, document).status).toBe(0);
});

test("a history of 10,000 rows is quick and small", async () => {
  // Invented weekday bars, newest first, with a bad close every hundredth row.
  const bars: Bar[] = [];
  for (let day = Date.parse("2024-03-08"); bars.length < 10_000; day -= 86_400_000) {
    const date = new Date(day);
    if (date.getUTCDay() % 6 === 0) continue;
    const i = bars.length;
    const close = Number((100 + 20 * Math.sin(i / 50)).toFixed(4));
    bars.push({
      date: date.toISOString().slice(0, 10),
      open: Number((close * 0.995).toFixed(4)),
      high: Number((close * 1.01).toFixed(4)),
      low: Number((close * 0.99).toFixed(4)),
      close: i % 100 === 99 ? 0 : close,
      adjusted_close: Number((close * 0.8).toFixed(4)),
      volume: 1_000_000 + i * 37,
    });
  }
  const document = encode(JSON.stringify(bars));
  const { outcome, rows } = normalize("prices", "2024-03-08", document);
  expect(outcome).toMatchObject({
    summary: { rows: 10_000, accepted: 9_900, rejected: 100, after_cutoff: 0 },
  });
  expect(rows).toMatchObject({ rows: { length: 9_900, 9_899: canonicalRow("prices", bars[0]!) } });

  const fresh = await instantiate();
  const request = requestFor("prices", "2024-03-08");
  const mib = (bytes: number) => (bytes / 2 ** 20).toFixed(2);
  const before = fresh.memory.buffer.byteLength;
  const times: number[] = [];
  let [output, peak] = [0, 0];
  for (let run = 0; run < 10; run++) {
    const start = performance.now();
    output = inWasm(fresh, request, document).output.length;
    times.push(performance.now() - start);
    peak ||= fresh.memory.buffer.byteLength;
  }
  console.log(
    `10,000 rows: ${mib(document.length)} MiB in, ${mib(output)} MiB out, ` +
      `${times[0]!.toFixed(1)} ms at first and ${Math.min(...times).toFixed(1)} ms at best, ` +
      `Wasm memory from ${mib(before)} to ${mib(peak)} MiB`,
  );
  expect(peak).toBeLessThan(16 * 2 ** 20);
  // Everything is freed, so the same work again needs no more memory.
  expect(fresh.memory.buffer.byteLength).toBe(peak);
});

// The binding in real workerd, against the same Blood code compiled for this computer.
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { startWorker } from "./workerd.ts";

let worker: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => {
  worker = await startWorker();
}, 30_000);
afterAll(() => worker?.stop());

const MiB = 2 ** 20;
const send = async (path: string, body: Uint8Array<ArrayBuffer> | string = "") => {
  const response = await fetch(`${worker.url}${path}`, { method: "POST", body });
  return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
};
const sendForJson = async (path: string, body?: Uint8Array<ArrayBuffer> | string) => {
  const answer = await send(path, body);
  return { status: answer.status, body: JSON.parse(answer.body.toString()) as unknown };
};
const memory = async () => (await sendForJson("/memory")).body as number;

const native = (input: Uint8Array) => {
  const probe = fileURLToPath(new URL("../dist/probe", import.meta.url));
  const { status, stdout } = spawnSync(probe, { input, maxBuffer: 8 * MiB });
  expect(status).toBe(0);
  return stdout;
};

const utf8 = (text: string) => new TextEncoder().encode(text);
const every = Uint8Array.from({ length: 256 }, (_, byte) => byte);

test.each([
  ["text", utf8('{"close": 101.5, "note": "é 📈"}'), "ok:"],
  ["nothing", utf8(""), "ok:"],
  ["more than the memory an instance starts with", utf8("0123456789abcdef".repeat(MiB / 8)), "ok:"],
  ["bytes that are not UTF-8", every, "malformed"],
  ["a character cut in half", utf8("é").slice(0, 1), "malformed"],
])("%s comes back as the native engine answers it", async (_, input, start) => {
  const answer = await send("/reply", input);
  expect(answer.status).toBe(200);
  expect(answer.body.subarray(0, start.length).toString()).toBe(start);
  expect(answer.body.equals(native(input))).toBe(true);
});

test("the engine's own exports answer through the layer", async () => {
  const fixture = new URL("../../../fixtures/financial/risk.json", import.meta.url);
  // The native engine is held to the same file by `blood test`.
  const { forecasts } = JSON.parse(await readFile(fixture, "utf8")) as {
    forecasts: {
      model: { type: string; confidence: number; window: number };
      returns: (number | null)[];
      quantiles: (number | null)[];
    }[];
  };
  const historical = forecasts.filter(({ model }) => model.type === "historical");
  expect(historical.length).toBeGreaterThan(0);
  for (const { model, returns, quantiles } of historical) {
    const { confidence, window } = model;
    const days = returns.map((_, i) => 19_000 + i);
    const answer = await sendForJson(
      "/engine",
      JSON.stringify({ confidence, window, days, returns }),
    );
    expect(answer).toEqual({
      status: 200,
      body: {
        leapDay: 1,
        quantiles: quantiles.map((value) =>
          value === null ? null : (expect.closeTo(value, 10) as number),
        ),
      },
    });
  }
  // An empty series is a valid one. A confidence of 1 is not: `abi.blood` gives it status 3.
  const empty = { confidence: 0.99, window: 2, days: [], returns: [] };
  expect((await sendForJson("/engine", JSON.stringify(empty))).status).toBe(200);
  expect(await sendForJson("/engine", JSON.stringify({ ...empty, confidence: 1 }))).toEqual({
    status: 422,
    body: { _tag: "EngineRefused", export: "forecast_historical", status: 3 },
  });
});

test("an answer survives memory growth during the call", async () => {
  await sendForJson("/trap", "a new instance starts small");
  const before = await memory();
  const answer = await send(`/repeat?count=${4 * MiB}`);
  expect(answer.body.equals(Buffer.alloc(4 * MiB, 7))).toBe(true);
  expect(await memory()).toBeGreaterThan(before);
});

test("a call above a limit is refused, and the instance still works", async () => {
  expect(await sendForJson("/reply", new Uint8Array(2 * MiB + 1))).toEqual({
    status: 422,
    body: {
      _tag: "TooLarge",
      export: "probe_reply",
      side: "input",
      bytes: 2 * MiB + 1,
      limit: 2 * MiB,
    },
  });
  expect(await sendForJson(`/repeat?count=${4 * MiB + 1}`)).toEqual({
    status: 422,
    body: {
      _tag: "TooLarge",
      export: "probe_repeat",
      side: "output",
      bytes: 4 * MiB + 1,
      limit: 4 * MiB,
    },
  });
  expect((await send("/reply", "abc")).body.toString()).toBe("ok:cba");
});

test("a trap is a typed error, and the next call gets a new instance", async () => {
  await send(`/repeat?count=${4 * MiB}`);
  const grown = await memory();
  expect(await sendForJson("/trap", "abc")).toEqual({
    status: 422,
    body: { _tag: "EngineTrap", export: "probe_trap", code: 4 },
  });
  expect((await send("/reply", "abc")).body.toString()).toBe("ok:cba");
  expect(await memory()).toBeLessThan(grown);
});

test("repeated calls free every buffer, whether they succeed or fail", async () => {
  const input = new Uint8Array(MiB).fill(97);
  const round = async () => {
    expect((await send("/reply?times=2", input)).status).toBe(200);
    expect((await send(`/repeat?count=${4 * MiB + 1}`)).status).toBe(422);
    expect((await send(`/refuse?status=5&written=${MiB / 8}`)).status).toBe(422);
    expect((await send(`/refuse?status=0&written=${MiB / 8}`)).status).toBe(200);
  };
  await round();
  await round();
  const settled = await memory();
  // Losing any one buffer per round would add at least 20 MiB.
  for (let i = 0; i < 20; i++) await round();
  expect(await memory()).toBe(settled);
});

test("simultaneous requests get their own answers while others fail and trap", async () => {
  const requests = Array.from({ length: 60 }, async (_, i) => {
    const input = utf8(`request ${i} `.repeat(1 + i * 100));
    if (i % 5 === 1) {
      const { status, body } = await sendForJson("/trap", input);
      expect({ status, body }).toMatchObject({ status: 422, body: { _tag: "EngineTrap" } });
    } else if (i % 5 === 3) {
      const answer = await send("/reply?times=10", Uint8Array.of(...input, 0xff));
      expect(answer.body.toString()).toBe("malformed");
    } else {
      const answer = await send("/reply?times=10", input);
      expect(answer.body.toString()).toBe(`ok:${Buffer.from(input).reverse().toString()}`);
    }
  });
  await Promise.all(requests);
});

// Runs in workerd. Each route makes one kind of call; a typed error answers 422 with its fields.
import { Effect } from "effect";
import { Engine, makeBinding } from "../src/index.ts";
import module from "../dist/probe.wasm";
import { signatures } from "./probe/generated.ts";

const limits = { inputBytes: 2 * 2 ** 20, outputBytes: 4 * 2 ** 20 };
// One for the isolate, so simultaneous requests share its instance.
const probe = Effect.runSync(makeBinding(module, signatures, limits));

const route = Effect.fnUntraced(function* (request: Request) {
  const { pathname, searchParams } = new URL(request.url);
  const number = (name: string) => Number(searchParams.get(name));
  const body = yield* Effect.promise(() => request.arrayBuffer());
  const input = new Uint8Array(body);

  switch (pathname) {
    case "/reply": {
      // Several calls with a pause between them, so that other requests get their turn.
      const first = yield* probe.call("probe_reply", { input });
      for (let i = 1; i < number("times"); i++) {
        yield* Effect.sleep("1 millis");
        const again = yield* probe.call("probe_reply", { input });
        if (again.some((byte, at) => byte !== first[at])) throw new Error("The answer changed");
      }
      return new Response(first);
    }
    case "/repeat":
      return new Response(yield* probe.call("probe_repeat", { count: number("count") }));
    case "/refuse": {
      const args = { status: number("status"), written: number("written") };
      const { written } = yield* probe.call("probe_refuse", args);
      return Response.json(Array.from(written));
    }
    case "/trap":
      return Response.json(yield* probe.call("probe_trap", { input, written: 8 }));
    case "/memory":
      return Response.json(yield* probe.memoryBytes);
    case "/engine": {
      const { days, returns, ...model } = JSON.parse(new TextDecoder().decode(body)) as {
        confidence: number;
        window: number;
        days: number[];
        returns: (number | null)[];
      };
      const engine = yield* Engine;
      const leapDay = yield* engine.call("is_calendar_date", { year: 2024, month: 2, day: 29 });
      const { quantiles, reasons } = yield* engine.call("forecast_historical", {
        ...model,
        days: Int32Array.from(days),
        returns: Float64Array.from(returns, (value: number | null) => value ?? NaN),
        present: Uint8Array.from(returns, (value) => (value === null ? 0 : 1)),
        quantiles: days.length,
        reasons: days.length,
      });
      const known = Array.from(quantiles, (value, i) => (reasons[i] === 0 ? value : null));
      return Response.json({ leapDay, quantiles: known });
    }
    default:
      return new Response(null, { status: 404 });
  }
});

export default {
  fetch: (request: Request) =>
    Effect.runPromise(
      route(request).pipe(
        Effect.provide(Engine.layer()),
        Effect.catch((error) => Effect.succeed(Response.json({ ...error }, { status: 422 }))),
      ),
    ),
};

# Contracts

Records that cross between Blood and TypeScript are defined once, in [`packages/contracts/blood`](../packages/contracts/blood). `@derive(contracts.Wire)` writes both sides from that definition: the JSON codec that Blood uses, and an Effect Schema with its inferred TypeScript type. The generated schemas are committed in [`generated.ts`](../packages/contracts/src/generated.ts).

```ts
import { fromJson, Job, toJson } from "@bloodstone/contracts";

const job = yield* fromJson(Job)(text); // refuses unknown keys, unlike a bare Effect decoder
const again = yield* toJson(Job)(job);
```

The package needs only `effect`. A browser can import it, since it loads neither the engine nor anything from Cloudflare.

## Changing a contract

1. Edit the Blood definition. A new type also needs a line in `declarations` in [`main.blood`](../packages/contracts/blood/main.blood), after the types it uses.
2. Run `pnpm --filter @bloodstone/contracts run generate`.
3. Commit `generated.ts`. The tests fail if it differs from what Blood generates. A type missing from `declarations` fails only in CI, because that check is slow. To run it yourself, set `CI=true`.

Each envelope starts with a `version` that accepts one number. **Any change to the shape of a persisted envelope needs a new version**, including an added field, because both sides refuse keys they do not know.

## What the JSON looks like

| Blood | JSON | Rule |
| --- | --- | --- |
| Field name | The same name | `base_currency` stays `base_currency` |
| `enum` without fields | `"insufficient_history"` | The variant name in snake case |
| `enum` with fields | `{"_tag": "gaussian_ewma", …}` | Effect matches on `_tag`. A variant without fields is only its tag. |
| `Option<T>` | The value or `null` | The key is always written. There are no optional keys. |
| `Vec<T>` | An array | |
| `bool`, `str` | A boolean, text | |
| `u8` to `u32`, `i8` to `i32` | A number | The range of the type |
| A refined type | Its base | The rule, such as `self > 0.0 && self < 1.0` |

[`scalars.blood`](../packages/contracts/blood/scalars.blood) holds the shared refined types.

| Type | JSON | Accepts |
| --- | --- | --- |
| `Quantity` | Text | Any `i64` in decimal, without a leading zero. A JavaScript number is exact only up to 2^53. |
| `Money` | Text | A decimal amount, kept digit for digit. No exponent. |
| `CalendarDate` | Text | A real `YYYY-MM-DD` date, years 1 to 9999 |
| `Instant` | Text | UTC with milliseconds, `2026-12-23T14:41:42.000Z` |
| `Currency` | Text | Three capital letters |
| `Name` | Text | Anything except empty text |
| `CatalogId` | Text | 1 to 64 letters, digits, `.`, `_` or `-`, the first one a letter or digit. Safe in a URL or a storage key. |
| `CatalogText` | Text | Anything without control characters, except empty text |
| `Finite`, `Fraction` | A number | Finite, or strictly between 0 and 1 |

A rule may also call a function, as `Quantity` calls `is_quantity`. Its TypeScript twin, `isQuantity`, is written by hand in [`checks.ts`](../packages/contracts/src/checks.ts).

## What the generator refuses

The Blood build stops, naming the field, on anything the two languages could read differently.

- `u64`, `i64` and a bare `f64`. JavaScript rounds the first two, and JSON would turn NaN into null.
- A refined `f64` without both bounds, and any rule without a TypeScript form
- Private fields, field defaults, variants with unnamed fields, and recursive or generic types
- A type that does not derive `Wire`, which keeps the engine's own types private

## Where the two sides differ

Blood is authoritative. A value that passes its schema can still be refused by the engine.

| Input | Blood | TypeScript |
| --- | --- | --- |
| A repeated key | Refuses | Keeps the last one |
| An integer written `1.0` | Refuses | Reads 1 |
| A nullable key that is missing | Reads null | Refuses |
| Half of a surrogate pair in text | Replaces it with U+FFFD | Keeps it |

A schema describes one value at a time, so it says nothing about rules that span several. Unique snapshot dates, one holding per asset, forecasts in date order and known assets are for the engine to check. The [catalog](CATALOG.md) checks them when a portfolio is registered. The engine's own checks arrive with the [planner](https://github.com/maxime-filippini/bloodstone/issues/8).

// The twins of the functions that rules call in `blood/scalars.blood` and `blood/run.blood`.
import { Schema } from "effect";

const check = (expected: string, holds: (text: string) => boolean) =>
  Schema.makeFilter<string>((text) => holds(text) || `Expected ${expected}`, { expected });

export const isCurrency = check("three capital letters", (text) => /^[A-Z]{3}$/.test(text));

/** `Date` moves an impossible date to a real one, so the text comes back changed. */
const isRealInstant = (text: string) => {
  const date = new Date(text);
  return !Number.isNaN(date.getTime()) && date.toISOString() === text && !text.startsWith("0000");
};

export const isCalendarDate = check(
  "a real YYYY-MM-DD date",
  (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && isRealInstant(`${text}T00:00:00.000Z`),
);

export const isInstant = check(
  "a UTC instant such as 2026-12-23T14:41:42.000Z",
  (text) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text) && isRealInstant(text),
);

export const isQuantity = check(
  "a 64-bit integer in decimal",
  (text) => /^(0|-?[1-9]\d{0,18})$/.test(text) && BigInt.asIntN(64, BigInt(text)) === BigInt(text),
);

export const isDecimal = check("a decimal amount such as -1250.50", (text) =>
  /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text),
);

export const isDigest = check("a SHA-256 digest in lowercase hexadecimal", (text) =>
  /^[0-9a-f]{64}$/.test(text),
);

export const isCode = check("a short snake_case reason", (text) =>
  /^[a-z][a-z0-9_]{0,63}$/.test(text),
);

// The twins of the functions that rules call in `blood/scalars.blood` and `blood/catalog.blood`.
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

export const isCatalogId = check("1 to 64 letters, digits, dots, underscores or hyphens", (text) =>
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(text),
);

/** Blood text is always valid Unicode. Half of a surrogate pair would come back changed. */
export const isCatalogText = check(
  "text without control characters",
  // oxlint-disable-next-line no-control-regex
  (text) => /^[^\0-\x1f\x7f]+$/.test(text) && text.isWellFormed(),
);

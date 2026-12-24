// Where each object lives. docs/SPEC.md section 6 shows the layout.
import type { SeriesKey } from "@bloodstone/contracts";

/** One part of a key. Escaping keeps `/` and `..` in a name from reaching another object. */
export const segment = (name: string): string => encodeURIComponent(name).replaceAll(".", "%2E");

export const runsPrefix = "runs/";
export const latestKey = "latest.json";

export const runPrefix = (run: string) => `${runsPrefix}${segment(run)}/`;
export const planKey = (run: string) => `${runPrefix(run)}plan.json`;
export const inputsKey = (run: string) => `${runPrefix(run)}inputs.json`;
export const manifestKey = (run: string) => `${runPrefix(run)}manifest.json`;

/** `provider/kind/subject`, which also names the series in the database. */
export const seriesSubject = ({ provider, kind, subject }: SeriesKey) =>
  `${segment(provider)}/${kind}/${segment(subject)}`;

export const rawKey = (run: string, series: SeriesKey, digest: string) =>
  `${runPrefix(run)}raw/${seriesSubject(series)}/${digest}.json`;

export const canonicalPrefix = (run: string, { kind, subject }: SeriesKey, attempt: string) =>
  `${runPrefix(run)}canonical/${kind}/${segment(subject)}/${attempt}/`;

export const derivedPrefix = (run: string, portfolio: string, attempt: string) =>
  `${runPrefix(run)}derived/${segment(portfolio)}/${attempt}/`;

/** Whether the key is a file of an attempt, not one of the run's own records. */
export const isAttemptFile = (key: string) => /^runs\/[^/]+\/(raw|canonical|derived)\/.+/.test(key);

/** The run whose directory holds the key. */
export const runOfKey = (key: string): string | undefined => {
  const name = /^runs\/([^/]+)\//.exec(key)?.[1];
  return name === undefined ? undefined : decodeURIComponent(name);
};

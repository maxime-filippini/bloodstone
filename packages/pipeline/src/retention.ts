// What may be deleted. Nothing here deletes, and nothing calls it on a schedule.
import { InputManifest, type ObjectRef, RunManifest } from "@bloodstone/contracts";
import { Clock, Effect } from "effect";
import { isAttemptFile, runOfKey, runsPrefix } from "./keys.ts";
import { readRecord } from "./records.ts";
import { ObjectStore, sql, SqlStore } from "./storage.ts";

/**
 * How long a file that nothing references is kept. A Workflow instance can keep its state for at
 * most 30 days, so no attempt can come back for its files after that.
 */
export const defaultMinimumAgeDays = 30;

/**
 * The files that may be deleted: older than the minimum age, written by an attempt of a run that
 * has ended, and reachable from no input manifest or run manifest. The inputs of every run stay,
 * because a replay needs them, and so do all plans and manifests. A record that cannot be read
 * fails the whole call, since what it protects is unknown.
 */
export const collectable = Effect.fn("Retention.collectable")(function* (
  options: { readonly minimumAgeDays?: number } = {},
) {
  const objects = yield* ObjectStore;
  const database = yield* SqlStore;
  const minimumAge = (options.minimumAgeDays ?? defaultMinimumAgeDays) * 24 * 60 * 60 * 1000;
  const uploadedBefore = (yield* Clock.currentTimeMillis) - minimumAge;

  // Before the listing, so that a run that starts in between is unknown and therefore kept.
  const [rows = []] = yield* database.batch([
    sql("select id from runs where status in ('complete', 'partial', 'failed')"),
  ]);
  const ended = new Set(rows.map((row) => row["id"]));

  const candidates: Array<string> = [];
  const protectedKeys = new Set<string>();
  const protect = ({ key }: ObjectRef) => protectedKeys.add(key);
  let cursor: string | undefined;
  do {
    const page = yield* objects.list({ prefix: runsPrefix, cursor });
    cursor = page.cursor;
    for (const { key, uploadedAt } of page.objects) {
      if (isAttemptFile(key)) {
        if (uploadedAt < uploadedBefore && ended.has(runOfKey(key) ?? null)) candidates.push(key);
      } else if (key.endsWith("/inputs.json")) {
        const inputs = yield* readRecord(InputManifest, key);
        for (const { outcome } of inputs?.value.inputs ?? []) {
          if (outcome._tag === "stored") protect(outcome.document);
        }
      } else if (key.endsWith("/manifest.json")) {
        const manifest = yield* readRecord(RunManifest, key);
        const { series = [], portfolios = [] } = manifest?.value ?? {};
        for (const { outcome } of [...series, ...portfolios]) {
          if (outcome._tag !== "accepted") continue;
          for (const { object } of outcome.output.artifacts) protect(object);
        }
      }
    }
  } while (cursor !== undefined);
  return candidates.filter((key) => !protectedKeys.has(key));
});

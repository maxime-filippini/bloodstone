import * as Cloudflare from "@alchemy.run/cloudflare";

/** Holds the catalog and run records. */
export const Database = Cloudflare.D1.Database("Database", { migrations: "./migrations" });

/** Holds run artifacts. No public URL: clients read through the Worker. */
export const Artifacts = Cloudflare.R2.Bucket("Artifacts", { publicAccess: false });

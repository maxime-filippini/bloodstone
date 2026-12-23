import * as Cloudflare from "@alchemy.run/cloudflare";

/** Holds the catalog and run records. Migrations arrive with the catalog. */
export const Database = Cloudflare.D1.Database("Database");

/** Holds run artifacts. No public URL: clients read through the Worker. */
export const Artifacts = Cloudflare.R2.Bucket("Artifacts", { publicAccess: false });

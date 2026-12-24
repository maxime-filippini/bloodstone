// Bundles a Worker as Alchemy does and serves it with workerd alone, which starts in well under a
// second. The whole stack runs in `infra/test/stack.test.ts`.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import cloudflare from "@alchemy.run/cloudflare-runtime/rolldown";
import { build } from "rolldown";
import workerd from "workerd";

const compatibilityDate = "2026-11-17";
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export const startWorker = async () => {
  const dir = here("../dist/worker");
  await build({
    input: here("worker.ts"),
    plugins: cloudflare({ compatibilityDate }),
    output: { dir, format: "esm", cleanDir: true },
  });
  const files = (await readdir(dir, { recursive: true })).filter((file) => /\.\w+$/.test(file));
  // The first module is the entry.
  const modules = files
    .sort((a, b) => Number(b === "worker.js") - Number(a === "worker.js"))
    .map((file) => {
      const kind = file.endsWith(".wasm") ? "wasm" : "esModule";
      return `(name = "${file}", ${kind} = embed "${file}")`;
    });
  await writeFile(
    `${dir}/config.capnp`,
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = (
    modules = [${modules.join(", ")}],
    compatibilityDate = "${compatibilityDate}",
  ))],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "main")],
);
`,
  );

  // workerd picks a free port and reports it on the control descriptor.
  const child = spawn(workerd, ["serve", `${dir}/config.capnp`, "--control-fd=3"], {
    stdio: ["ignore", "inherit", "inherit", "pipe"],
  });
  const failed = once(child, "exit").then(([code]) => {
    throw new Error(`workerd stopped with ${code}`);
  });
  failed.catch(() => {});
  const [line] = await Promise.race([
    once(createInterface(child.stdio[3] as Readable), "line"),
    failed,
  ]);
  const { port } = JSON.parse(line) as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    stop: async () => {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    },
  };
};

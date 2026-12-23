import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    env: {
      // An empty Alchemy home, so tests never read the Cloudflare credentials in ~/.alchemy.
      ALCHEMY_HOME: fileURLToPath(new URL(".alchemy/test-home", import.meta.url)),
      ALCHEMY_TELEMETRY_DISABLED: "1",
    },
  },
});

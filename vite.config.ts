import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: { ignorePatterns: ["**/*.md", "packages/contracts/src/generated.ts"] },
  lint: {
    plugins: ["import"],
    rules: { "import/no-cycle": "error" },
    options: { typeAware: true, typeCheck: true },
  },
});

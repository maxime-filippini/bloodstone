import { defineConfig } from "vite-plus";

export default defineConfig({
  fmt: { ignorePatterns: ["**/*.md", "**/generated.ts"] },
  lint: {
    plugins: ["import"],
    rules: { "import/no-cycle": "error" },
    options: { typeAware: true, typeCheck: true },
  },
});

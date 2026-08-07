import { defineConfig } from "vitest/config"
import path from "node:path"

export default defineConfig({
  resolve: {
    alias: {
      // sdk dist isn't built in this package's CI job; tests stub the symbols they need.
      "@obsidion/sdk": path.resolve(import.meta.dirname, "test/stubs/obsidionSdk.ts"),
    },
  },
  test: {
    environment: "node",
    globals: true,
    // Test files share one Postgres and truncate it in beforeEach — never run them in parallel.
    fileParallelism: false,
    setupFiles: ["./src/test/setup.ts"],
    globalSetup: ["test/globalSetup.ts"],
    include: ["test/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
  },
})

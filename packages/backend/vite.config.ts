import { configDefaults, defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  resolve: {
    alias: {
      "@obsidion/sdk": path.resolve(__dirname, "../sdk/dist/index.js"),
    },
  },
  test: {
    include: ["**/*.test.{js,ts}"],
    // test/fpc are sandbox-bound integration suites; they run via `pnpm test:fpc` only.
    exclude: [...configDefaults.exclude, "test/fpc/**"],
    hookTimeout: 9999999,
    testTimeout: 9999999,
    deps: {
      inline: [/@obsidion\/sdk/],
    },
    server: {
      deps: {
        inline: [/@aztec\/accounts/],
      },
    },
  },
})

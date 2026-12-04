import { configDefaults, defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    // They need the running sandbox: `pnpm test:sandbox` runs them.
    exclude: [...configDefaults.exclude, "test/**/*.sandbox.test.ts"],
    setupFiles: ["./test/setup.ts"],
  },
  resolve: {
    conditions: ["source"],
    alias: {
      "@obsidion/web-ds": path.resolve(__dirname, "../design-system/src/index.ts"),
      // The boot's build-time profile and features; as under `vite dev`, a test bakes none.
      "virtual:baked-config-profile": path.resolve(
        __dirname,
        "test/fixtures/bakedConfigProfile.ts",
      ),
      "virtual:baked-features": path.resolve(__dirname, "test/fixtures/bakedFeatures.ts"),
    },
  },
  ssr: { resolve: { conditions: ["source"] } },
})

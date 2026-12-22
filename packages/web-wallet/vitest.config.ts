import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["./test/setup.ts"],
  },
  resolve: {
    conditions: ["source"],
    alias: {
      "@obsidion/web-ds": path.resolve(__dirname, "../design-system/src/index.ts"),
      "virtual:baked-config-profile": path.resolve(
        __dirname,
        "test/fixtures/bakedConfigProfile.ts",
      ),
      "virtual:baked-features": path.resolve(__dirname, "test/fixtures/bakedFeatures.ts"),
    },
  },
  ssr: { resolve: { conditions: ["source"] } },
})

import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
  },
  resolve: {
    alias: {
      "@obsidion/web-ds": path.resolve(__dirname, "../design-system/src/index.ts"),
    },
  },
})

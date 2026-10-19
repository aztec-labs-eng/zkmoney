import { defineConfig } from "vitest/config"

// Separate from vite.config.ts: vitest 2 types against vite 5 while the app builds on vite 6, and
// the unit tests are plain node, no React plugin needed.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
})

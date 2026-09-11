import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/pg/**/*.test.ts"],
    globalSetup: "./test/pg/setup.ts",
    fileParallelism: false,
  },
})

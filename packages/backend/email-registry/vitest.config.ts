import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    // Only use setup file for mailgun tests (they need Aztec mocks)
    // Other tests can import their own mocks as needed
    include: ["src/**/*.test.ts", "src/**/__tests__/**/*.test.ts"],
    exclude: ["**/node_modules/**", "**/dist/**"],
    // Longer timeout for database integration tests
    testTimeout: 30000,
    hookTimeout: 30000,
    // Run tests sequentially to avoid database conflicts
    pool: "forks",
    poolOptions: {
      forks: {
        singleFork: true,
        execArgv: ["--experimental-json-modules"],
      },
    },
    server: {
      deps: {
        inline: [/@aztec\/accounts/],
      },
    },
  },
})

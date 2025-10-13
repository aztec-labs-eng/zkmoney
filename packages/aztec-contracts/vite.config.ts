import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/**/*.test.{js,ts}", "scripts/**/*.test.{js,ts}"],
    hookTimeout: 9999999,
    testTimeout: 9999999,
    // Run tests sequentially
    pool: "forks",
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    fileParallelism: false,
    server: {
      deps: {
        inline: [/@zkpassport\/utils/, /@aztec/],
      },
    },
    // Suppress console output but keep test results visible
    onConsoleLog(log, type) {
      // Allow console logs if SHOW_CONSOLE_LOGS environment variable is set
      if (process.env.HIDE_CONSOLE_LOGS === "true") {
        return false // Suppress all console logs
      }
      return true // Allow console logs
    },
    // Setup global Buffer for tests
    setupFiles: ["./test/setup.ts"],
  },
  resolve: {
    alias: {
      buffer: "buffer",
    },
  },
})

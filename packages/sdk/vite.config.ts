import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    reporters: ["verbose"], // or 'basic', 'dot'
    include: ["test/**/*.test.{js,ts}", "scripts/**/*.test.{js,ts}", "src/**/*.test.{js,ts}"],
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
        inline: [/@zkpassport\/utils/, /@aztec\/accounts/],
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
  },
  resolve: {
    alias: {
      "src/types": path.resolve(__dirname, "../front-core/src/types"),
    },
  },
})

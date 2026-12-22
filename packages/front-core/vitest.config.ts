import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    exclude: ["test/testnet/**", "**/*.l1.test.ts", "**/node_modules/**", "**/dist/**"],
    pool: "forks",
    maxWorkers: 1,
    maxConcurrency: 1,
    environmentOptions: {
      jsdom: {
        resources: "usable",
      },
    },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      exclude: [
        "node_modules/",
        "test/",
        "**/*.d.ts",
        "**/*.config.ts",
        "**/*.config.js",
        "src/stories/**",
      ],
      thresholds: {
        lines: 50,
        branches: 75,
      },
    },
    deps: {
      optimizer: {
        client: {
          include: ["buffer"],
        },
      },
    },
  },
  resolve: {
    conditions: ["source"],
    alias: {
      src: path.resolve(__dirname, "./src"),
      buffer: "buffer",
      stream: "stream-browserify",
      crypto: "crypto-browserify",
    },
  },
  optimizeDeps: {
    include: ["buffer", "process"],
  },
})

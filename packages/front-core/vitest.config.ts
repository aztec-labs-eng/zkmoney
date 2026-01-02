import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./tests/setup.ts"],
    // Run tests sequentially to prevent React concurrent rendering issues
    pool: "forks",
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    // Limit concurrency to 1 to ensure tests run sequentially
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
        "tests/",
        "**/*.d.ts",
        "**/*.config.ts",
        "**/*.config.js",
        "src/stories/**",
      ],
    },
    deps: {
      optimizer: {
        web: {
          include: ["buffer"],
        },
      },
    },
  },
  resolve: {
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

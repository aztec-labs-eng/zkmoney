import { resolve } from "node:path"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    // front-core's dist emits its internal `src/*` path alias verbatim; see tsconfig paths.
    alias: { src: resolve(__dirname, "../../front-core/dist") },
  },
  test: {
    globals: true,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})

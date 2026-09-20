import { defineConfig } from "vitest/config"
import base from "./vitest.config"

// Sandbox-free tests proven from a fresh Vitest process after the declared workspace dependencies
// have been built. Source-colocated tests are unit tests by ownership; tests elsewhere opt in with
// the `.unit.test.ts` suffix. A new unit test is therefore collected by convention, never by adding
// its individual path here.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ["src/**/*.test.ts", "test/**/*.unit.test.ts", "scripts/**/*.unit.test.ts"],
    exclude: [],
    hookTimeout: 10_000,
    testTimeout: 10_000,
  },
})

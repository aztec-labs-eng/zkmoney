import { defineConfig } from "vitest/config"

// Kept separate from vite.config.ts: importing the React plugin there pulls
// Vite's types, which clash with Vitest's bundled Vite types when `test` is on
// the same config. Vitest transforms .tsx via esbuild (tsconfig `jsx:
// react-jsx`), so the React plugin isn't needed for the jsdom component tests.
export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./vitest.setup.ts"],
  },
})

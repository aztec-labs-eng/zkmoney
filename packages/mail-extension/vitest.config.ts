import { defineConfig } from "vitest/config"

/**
 * `*.node.test.ts` files prove against the compiled invoice tree, which takes minutes and needs
 * the circuits built. They stay out of the default run and go behind `pnpm test:prove`, so
 * `pnpm test` remains something worth running on every edit.
 */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      // Named rather than a glob, so `pnpm test:prove <file>` can still select one.
      ...(process.env.PROVE ? [] : ["**/*.node.test.ts"]),
    ],
  },
})

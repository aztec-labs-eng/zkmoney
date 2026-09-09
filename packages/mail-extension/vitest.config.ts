import { defineConfig } from "vitest/config"

/**
 * `*.node.test.ts` files prove against the compiled invoice tree, which takes minutes and needs
 * the circuits built. They stay out of the default run and go behind `pnpm test:prove`, so
 * `pnpm test` remains something worth running on every edit. `*.e2e.test.ts` is the demo chain,
 * behind `pnpm e2e`, for the same reason and at ten times the cost.
 */
export default defineConfig({
  test: {
    // The demo prints a transcript, and vitest's per-batch "stdout |" banners cut it up.
    disableConsoleIntercept: Boolean(process.env.E2E),
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      // Named rather than a glob, so `pnpm test:prove <file>` can still select one.
      ...(process.env.PROVE ? [] : ["**/*.node.test.ts"]),
      // The end-to-end demo, which proves and talks to a webhook sink. `pnpm e2e`.
      ...(process.env.E2E ? [] : ["**/*.e2e.test.ts"]),
    ],
  },
})

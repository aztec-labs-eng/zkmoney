import { defineConfig } from "vitest/config"

/** Suites that boot the plugin against a live zk.money network. Not part of the canonical `test`. */
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["live/**/*.live.test.ts"],
    testTimeout: 30 * 60_000,
    hookTimeout: 30 * 60_000,
    // The PXE's lazy entry imports contract and circuit artifacts as JSON without import attributes,
    // which only a bundler loads; Vite stands in for the browser bundle here.
    server: { deps: { inline: [/@kohaku-eth\//, /@aztec-labs\//] } },
  },
})

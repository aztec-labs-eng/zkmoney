import { defineConfig } from "vitest/config"

// The tests that need the running sandbox (`pnpm sandbox:up`). Each file fails where it reads the
// sandbox's config when the sandbox is down. They share one chain, so the files run in turn.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/**/*.sandbox.test.ts"],
    environment: "node",
    hookTimeout: 600_000,
    testTimeout: 600_000,
    fileParallelism: false,
    // Its JSON artifact imports carry no import attribute, which node's loader requires.
    server: { deps: { inline: [/@aztec-labs\/accounts/] } },
  },
})

import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/**/*.sandbox.test.ts"],
    environment: "node",
    hookTimeout: 600_000,
    testTimeout: 600_000,
    fileParallelism: false,
    server: { deps: { inline: [/@aztec-labs\/accounts/] } },
  },
})

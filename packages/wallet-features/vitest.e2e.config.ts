import { defineConfig } from "vitest/config"

// Card System e2e: needs a running card-api, an Aztec node and the fixture module of the e2e stack
// (see test/e2e/cardClient.e2e.ts). Not part of `pnpm test`.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/e2e/**/*.e2e.ts"],
    environment: "node",
    testTimeout: 30 * 60_000,
    hookTimeout: 30 * 60_000,
    // Raw-JSON ESM imports inside @aztec-labs/accounts need vite's transform (as in the sdk's config).
    server: { deps: { inline: [/@aztec-labs\/accounts/] } },
  },
})

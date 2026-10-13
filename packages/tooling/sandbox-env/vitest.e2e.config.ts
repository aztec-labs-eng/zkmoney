import { defineConfig } from "vitest/config"

// Sandbox e2e config: a live `pnpm sandbox:up` stack. Not part of `pnpm test`.
export default defineConfig({
  test: {
    include: ["test/**/*.e2e.ts"],
    environment: "node",
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    hookTimeout: 900_000,
    // Raw-JSON ESM imports inside @aztec/accounts need vite's transform (same as sdk's config).
    server: { deps: { inline: [/@aztec\/accounts/] } },
  },
})

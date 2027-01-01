import { createRequire } from "node:module"
import { configDefaults, defineConfig } from "vitest/config"

// The suites that start an L1 sim of their own, with no rollup. The files run one at a time. vitest.migration.config.ts
// extends this config for the migration suite, which starts its own anvil and Aztec node. The suites on the light node
// (*.light.test.ts) have their own config, vitest.light.config.ts. The setup file is Oxide's L1 fee setting.
// Upstream's e2e fixtures read the global `expect`. The workspace never builds bcrypto's native binding (the root's
// `neverBuiltDependencies`), so upstream's p2p stack, which loads bcrypto, takes its JavaScript backend.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "src/**/*.light.test.ts"],
    environment: "node",
    env: { NODE_BACKEND: "js" },
    globals: true,
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 300_000,
    setupFiles: [
      createRequire(import.meta.url).resolve("@oxide/end-to-end/dest/src/test_utils/l1_fee_env.js"),
    ],
  },
})

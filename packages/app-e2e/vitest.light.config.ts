import { createRequire } from "node:module"
import { defineConfig } from "vitest/config"

// The app suites that run on zk.money's light node (test_utils/rollup/light_rollup_setup.ts): an in-process Aztec node
// and L1 sim in each test file's process, with no anvil, so the files can run side by side. The setup file is Oxide's
// L1 fee setting, which the L1 deploys of Oxide's fixtures read.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["src/**/*.light.test.ts"],
    environment: "node",
    env: { NODE_BACKEND: "js" },
    globals: true,
    testTimeout: 300_000,
    hookTimeout: 300_000,
    setupFiles: [
      createRequire(import.meta.url).resolve("@oxide/end-to-end/dest/src/test_utils/l1_fee_env.js"),
    ],
  },
})

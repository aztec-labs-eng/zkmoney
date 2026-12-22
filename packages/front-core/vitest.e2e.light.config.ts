import { fileURLToPath } from "node:url"
import { defineConfig, mergeConfig } from "vitest/config"
import base from "./vitest.e2e.config"

export default mergeConfig(
  base,
  defineConfig({
    test: {
      globalSetup: [
        fileURLToPath(new URL("../sdk/test/lightnode/snapshot-dir.ts", import.meta.url)),
      ],
      setupFiles: [fileURLToPath(new URL("../sdk/test/lightnode/setup.ts", import.meta.url))],
      env: { LIGHT_NODE: "1" },
    },
  }),
)

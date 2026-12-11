import { defineConfig } from "vitest/config"
import { enclaveDefines } from "./src/enclaveDefines"

export default defineConfig({
  // The constants src/sitePlugin.ts defines for a build outside production.
  define: enclaveDefines("testnet"),
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: { include: ["test/**/*.test.ts"] },
})

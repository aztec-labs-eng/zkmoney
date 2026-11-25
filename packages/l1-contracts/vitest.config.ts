import { configDefaults, defineConfig } from "vitest/config"

// The canonical test: every unit test under src/. None needs Foundry, an L1 or the network.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude],
  },
})

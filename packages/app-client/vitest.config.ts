import { configDefaults, defineConfig } from "vitest/config"

// The canonical test: every unit test under src/ but the `.anvil.test.ts` suites, which start anvil
// (`pnpm test:anvil`, vitest.anvil.config.ts).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.anvil.test.ts"],
  },
})

import { configDefaults, defineConfig } from "vitest/config"

// The canonical test: every unit test under src/ but the `.live.test.ts` checks, which download the
// published OFAC list and run by hand (OXIDE_TEST_LIVE_SDN=1 pnpm exec vitest run <file>).
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.live.test.ts"],
  },
})

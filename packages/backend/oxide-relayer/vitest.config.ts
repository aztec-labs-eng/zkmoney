import { configDefaults, defineConfig } from "vitest/config"

// The canonical, environment-free suite. The *.anvil.test.ts files start a local anvil and run through
// vitest.anvil.config.ts (`pnpm test:anvil`). Files run one at a time, as oxide's jest --runInBand did.
export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["src/**/*.test.ts"],
    exclude: [...configDefaults.exclude, "**/*.anvil.test.ts"],
    fileParallelism: false,
  },
})

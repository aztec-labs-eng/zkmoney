import { configDefaults, defineConfig } from "vitest/config"

export default defineConfig({
  resolve: { conditions: ["source"] },
  ssr: { resolve: { conditions: ["source"] } },
  test: {
    include: ["test/**/*.test.ts"],
    // `.sandbox.test.ts` needs the running sandbox: `pnpm test:sandbox`.
    exclude: [...configDefaults.exclude, "test/**/*.sandbox.test.ts"],
    environment: "node",
  },
})

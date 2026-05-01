import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    environmentMatchGlobs: [
      ["test/contexts/**", "jsdom"],
      ["tests/components/**", "jsdom"],
    ],
    setupFiles: ["./test/setup.ts"],
    include: [
      "test/**/*.test.ts",
      "test/**/*.test.tsx",
      "tests/**/*.test.ts",
      "tests/**/*.test.tsx",
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "src": path.resolve(__dirname, "./src"),
      "@obsidion/front-core": path.resolve(__dirname, "../../front-core/dist/index.js"),
      "@obsidion/front-core-impl": path.resolve(__dirname, "../../front-core/dist/index.js"),
      "@obsidion/sdk": path.resolve(__dirname, "../../sdk/src/index.ts"),
      "@obsidion/sdk-impl": path.resolve(__dirname, "../../sdk/src/index.ts"),
    },
  },
})

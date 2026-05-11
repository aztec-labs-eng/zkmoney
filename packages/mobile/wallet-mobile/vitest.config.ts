import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    environmentMatchGlobs: [
      ["test/bridge/**", "jsdom"],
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
      "@obsidion/front-core": path.resolve(__dirname, "./test/shims/frontCore.ts"),
      "@obsidion/front-core-impl": path.resolve(__dirname, "./test/shims/frontCore.ts"),
      "@obsidion/sdk": path.resolve(__dirname, "../../sdk/src/index.ts"),
      "@obsidion/sdk-impl": path.resolve(__dirname, "../../sdk/src/index.ts"),
      "@obsidion/react-native-keys": path.resolve(
        __dirname,
        "./test/shims/reactNativeKeys.ts",
      ),
      "react-native": path.resolve(__dirname, "./test/shims/reactNative.ts"),
    },
  },
})

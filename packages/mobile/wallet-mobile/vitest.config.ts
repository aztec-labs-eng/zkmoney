import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    environmentMatchGlobs: [
      ["test/bridge/**", "jsdom"],
      ["test/contexts/**", "jsdom"],
      ["test/components/**", "jsdom"],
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
      // Tests `vi.mock` heavy packages with factories, but Vite still has
      // to resolve the module ID before mocking can intercept — and CI
      // (ci-mobile.yml) only builds `@obsidion/core`, so compiled entries
      // for `@obsidion/proving-progress` (`packages/proving-progress/dist/`)
      // don't exist on the runner. Aliasing to source TS satisfies the
      // resolver; the mock factory makes the source content irrelevant
      // at evaluation time. `@obsidion/react-native-keys` is shimmed to
      // a throw-on-call stub instead of aliased to source — tests must
      // explicitly `vi.mock` the package if they need real behavior.
      "@obsidion/proving-progress": path.resolve(
        __dirname,
        "../../proving-progress/src/index.ts",
      ),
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

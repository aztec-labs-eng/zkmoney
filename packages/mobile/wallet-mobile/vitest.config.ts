import { defineConfig } from "vitest/config"
import path from "path"

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    // pnpm.overrides map @aztec/bb.js and friends to the RN JSI forks, whose
    // entries import bare `react-native` (Flow source — unparseable by Node).
    // Externalized modules load natively and skip the resolve.alias shims
    // below, so force every @aztec package (and the forks they pull) through
    // the transform pipeline where the aliases apply.
    server: {
      deps: {
        inline: [/@aztec\//, /noirc_abi_rn/, /acvm_rn_js/, /bb-rn\.js/],
      },
    },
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
      // The front-core test shim re-exports selected source files. Those files
      // still contain package-local `src/...` imports, so resolve bare `src`
      // through front-core rather than the mobile app during Vitest runs.
      "src": path.resolve(__dirname, "../../front-core/src"),
      // Tests `vi.mock` heavy packages with factories, but Vite still has
      // to resolve the module ID before mocking can intercept — and CI
      // (ci-mobile.yml) only builds `@obsidion/core`, so compiled entries
      // for `@obsidion/proving-progress` (`packages/proving-progress/dist/`)
      // don't exist on the runner. Aliasing to source TS satisfies the
      // resolver; the mock factory makes the source content irrelevant
      // at evaluation time. `@obsidion/react-native-keys` is shimmed to
      // a throw-on-call stub instead of aliased to source — tests must
      // explicitly `vi.mock` the package if they need real behavior.
      "@obsidion/proving-progress": path.resolve(__dirname, "../../proving-progress/src/index.ts"),
      // Same missing-dist story: CI never builds the config-profile leaf, whose package entry is
      // `dist/`. profileBoot's tests run the real helper (only `fetch` is injected), so this
      // resolves to source rather than being mocked away.
      "@obsidion/config-client": path.resolve(__dirname, "../../config-client/src/index.ts"),
      // front-core's manifest loader re-exports this leaf, whose package entry is also `dist/`.
      "@obsidion/oxide-manifest": path.resolve(__dirname, "../../oxide-manifest/src/index.ts"),
      // Same missing-dist story: these ship only ./dest entries, which the
      // mobile CI runner never builds. Resolve to source TS.
      "@obsidion/aztec-react-native-prover": path.resolve(
        __dirname,
        "../obsidion/aztec-react-native-prover/src/index.ts",
      ),
      "@obsidion/aztec-sqlite-store": path.resolve(
        __dirname,
        "../obsidion/aztec-sqlite-store/src/index.ts",
      ),
      "@obsidion/aztec-react-native-simulator": path.resolve(
        __dirname,
        "../obsidion/aztec-react-native-simulator/src/index.ts",
      ),
      "@obsidion/front-core": path.resolve(__dirname, "./test/shims/frontCore.ts"),
      "@obsidion/front-core-impl": path.resolve(__dirname, "./test/shims/frontCore.ts"),
      "@obsidion/contracts": path.resolve(__dirname, "./test/shims/contracts.ts"),
      // @oxide/l1-contracts isn't installed in the mobile workspace (Metro maps it
      // at bundle time; a mobile wrapper handles tsc). For Vitest, resolve the built
      // vendor output directly so the a1 onboarding hook + its tests can use the
      // oxide encoders without a workspace install. Subpath specifiers need their
      // own entry — this alias map matches exact IDs, so the barrel alias below
      // doesn't cover `@oxide/l1-contracts/<subpath>` (SDK source imports the narrow
      // oxide_portal subpath to keep the real Metro bundle from pulling every artifact).
      "@oxide/l1-contracts/oxide_portal.js": path.resolve(
        __dirname,
        "../../../vendor/oxide/yarn-project/l1-contracts/dest/oxide_portal.js",
      ),
      "@oxide/l1-contracts/legacy_sipa.js": path.resolve(
        __dirname,
        "../../../vendor/oxide/yarn-project/l1-contracts/dest/legacy_sipa.js",
      ),
      "@oxide/l1-contracts/sipa_recovery.js": path.resolve(
        __dirname,
        "../../../vendor/oxide/yarn-project/l1-contracts/dest/sipa_recovery.js",
      ),
      "@oxide/l1-contracts": path.resolve(
        __dirname,
        "../../../vendor/oxide/yarn-project/l1-contracts/dest/index.js",
      ),
      // Same exact-ID rule as above: the broadcast-tier encoder is a subpath of @oxide/oxide-lib,
      // which Metro maps declaratively but Vitest will not without its own entry.
      "@oxide/oxide-lib/l1_operation_calldata.js": path.resolve(
        __dirname,
        "../../../vendor/oxide/yarn-project/oxide-lib/dest/l1_operation_calldata.js",
      ),
      "@oxide/oxide-lib/field_bytes.js": path.resolve(
        __dirname,
        "../../../vendor/oxide/yarn-project/oxide-lib/dest/field_bytes.js",
      ),
      "@oxide/oxide-client/broadcaster_calls.js": path.resolve(
        __dirname,
        "../../../vendor/oxide/yarn-project/oxide-client/dest/broadcaster_calls.js",
      ),
      "@obsidion/sdk": path.resolve(__dirname, "../../sdk/src/index.ts"),
      "@obsidion/sdk-impl": path.resolve(__dirname, "../../sdk/src/index.ts"),
      // CI runs wallet-mobile tests without building the mobile foundation fork
      // (`dest/`). Package exports point at dest, so map every subpath to source.
      // Trailing `/` = Vite path-prefix match (`@aztec/foundation/log` → `src/log`).
      // Modules that touch Barretenberg at load time hit the `@aztec/bb.js` shim
      // below; tests that need real crypto behavior `vi.mock` the subpath.
      "@aztec/foundation/": path.resolve(__dirname, "../aztec/foundation/src") + "/",
      // The mobile foundation fork imports `@aztec/bb.js` at module load even
      // for pure-JS paths. Keep unit tests independent from bb-rn's generated
      // `dest/` and native Nitro bridge.
      "@aztec/bb.js": path.resolve(__dirname, "./test/shims/aztecBbJs.ts"),
      // Same missing-`dest/` story as bb.js: the acvm/noirc RN forks ship only
      // a `./dest` entry the mobile CI runner never builds. Shim so the resolver
      // is satisfied; tests needing real behavior `vi.mock` the package.
      "@aztec/noir-acvm_js": path.resolve(__dirname, "./test/shims/aztecNoirAcvm.ts"),
      "@aztec/noir-noirc_abi": path.resolve(__dirname, "./test/shims/aztecNoirNoircAbi.ts"),
      "@obsidion/react-native-keys": path.resolve(__dirname, "./test/shims/reactNativeKeys.ts"),
      // op-sqlite is externalized, so its `require("react-native")` bypasses the
      // react-native shim below and hits RN's Flow source. `SqliteStorageAdapter`
      // opens lazily, so a throw-on-call `open` keeps import-only paths safe.
      "@op-engineering/op-sqlite": path.resolve(__dirname, "./test/shims/opSqlite.ts"),
      "react-native": path.resolve(__dirname, "./test/shims/reactNative.ts"),
      // Bare `expo` boots a native runtime that references `__DEV__`; stub it so
      // wrappers fall back. Matches only `expo` / `expo/…`, not `expo-*`.
      "expo": path.resolve(__dirname, "./test/shims/expo.ts"),
    },
  },
})

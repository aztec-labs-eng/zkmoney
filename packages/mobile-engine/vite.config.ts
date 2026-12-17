import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { getPackageVersion } from "@aztec-labs/stdlib/update-checker"
import { metricsBuildTarget } from "@obsidion/metrics-policy/build"
import { selectWebPasskeyRpId } from "@obsidion/passkey-web"
import { defaultClientConditions, defineConfig, loadEnv, type Plugin } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"
import { passkeyRequest } from "./src/app/passkeyRequest"
import { signedRequests } from "./src/protocol/signing"

const require = createRequire(import.meta.url)

// Shared memory needs these. The dev and preview servers send them here; in the app, the web
// view's scheme handler does.
const crossOriginIsolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
}

// vite-plugin-node-polyfills#81: the plugin's bare shim imports do not resolve from another
// workspace package's dist under pnpm's layout.
const shimResolveFix: Plugin = {
  name: "node-polyfills-shim-resolve-fix",
  resolveId(source, _importer, options) {
    // The dep optimizer records an absolute path as an entry it cannot bundle.
    if ((options as { scan?: boolean } | undefined)?.scan) return undefined
    if (/^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.test(source)) {
      return require.resolve(source).replace(/dist\/index\.cjs$/, "dist/index.js")
    }
  },
}

// sqlite3mc finds its wasm at run time, as `assets/sqlite3.wasm` beside its own chunk, so the
// bundler never sees it. The build leaves out the async proxy worker of SQLite's own OPFS VFSes.
// The stores use the SAH pool VFS, and in a page with shared memory SQLite would start that worker
// for two VFSes in each store's worker, which slowed each store's open on Android by 0.2 to 0.6 s.
// Without the script, SQLite skips those VFSes, as it does in a page without shared memory.
const sqliteRuntimeAssets: Plugin = {
  name: "sqlite-runtime-assets",
  apply: "build",
  generateBundle() {
    for (const file of ["sqlite3.wasm"]) {
      this.emitFile({
        type: "asset",
        fileName: `assets/${file}`,
        source: readFileSync(require.resolve(`@aztec-labs/sqlite3mc-wasm/vendor/jswasm/${file}`)),
      })
    }
  },
}

// The domain the build's passkeys belong to. Read when the config loads, so a mistyped environment
// fails before the build starts.
const passkeyRpId = (mode: string) =>
  selectWebPasskeyRpId(loadEnv(mode, import.meta.dirname, "VITE_"))

// The usage proxy the build reports to: the one of its tier (VITE_METRICS_ENVIRONMENT), whose origin
// the page names, since it posts from its own (internal-docs/mobile/README.md#usage-data-and-error-reports).
function checkUsageUrl(mode: string, command: string) {
  const { analyticsUrl } = metricsBuildTarget(
    loadEnv(mode, import.meta.dirname, "VITE_"),
    "wallet",
    command,
  )
  if (analyticsUrl.startsWith("/"))
    throw new Error(
      "VITE_ZKMONEY_API_URL must name the proxy's origin: the page posts from its own",
    )
}

// The app reads this file from its bundle to ask a passkey (internal-docs/mobile/README.md#signing-in).
function passkeyRequestAsset(rpId: string): Plugin {
  return {
    name: "passkey-request-asset",
    apply: "build",
    async generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "passkey.json",
        source: JSON.stringify(await passkeyRequest(rpId)),
      })
    },
  }
}

// The app's native module reads this file to know which requests may ask for a signature
// (internal-docs/mobile/README.md#signing-a-payment).
const signingPolicyAsset: Plugin = {
  name: "signing-policy-asset",
  apply: "build",
  generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "signing.json",
      source: JSON.stringify(signedRequests),
    })
  },
}

export default defineConfig(({ command, mode }) => {
  checkUsageUrl(mode, command)
  return {
    define: {
      // Aztec reads the log level when its modules load.
      "process.env.LOG_LEVEL": JSON.stringify(process.env.PXE_LOG_LEVEL ?? "info"),
      // The kv-store patch's test switch (internal-docs/conventions/dependency-patches.md), off in this bundle.
      "globalThis.__KV_SKIP_VALUE_HASH": "false",
      "__PAGE_BUILD__": JSON.stringify(`${new Date().toISOString().slice(0, 16)}Z`),
      // The page asks the app for the native prover of its own Aztec version.
      "__AZTEC_MAJOR__": JSON.stringify(getPackageVersion().split(".")[0]),
      // The page creates its passkeys under the domain the app's `passkey.json` names.
      "__PASSKEY_RP_ID__": JSON.stringify(passkeyRpId(mode)),
    },
    plugins: [
      nodePolyfills({ include: ["buffer", "assert", "util", "path"] }),
      shimResolveFix,
      sqliteRuntimeAssets,
      passkeyRequestAsset(passkeyRpId(mode)),
      signingPolicyAsset,
    ],
    server: { headers: crossOriginIsolation },
    preview: { headers: crossOriginIsolation },
    resolve: {
      // The dev server reads workspace packages from their source; a build reads their dist.
      ...(command === "serve" ? { conditions: ["source", ...defaultClientConditions] } : {}),
      alias: {
        "@crate-crypto/node-eth-kzg": path.resolve(
          import.meta.dirname,
          "src/shims/node-eth-kzg.ts",
        ),
        "node:module": path.resolve(import.meta.dirname, "src/shims/node-module.ts"),
      },
    },
  }
})

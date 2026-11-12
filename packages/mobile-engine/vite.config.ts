import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { defaultClientConditions, defineConfig, type Plugin } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"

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

// sqlite3mc finds its wasm and its OPFS worker at run time, as `assets/<file>` beside its own
// chunk, so the bundler never sees them.
const sqliteRuntimeAssets: Plugin = {
  name: "sqlite-runtime-assets",
  apply: "build",
  generateBundle() {
    for (const file of ["sqlite3.wasm", "sqlite3-opfs-async-proxy.js"]) {
      this.emitFile({
        type: "asset",
        fileName: `assets/${file}`,
        source: readFileSync(require.resolve(`@aztec-labs/sqlite3mc-wasm/vendor/jswasm/${file}`)),
      })
    }
  },
}

export default defineConfig(({ command }) => ({
  define: {
    // Aztec reads the log level when its modules load.
    "process.env.LOG_LEVEL": JSON.stringify(process.env.PXE_LOG_LEVEL ?? "info"),
    // The kv-store patch's test switch (docs/conventions/dependency-patches.md), off in this bundle.
    "globalThis.__KV_SKIP_VALUE_HASH": "false",
    "__PAGE_BUILD__": JSON.stringify(`${new Date().toISOString().slice(0, 16)}Z`),
  },
  plugins: [
    nodePolyfills({ include: ["buffer", "assert", "util", "path"] }),
    shimResolveFix,
    sqliteRuntimeAssets,
  ],
  server: { headers: crossOriginIsolation },
  preview: { headers: crossOriginIsolation },
  resolve: {
    // The dev server reads workspace packages from their source; a build reads their dist.
    ...(command === "serve" ? { conditions: ["source", ...defaultClientConditions] } : {}),
    alias: {
      "@crate-crypto/node-eth-kzg": path.resolve(import.meta.dirname, "src/shims/node-eth-kzg.ts"),
      "node:module": path.resolve(import.meta.dirname, "src/shims/node-module.ts"),
    },
  },
}))

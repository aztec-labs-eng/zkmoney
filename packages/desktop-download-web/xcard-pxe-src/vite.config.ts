// Builds the X card PXE probe with the wallet's toolchain: copy this folder to packages/web-wallet/xcard-pxe, then
// `npx vite build --config xcard-pxe/vite.config.ts` from packages/web-wallet. The output is committed under public/xcard/pxe.
import { readFileSync, realpathSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { defineConfig, type Plugin } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"
import { bbWasmAsset } from "../bbWasmAsset.js"

const require = createRequire(import.meta.url)

const shimResolveFix: Plugin = {
  name: "node-polyfills-shim-resolve-fix",
  resolveId(source, _importer, options) {
    if ((options as { scan?: boolean } | undefined)?.scan) return undefined
    if (/^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.test(source)) {
      return require.resolve(source).replace(/dist\/index\.cjs$/, "dist/index.js")
    }
  },
}

const sqliteRuntimeAssets: Plugin = {
  name: "sqlite-runtime-assets",
  apply: "build",
  generateBundle() {
    for (const file of ["sqlite3.wasm", "sqlite3-opfs-async-proxy.js"]) {
      this.emitFile({
        type: "asset",
        fileName: `assets/${file}`,
        source: readFileSync(require.resolve(`@aztec/sqlite3mc-wasm/vendor/jswasm/${file}`)),
      })
    }
  },
}

export default defineConfig({
  root: __dirname,
  base: "/xcard/pxe/",
  define: { "process.env.LOG_LEVEL": JSON.stringify("warn") },
  plugins: [nodePolyfills({ include: ["buffer", "assert", "util"] }), shimResolveFix, sqliteRuntimeAssets, bbWasmAsset()],
  resolve: {
    alias: {
      "@aztec/pxe/client/lazy": path.join(
        realpathSync(path.resolve(__dirname, "../../sdk/node_modules/@aztec/pxe")),
        "dest/entrypoints/client/lazy/index.js",
      ),
      "@crate-crypto/node-eth-kzg": path.resolve(__dirname, "../src/shims/node-eth-kzg.ts"),
    },
  },
  build: {
    outDir: path.resolve(__dirname, "../../desktop-download-web/public/xcard/pxe"),
    emptyOutDir: true,
  },
})

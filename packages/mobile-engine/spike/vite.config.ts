import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { defineConfig, type Plugin } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"

const require = createRequire(import.meta.url)
const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" }

// As the page's own vite.config.ts: sqlite3mc finds these beside its chunk at run time.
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

export default defineConfig({
  root: import.meta.dirname,
  define: { "globalThis.__KV_SKIP_VALUE_HASH": "false", "process.env.LOG_LEVEL": JSON.stringify("warn") },
  plugins: [nodePolyfills({ include: ["buffer", "assert", "util", "path"] }), sqliteRuntimeAssets],
  build: { outDir: "dist", emptyOutDir: true },
  preview: { headers, port: 4199, strictPort: true },
})

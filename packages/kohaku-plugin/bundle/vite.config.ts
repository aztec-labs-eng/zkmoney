import { createRequire } from "node:module"
import path from "node:path"
import { defineConfig, type Plugin } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"

const require = createRequire(import.meta.url)

/** vite-plugin-node-polyfills#81: its shim specifiers do not resolve from other packages under pnpm. */
const shimResolveFix: Plugin = {
  name: "node-polyfills-shim-resolve-fix",
  resolveId(source, _importer, options) {
    if ((options as { scan?: boolean } | undefined)?.scan) return undefined
    if (/^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.test(source)) {
      return require.resolve(source).replace(/dist\/index\.cjs$/, "dist/index.js")
    }
  },
}

/** A browser build of the plugin's public entry, for its size alone. */
export default defineConfig({
  root: __dirname,
  logLevel: "warn",
  define: { "process.env.LOG_LEVEL": JSON.stringify("info") },
  plugins: [nodePolyfills({ include: ["buffer", "assert", "util", "path"] }), shimResolveFix],
  resolve: {
    alias: {
      "@crate-crypto/node-eth-kzg": path.resolve(__dirname, "shims/node-eth-kzg.ts"),
      "node:module": path.resolve(__dirname, "shims/node-module.ts"),
    },
  },
  build: {
    outDir: process.env.BUNDLE_OUT ?? path.resolve(__dirname, "dist"),
    emptyOutDir: true,
    manifest: true,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 1e9,
  },
})

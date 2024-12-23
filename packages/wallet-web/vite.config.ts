import path from "path"
import { defineConfig } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"
import resolve from "vite-plugin-resolve"
import wasm from "vite-plugin-wasm"
import topLevelAwait from "vite-plugin-top-level-await"

const aztecVersion = "0.67.0"

// https://github.com/AztecProtocol/aztec-packages/blob/master/boxes/boxes/vite/vite.config.ts
export default defineConfig({
  plugins: [
    wasm(),
    process.env.NODE_ENV === "production"
      ? /** @type {any} */ resolve({
          "@aztec/bb.js": `export * from "https://unpkg.com/@aztec/bb.js@${aztecVersion}/dest/browser/index.js"`,
        })
      : undefined,
    nodePolyfills({ protocolImports: true }),
    topLevelAwait(),
  ].filter(Boolean),
  resolve: {
    alias: {
      "fs/promises": "node:fs/promises",
      "fs": "node:fs",
      "path": "node:path",
      "src": path.resolve(__dirname, "src"),
    },
  },
  build: {
    target: "esnext",
    sourcemap: true,
    minify: false,
  },
  base: "/",
  optimizeDeps: {
    esbuildOptions: {
      target: "esnext",
      sourcemap: true,
      minify: false,
    },
    exclude: ["@noir-lang/acvm_js", "@noir-lang/noirc_abi", "@aztec/bb-prover"],
  },
  server: {
    watch: {
      ignored: ["**/node_modules/**", "**/.git/**"],
    },
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
})

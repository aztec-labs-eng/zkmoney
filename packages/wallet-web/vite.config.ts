import path from "path"
import { defineConfig } from "vite"
import { nodePolyfills } from "vite-plugin-node-polyfills"
import resolve from "vite-plugin-resolve"
import wasm from "vite-plugin-wasm"
import { visualizer } from "rollup-plugin-visualizer"

const aztecVersion = "0.72.1"

export default defineConfig({
  plugins: [
    wasm(),
    process.env.NODE_ENV === "production"
      ? /** @type {any} */ resolve({
          "@aztec/bb.js": `export * from "https://unpkg.com/@aztec/bb.js@${aztecVersion}/dest/browser/index.js"`,
        })
      : undefined,
    nodePolyfills({
      protocolImports: true,
    }),
    visualizer({
      filename: "dist/stats.html",
      open: true,
      gzipSize: true,
      brotliSize: true,
    }),
  ].filter(Boolean),
  resolve: {
    alias: {
      "fs/promises": "node:fs/promises",
      "fs": "node:fs",
      "path": "node:path",
      "src": path.resolve(__dirname, "src"),
    },
  },
  base: "/",
  optimizeDeps: {
    exclude: [
      "@noir-lang/acvm_js",
      "@noir-lang/noirc_abi",
      "@aztec/bb-prover",
      "chunk-J6BP4T6G",
      "chunk-BBYGWKBD",
    ],
  },
  server: {
    watch: {
      ignored: ["**/node_modules/**", "**/.git/**"],
    },
  },
  build: {
    rollupOptions: {
      output: {
        // split chunks to improve performance at run-time
        manualChunks: (id) => {
          if (id.includes("kernel_account-KernelAccount.json")) {
            return "kernel-account-artifact" // Creates a separate chunk
          }

          if (id.includes("ecdsa_k256_authenticator-EcdsaK256Module.json")) {
            return "ecdsa-k256-module-artifact" // Creates a separate chunk
          }

          if (id.includes("webauthn_authenticator-WebauthnModule.json")) {
            return "webauthn-module-artifact" // Creates a separate chunk
          }

          if (id.includes("fpc_contract-FPC_Sponsor_Once.json")) {
            return "fpc-contract-artifact" // Creates a separate chunk
          }

          if (id.includes("obsidion_sponsor-ObsidionSponsor.json")) {
            return "obsidion-sponsor-artifact" // Creates a separate chunk
          }
        },
      },
    },
  },
})

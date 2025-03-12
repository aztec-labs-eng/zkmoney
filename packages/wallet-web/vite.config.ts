import path from "path"
import { defineConfig } from "vite"
import { nodePolyfills, PolyfillOptions } from "vite-plugin-node-polyfills"
import { visualizer } from "rollup-plugin-visualizer"
import fs from "fs"

const nodePolyfillsFix = (options?: PolyfillOptions | undefined): Plugin => {
  return {
    ...nodePolyfills(options),
    /* @ts-expect-error - This is a workaround to fix the type error */
    resolveId(source: string) {
      const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.exec(source)
      if (m) {
        return `node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`
      }
    },
  }
}

const chunkMappings: { pattern: string; chunkName: string }[] = [
  { pattern: "kernel_account-KernelAccount.json", chunkName: "kernel-account-artifact" },
  { pattern: "webauthn_authenticator-WebauthnModule.json", chunkName: "webauthn-module-artifact" },
  { pattern: "ecdsa_k256_authenticator-EcdsaK256Module.json", chunkName: "ecdsa-module-artifact" },
  { pattern: "FeeJuice.json", chunkName: "fee-juice-artifact" },
  { pattern: "fpc_contract-FPC_Sponsor_Once.json", chunkName: "fpc-contract-artifact" },
  { pattern: "obsidion_sponsor-ObsidionSponsor.json", chunkName: "obsidion-sponsor-artifact" },
]

export default defineConfig({
  plugins: [
    nodePolyfillsFix({ protocolImports: true }),
    visualizer({
      filename: "dist/stats.html",
      open: true,
      gzipSize: true,
      brotliSize: true,
    }),
  ],
  resolve: {
    alias: {
      src: path.resolve(__dirname, "src"),
    },
  },
  base: "/",
  optimizeDeps: {
    exclude: ["@noir-lang/acvm_js", "@noir-lang/noirc_abi", "@aztec/bb-prover"],
    include: ["@zkpassport/poseidon2"],
  },
  server: {
    port: 5173,
    // https: {
    //   key: fs.readFileSync("./localhost-key.pem"),
    //   cert: fs.readFileSync("./localhost.pem"),
    // },
  },

  build: {
    rollupOptions: {
      output: {
        // split chunks to improve performance at run-time
        manualChunks: (id) => {
          const mapping = chunkMappings.find((mapping) => id.includes(mapping.pattern))
          return mapping ? mapping.chunkName : undefined
        },
      },
    },
  },
})

import path from "path"
import { defineConfig } from "vite"
import { nodePolyfills, PolyfillOptions } from "vite-plugin-node-polyfills"
import { visualizer } from "rollup-plugin-visualizer"
import { viteStaticCopy } from "vite-plugin-static-copy"

const nodePolyfillsFix = (options?: PolyfillOptions | undefined): Plugin => {
  return {
    ...nodePolyfills(options),
    /* @ts-ignore */
    resolveId(source: string) {
      const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.exec(source)
      if (m) {
        return `node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`
      }
    },
  }
}

export default defineConfig({
  logLevel: "error",
  plugins: [
    nodePolyfillsFix({ include: ["buffer", "process", "path", "events"] }),
    visualizer({
      filename: "dist/stats.html",
      open: true,
      gzipSize: true,
      brotliSize: true,
    }),
    viteStaticCopy({
      targets: [
        {
          src: "node_modules/@aztec/aztec.js/dest/*.wasm.gz",
          dest: "./", // or wherever you want
        },
      ],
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
  },
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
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

          if (id.includes("webauthn_authenticator-WebauthnModule.json")) {
            return "webauthn-module-artifact" // Creates a separate chunk
          }

          if (id.includes("ecdsa_k256_authenticator-EcdsaK256Module.json")) {
            return "ecdsa-module-artifact" // Creates a separate chunk
          }
        },
      },
    },
  },
})

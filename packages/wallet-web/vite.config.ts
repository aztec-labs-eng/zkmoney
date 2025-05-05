import path from "path"
import { defineConfig, Plugin } from "vite"
import { nodePolyfills, PolyfillOptions } from "vite-plugin-node-polyfills"
import { visualizer } from "rollup-plugin-visualizer"

const nodePolyfillsFix = (options?: PolyfillOptions | undefined): Plugin => {
  return {
    ...nodePolyfills(options),
    resolveId(source: string) {
      const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.exec(source)
      if (m) {
        return `node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`
      }
    },
  }
}

// Custom plugin: force WASM requests to load from /wasm/ folder in dev mode
function rewriteWasmRequest(): Plugin {
  return {
    name: "rewrite-wasm-request",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // If the library tries to fetch this exact .wasm path:
        if (req.url?.includes("node_modules/.vite/deps/noirc_abi_wasm_bg.wasm")) {
          // Rewrite the request to your public folder asset
          req.url = "/noirc_abi_wasm_bg.wasm"
        }
        if (req.url?.includes("node_modules/.vite/deps/acvm_js_bg.wasm")) {
          // Rewrite the request to your public folder asset
          req.url = "/acvm_js_bg.wasm"
        }
        next()
      })
    },
  }
}

//Handle missing chunk files
function handleMissingChunks(): Plugin {
  return {
    name: "handle-missing-chunks",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // Check if the request is for a missing chunk file - expanded pattern matching
        if (
          (req.url?.includes("/chunk-") || req.url?.includes("node_modules/.vite/deps/chunk-")) &&
          req.url?.endsWith(".js")
        ) {
          console.log(`Redirecting chunk request: ${req.url}`)
          // Redirect to the main bundle instead
          req.url = "/@vite/client"
        }
        next()
      })
    },
  }
}

// Handle iframe route
function handleiFrameRoute(): Plugin {
  return {
    name: "handle-iframe-route",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === "/iframe") {
          req.url = "/iframe.html"
        }
        next()
      })
    },
  }
}

function addCorsHeaders(): Plugin {
  return {
    name: "add-cors-headers",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith("/iframe") || req.url?.startsWith("/apps")) {
          // For iframe routes, allow embedding
          // res.setHeader("X-Frame-Options", "ALLOWALL")
        } else {
          res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
          res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
          // Set X-Frame-Options to deny for non-iframe routes
          res.setHeader("X-Frame-Options", "DENY")
        }
        next()
      })
    },
  }
}

const chunkMappings: { pattern: string; chunkName: string }[] = [
  { pattern: "kernel_account-KernelAccount.json", chunkName: "kernel-account-artifact" },
  { pattern: "webauthn_authenticator-WebauthnModule.json", chunkName: "webauthn-module-artifact" },
  { pattern: "ecdsa_k256_authenticator-EcdsaK256Module.json", chunkName: "ecdsa-module-artifact" },
  { pattern: "fee_juice_contract-FeeJuice.json", chunkName: "fee-juice-artifact" },
  {
    pattern: "obsidion_deployer_fpc-ObsidionDeployerFPC.json",
    chunkName: "obsidion-deployer-fpc-artifact",
  },
  {
    pattern: "schnorr_account_contract-SchnorrAccount.json",
    chunkName: "schnorr-account-artifact",
  },
  { pattern: "email_registry-EmailRegistry.json", chunkName: "email-registry-artifact" },
  { pattern: "identity_registry-IdentityRegistry.json", chunkName: "identity-registry-artifact" },
  { pattern: "dev_authenticator-DevModule.json", chunkName: "dev-module-artifact" },
  { pattern: "sponsored_fpc_contract-SponsoredFPC.json", chunkName: "sponsored-fpc-artifact" },
]
export default defineConfig(() => {
  const isDev = process.env.NODE_ENV === "development"
  console.log("isDev", isDev)
  return {
    plugins: [
      nodePolyfillsFix({ protocolImports: true }),
      visualizer({
        filename: "dist/stats.html",
        open: true,
        gzipSize: true,
        brotliSize: true,
      }),
      // Only add our WASM path rewriting plugin in dev
      isDev && rewriteWasmRequest(),
      // Add the new plugin to handle missing chunks in dev mode
      isDev && handleMissingChunks(),
      // handleiFrameRoute(),
      addCorsHeaders(),
    ].filter(Boolean),
    resolve: {
      alias: {
        src: path.resolve(__dirname, "src"),
      },
    },
    base: "/",
    optimizeDeps: {
      exclude: ["@noir-lang/acvm_js", "@noir-lang/noirc_abi", "chunk-KC4URNXD", "chunk-ISIHFZN7"],
      //these chucks are causing issues with loading the app
      include: ["@zkpassport/poseidon2", "@aztec/aztec.js"],
    },
    server: {
      port: 5173,
      // allowedHosts: ["obsidion"],
      allowedHosts: ["obsidion", "fb28-94-174-238-188.ngrok-free.app"],
    },
    build: {
      commonjsOptions: {
        transformMixedEsModules: true,
      },
      rollupOptions: {
        output: {
          manualChunks: (id) => {
            const mapping = chunkMappings.find((mapping) => id.includes(mapping.pattern))
            return mapping ? mapping.chunkName : undefined
          },
        },
      },
    },
  }
})

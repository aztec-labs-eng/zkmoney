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

function addCorsHeaders(): Plugin {
  return {
    name: "add-cors-headers",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith("/apps")) {
          res.setHeader("Cross-Origin-Resource-Policy", "cross-origin")
        } else {
          // Headers needed for multithreaded WASM to work
          res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
          res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
          res.setHeader("X-Frame-Options", "DENY")
        }
        next()
      })
    },
  }
}

// function dynamicAppCors(): Plugin {
//   return {
//     name: "vite:dynamic-app-cors",
//     configureServer(server) {
//       // flag controlling whether we lift the iframe restrictions
//       let liftIframeRestrictions = false

//       // 1) middleware to apply headers per‐request
//       server.middlewares.use((req, res, next) => {
//         // console.log("req", req)
//         console.log("req.url", req.url)
//         console.log("req.url?.startsWith('/apps')", req.url?.startsWith("/apps"))
//         console.log("liftIframeRestrictions in middleware", liftIframeRestrictions)

//         //   console.log("req.url", req.url)
//         // console.log("liftIframeRestrictions", liftIframeRestrictions)
//         if (liftIframeRestrictions) {
//           console.log("setting headers for /apps")
//           // for /apps: remove same-origin/require-corp
//           res.setHeader("Cross-Origin-Resource-Policy", "cross-origin")
//           // no COOP/COEP, no X-Frame-Options
//         } else {
//           console.log("setting headers for non-apps")
//           // everywhere else (and when !liftIframeRestrictions)
//           res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
//           res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
//           res.setHeader("X-Frame-Options", "DENY")
//         }
//         next()
//       })

//       // 2) listen for HMR WS messages from the client
//       // server.ws.on("message", (data) => {
//       //   console.log("data", data)
//       //   // let msg: any
//       //   // try {
//       //   //   msg = JSON.parse(raw)
//       //   //   console.log("msg", msg)
//       //   // } catch {
//       //   //   console.log("error parsing msg", raw)
//       //   //   return
//       //   // }
//       //   // if (msg.type === "toggle-app-iframe" && typeof msg.enable === "boolean") {
//       //   //   liftIframeRestrictions = msg.enable
//       //   //   console.log(`[vite:dynamic-app-cors] liftIframeRestrictions → ${liftIframeRestrictions}`)
//       //   // }
//       //   if (data.type === "toggle-app-iframe" && typeof data.data?.enable === "boolean") {
//       //     liftIframeRestrictions = data.data.enable
//       //     console.log(`[vite:dynamic-app-cors] liftIframeRestrictions → ${liftIframeRestrictions}`)
//       //   }
//       // })
//       server.hot.on("toggle-app-iframe", (data) => {
//         console.log("[HMR] Received toggle-app-iframe event:", data)
//         if (typeof data.enable === "boolean") {
//           liftIframeRestrictions = data.enable
//           console.log(`[vite:dynamic-app-cors] liftIframeRestrictions → ${liftIframeRestrictions}`)
//         }
//       })
//     },
//   }
// }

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
      addCorsHeaders(),
      //dynamicAppCors(),
    ].filter(Boolean),
    resolve: {
      alias: {
        src: path.resolve(__dirname, "src"),
      },
    },
    base: "/",
    optimizeDeps: {
      // Vite has issues in dev mode with .wasm and worker files
      // https://github.com/vitejs/vite/issues/11672
      // https://github.com/vitejs/vite/issues/15618
      // https://github.com/vitejs/vite/issues/15618
      // These dependencies have to also be included in devDependencies for this to work!
      exclude: ["@aztec/bb.js", "@aztec/noir-noirc_abi", "@aztec/noir-acvm_js"],
    },
    server: {
      port: 5173,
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

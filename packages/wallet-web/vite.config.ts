import path from "path"
import { defineConfig, loadEnv, Plugin } from "vite"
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
      // if (source === "pino" || source === "pino/browser") {
      //   return require.resolve("pino/browser")
      // }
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

export default defineConfig(() => {
  console.log("process.env.NODE_ENV", process.env.NODE_ENV)
  const isDev = process.env.NODE_ENV === "development"

  return {
    plugins: [
      nodePolyfillsFix({ protocolImports: true }),
      //  nodePolyfillsFix({ include: ["buffer", "path", "process", "events", "crypto"] }),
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
        // pino: "pino/browser",
      },
      // dedupe: ["pino"],
    },
    define: {
      // ...(isDev
      //   ? {
      //       "process.env": JSON.stringify({
      //         LOG_LEVEL: "verbose",
      //       }),
      //     }
      //   : {}),
    },
    base: "/",
    optimizeDeps: {
      // Vite has issues in dev mode with .wasm and worker files
      // https://github.com/vitejs/vite/issues/11672
      // https://github.com/vitejs/vite/issues/15618
      // https://github.com/vitejs/vite/issues/15618
      // These dependencies have to also be included in devDependencies for this to work!
      // exclude: ["@aztec/bb.js", "@aztec/noir-noirc_abi", "@aztec/noir-acvm_js"],
      exclude: ["@aztec/noir-noirc_abi", "@aztec/noir-acvm_js"],
      // exclude: ["@aztec/noir-noirc_abi"],
      // exclude: ["@aztec/noir-acvm_js"],
      // exclude: ["@aztec/noir-noirc_abi", "@aztec/noir-acvm_js"],
      // include: ["pino"],
    },
    server: {
      port: 5173,
    },
    build: {
      commonjsOptions: {
        //   include: [/node_modules\/pino/], // ensure CJS → ESM conversion
        //  transformMixedEsModules: true,
      },
    },
    ssr: {
      // noExternal: ["pino"], // if you ever SSR-bundle, don’t externalize it
    },
  }
})

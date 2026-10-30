import path from "path"
import react from "@vitejs/plugin-react-swc"
import { defaultClientConditions, defineConfig, type Plugin } from "vite"
import { nodePolyfills, type PolyfillOptions } from "vite-plugin-node-polyfills"

// https://github.com/davidmyersdev/vite-plugin-node-polyfills/issues/81
const nodePolyfillsFix = (options?: PolyfillOptions): Plugin => ({
  ...nodePolyfills(options),
  resolveId(source: string) {
    const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.exec(source)
    if (m) {
      return `./node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`
    }
  },
})

// Headers required for multi-threaded WASM (bb.js) to work
const addCorsHeaders = (): Plugin => ({
  name: "add-cors-headers",
  configureServer(server) {
    server.middlewares.use((_req, res, next) => {
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
      res.setHeader("Cross-Origin-Resource-Policy", "same-site")
      next()
    })
  },
  configurePreviewServer(server) {
    server.middlewares.use((_req, res, next) => {
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
      res.setHeader("Cross-Origin-Resource-Policy", "same-site")
      next()
    })
  },
})

// Strip `#!/usr/bin/env node` shebangs from bundled JS — rollup can't parse
// them. Some vendored oxide fixtures (e.g. tee-attestation/gen_test_attestation)
// compile to scripts with a shebang that gets pulled in transitively.
const stripShebang = (): Plugin => ({
  name: "strip-shebang",
  enforce: "pre",
  transform(code: string, id: string) {
    if (code.startsWith("#!")) {
      return { code: code.replace(/^#![^\n]*/, "//"), map: null }
    }
    return null
  },
})

export default defineConfig(({ command, mode }) => ({
  base: "./",
  optimizeDeps: {
    exclude: [
      "@aztec-foundation/bb.js",
      "@aztec-foundation/noir-acvm_js",
      "@aztec-foundation/noir-noirc_abi",
    ],
  },
  plugins: [
    stripShebang(),
    react(),
    nodePolyfillsFix({
      include: ["buffer", "path", "url", "tty", "events", "net", "util", "process", "crypto"],
    }),
    addCorsHeaders(),
  ],
  // The dev server and the tests read workspace packages from their source; a build reads their dist.
  // Vitest adds its own default conditions, so a test run sets only "source".
  ...(mode === "test" ? { ssr: { resolve: { conditions: ["source"] } } } : {}),
  resolve: {
    ...(command === "serve"
      ? { conditions: mode === "test" ? ["source"] : ["source", ...defaultClientConditions] }
      : {}),
    alias: {
      "src": path.resolve(__dirname, "src"),
      "util/types": "util",
      "fs/promises": path.resolve(__dirname, "src/mocks/fs-promises.ts"),
      "node:fs": path.resolve(__dirname, "src/mocks/fs-promises.ts"),
      "fs": path.resolve(__dirname, "src/mocks/fs-promises.ts"),
      "module": path.resolve(__dirname, "src/mocks/module.ts"),
      "node:module": path.resolve(__dirname, "src/mocks/module.ts"),
      "async_hooks": path.resolve(__dirname, "src/mocks/async_hooks.ts"),
      "node:async_hooks": path.resolve(__dirname, "src/mocks/async_hooks.ts"),
      "node:util": path.resolve(__dirname, "src/mocks/node-util.ts"),
      "os": path.resolve(__dirname, "src/mocks/os.ts"),
      "node:os": path.resolve(__dirname, "src/mocks/os.ts"),
      "child_process": path.resolve(__dirname, "src/mocks/child_process.ts"),
      "node:child_process": path.resolve(__dirname, "src/mocks/child_process.ts"),
    },
  },
  define: {
    "process.env": JSON.stringify({ LOG_LEVEL: process.env.LOG_LEVEL ?? "info" }),
  },
  build: {
    commonjsOptions: {
      include: [/node_modules/],
      transformMixedEsModules: true,
    },
    rollupOptions: {
      onwarn(warning, warn) {
        if (
          warning.code === "MISSING_EXPORT" &&
          warning.exporter?.includes("__vite-browser-external")
        ) {
          return
        }
        warn(warning)
      },
    },
  },
}))

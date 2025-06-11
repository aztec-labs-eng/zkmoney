import path from "path"
import { defineConfig, loadEnv, Plugin } from "vite"
import { nodePolyfills, PolyfillOptions } from "vite-plugin-node-polyfills"
import { visualizer } from "rollup-plugin-visualizer"
import commonjs from "@rollup/plugin-commonjs"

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

function fixPinoImports(): Plugin {
  return {
    name: "fix-pino-imports",
    transform(code, id) {
      // Transform pino named imports to work with browser build
      if (code.includes("import { pino } from 'pino'")) {
        return code.replace(
          /import\s*{\s*pino\s*}\s*from\s*['"]pino['"]/g,
          "import pino from 'pino'",
        )
      }
      return null
    },
  }
}

export default defineConfig(() => {
  console.log("process.env.NODE_ENV", process.env.NODE_ENV)
  const isDev = process.env.NODE_ENV === "development"

  return {
    plugins: [
      nodePolyfillsFix({ protocolImports: true }),
      commonjs({
        include: [/pino/, /node_modules/],
        defaultIsModuleExports: true,
      }),
      fixPinoImports(),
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
        // Force pino to use browser build
        pino: path.resolve(
          __dirname,
          "../../node_modules/.pnpm/pino@9.7.0/node_modules/pino/browser.js",
        ),
      },
      conditions: ["browser", "module", "import", "default"],
    },
    define: {
      // Fix pino import by defining it globally
      "import.meta.env.PINO_BROWSER": "true",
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
      exclude: ["@aztec/bb.js", "@aztec/noir-noirc_abi", "@aztec/noir-acvm_js"],
      include: ["pino", "pino/browser"],
      esbuildOptions: {
        // Force pino to be treated as CommonJS and transform to ES6
        mainFields: ["main", "module"],
      },
    },
    server: {
      port: 5173,
    },
    build: {
      commonjsOptions: {
        transformMixedEsModules: true,
        include: [/pino/, /node_modules/],
        namedExports: {
          "pino": ["pino", "default"],
          "pino/browser": ["pino", "default"],
        },
        defaultIsModuleExports: true,
      },
    },
  }
})

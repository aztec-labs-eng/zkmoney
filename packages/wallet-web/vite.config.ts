import path from "path"
import fs from "fs"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, Plugin, ResolvedConfig, loadEnv } from "vite"
import { nodePolyfills, PolyfillOptions } from "vite-plugin-node-polyfills"
import { visualizer } from "rollup-plugin-visualizer"

// Unfortunate, but needed due to https://github.com/davidmyersdev/vite-plugin-node-polyfills/issues/81
// Suspected to be because of the monorepo setup
const nodePolyfillsFix = (options?: PolyfillOptions | undefined): Plugin => {
  const plugin = nodePolyfills(options)
  return {
    ...nodePolyfills(options),
    /* @ts-ignore */
    resolveId(source: string) {
      const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.exec(source)
      if (m) {
        return `./node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`
      }
    },
  }
}

/**
 * Lightweight chunk size validator plugin
 * Checks chunk sizes after build completes and fails if limits are exceeded
 */
interface ChunkSizeLimit {
  pattern: RegExp
  maxSizeKB: number
  description?: string
}

const chunkSizeValidator = (limits: ChunkSizeLimit[]): Plugin => {
  let config: ResolvedConfig
  return {
    name: "chunk-size-validator",
    enforce: "post",
    apply: "build",
    configResolved(resolvedConfig) {
      config = resolvedConfig
    },
    closeBundle() {
      if ((this as any).meta?.watchMode) return
      const outDir = config.build.outDir
      const outPath = path.resolve(config.root || process.cwd(), outDir)

      // Check if dist directory exists before scanning
      if (!fs.existsSync(outPath)) {
        config.logger.warn("Output directory does not exist, skipping chunk size validation")
        return
      }

      const logger = config.logger
      const violations: string[] = []

      const checkDir = (dir: string, baseDir: string = "") => {
        const files = fs.readdirSync(dir)
        for (const file of files) {
          const filePath = path.join(dir, file)
          const relativePath = path.join(baseDir, file)
          const stat = fs.statSync(filePath)
          if (stat.isDirectory()) {
            checkDir(filePath, relativePath)
          } else if (stat.isFile()) {
            const sizeKB = stat.size / 1024
            for (const limit of limits) {
              if (limit.pattern.test(relativePath)) {
                const desc = limit.description ? ` (${limit.description})` : ""
                logger.info(
                  `  ${relativePath}: ${sizeKB.toFixed(2)} KB / ${limit.maxSizeKB} KB${desc}`,
                )
                if (sizeKB > limit.maxSizeKB) {
                  violations.push(
                    `  ❌ ${relativePath}: ${sizeKB.toFixed(2)} KB exceeds limit of ${
                      limit.maxSizeKB
                    } KB${desc}`,
                  )
                }
              }
            }
          }
        }
      }

      logger.info("\n📦 Validating chunk sizes...")
      checkDir(outPath)
      if (violations.length > 0) {
        logger.error("\n❌ Chunk size validation failed:\n")
        violations.forEach((v) => logger.error(v))
        logger.error("\n")
        throw new Error("Build failed: chunk size limits exceeded")
      } else {
        logger.info("✅ All chunks within size limits\n")
      }

      // Call original resolveId if it exists
      if (plugin.resolveId && typeof plugin.resolveId === "function") {
        return plugin.resolveId.call(this, source, importer, options)
      }

      return null
    },
    load(id: string) {
      // Handle the specific empty.js/promises issue
      if (id.includes("empty.js/promises")) {
        // Return a mock fs/promises module
        return `
          export const readFile = () => Promise.resolve('');
          export const writeFile = () => Promise.resolve();
          export const mkdir = () => Promise.resolve();
          export const readdir = () => Promise.resolve([]);
          export const stat = () => Promise.resolve({ isDirectory: () => false });
          export default {};
        `
      }

      // Call original load if it exists
      if (plugin.load && typeof plugin.load === "function") {
        return plugin.load.call(this, id)
      }

      return null
    },
  }
}

function addCorsHeaders(): Plugin {
  return {
    name: "add-cors-headers",
    configureServer(server) {
      // Use 'pre' hook to ensure headers are set before other middleware
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith("/apps")) {
          res.setHeader("Cross-Origin-Resource-Policy", "cross-origin")
        } else {
          // Headers needed for multithreaded WASM to work
          res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
          res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
          res.setHeader("Cross-Origin-Resource-Policy", "same-site")
          res.setHeader("X-Frame-Options", "DENY")
        }
        next()
      })
    },
    configurePreviewServer(server) {
      // Also apply headers to preview server
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith("/apps")) {
          res.setHeader("Cross-Origin-Resource-Policy", "cross-origin")
        } else {
          // Headers needed for multithreaded WASM to work
          res.setHeader("Cross-Origin-Opener-Policy", "same-origin")
          res.setHeader("Cross-Origin-Embedder-Policy", "require-corp")
          res.setHeader("Cross-Origin-Resource-Policy", "same-site")
          res.setHeader("X-Frame-Options", "DENY")
        }
        next()
      })
    },
  }
}

export default defineConfig(() => {
  const env = loadEnv(process.env.NODE_ENV || "development", process.cwd(), "")
  return {
    base: "./",
    logLevel: process.env.CI ? "error" : undefined,
    optimizeDeps: {
      include: ["pino"],
      exclude: ["@aztec/bb.js", "@aztec/noir-acvm_js", "@aztec/noir-noirc_abi"],
    },
    plugins: [
      react(),
      nodePolyfillsFix({ include: ["buffer", "path", "url", "tty", "events", "net"] }),
      visualizer({
        filename: "dist/stats.html",
        open: false,
        gzipSize: true,
        brotliSize: true,
      }),
      addCorsHeaders(),
      chunkSizeValidator([
        {
          pattern: /assets\/index-.*\.js$/,
          maxSizeKB: 60000,
          description: "Main entrypoint",
        },
        {
          pattern: /.*/,
          maxSizeKB: 60000,
          description: "General chunk size limit (Aztec SDK + WASM)",
        },
      ]),
    ],
    resolve: {
      alias: {
        "src": path.resolve(__dirname, "src"),
        "util/types": "util",
        "fs/promises": path.resolve(__dirname, "src/mocks/fs-promises.ts"), // l1 contract in deployment
        "fs": path.resolve(__dirname, "src/mocks/fs-promises.ts"), // l1 contract in deployment and rollup lib
        "module": path.resolve(__dirname, "src/mocks/module.ts"), // used for rollup lib
        "async_hooks": path.resolve(__dirname, "src/mocks/async_hooks.ts"), // used for lmdb
        "node:util": path.resolve(__dirname, "src/mocks/node-util.ts"), // used for inspect/format
        "os": path.resolve(__dirname, "src/mocks/os.ts"), // used for tmpdir/platform
      },
    },
    define: {
      "process.env": JSON.stringify({
        LOG_LEVEL: env.LOG_LEVEL,
      }),
    },
    build: {
      commonjsOptions: {
        include: [/node_modules/],
        transformMixedEsModules: true,
      },
      rollupOptions: {
        // external: [
        //   // Mark Node.js built-ins as external - they won't be bundled
        //   "fs",
        //   "fs/promises",
        //   "child_process",
        //   "net",
        //   "tty",
        //   "os",
        //   "module",
        //   "async_hooks",
        //   "node:util",
        // ],
        onwarn(warning, warn) {
          // Suppress warnings about missing exports from browser-external stubs
          if (
            warning.code === "MISSING_EXPORT" &&
            warning.exporter?.includes("__vite-browser-external")
          ) {
            return
          }
          // Otherwise, use default warning behavior
          warn(warning)
        },
      },
    },
  }
})

import path from "path"
import fs from "fs"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, Plugin, ResolvedConfig, loadEnv } from "vite"
import { nodePolyfills, PolyfillOptions } from "vite-plugin-node-polyfills"
import { visualizer } from "rollup-plugin-visualizer"

// Unfortunate, but needed due to https://github.com/davidmyersdev/vite-plugin-node-polyfills/issues/81
// Suspected to be because of the monorepo setup
const nodePolyfillsFix = (options?: PolyfillOptions | undefined): Plugin => {
  return {
    ...nodePolyfills(options),
    // @ts-ignore - augmenting resolveId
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
      const outDir = (this as any).meta?.watchMode ? null : "dist"
      if (!outDir) return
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
      checkDir(path.resolve(process.cwd(), outDir))
      if (violations.length > 0) {
        logger.error("\n❌ Chunk size validation failed:\n")
        violations.forEach((v) => logger.error(v))
        logger.error("\n")
        throw new Error("Build failed: chunk size limits exceeded")
      } else {
        logger.info("✅ All chunks within size limits\n")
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

export default defineConfig(() => {
  const env = loadEnv(process.env.NODE_ENV || "development", process.cwd(), "")
  return {
    base: "./",
    logLevel: process.env.CI ? "error" : undefined,
    server: {
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
      },
    },
    optimizeDeps: {
      exclude: ["@aztec/noir-acvm_js", "@aztec/noir-noirc_abi"],
    },
    plugins: [
      react({ jsxImportSource: "@emotion/react" }),
      nodePolyfillsFix({ include: ["buffer", "path", "url"] }),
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
          maxSizeKB: 1500,
          description: "Main entrypoint, hard limit",
        },
        {
          pattern: /.*/,
          maxSizeKB: 7000,
          description: "Detect if json artifacts or bb.js wasm get out of control",
        },
      ]),
    ],
    resolve: {
      alias: {
        "src": path.resolve(__dirname, "src"),
        "util/types": "util",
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
    },
  }
})

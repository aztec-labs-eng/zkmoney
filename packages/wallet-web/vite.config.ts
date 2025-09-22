import path from "path"
import { defineConfig, Plugin } from "vite"
import { nodePolyfills, PolyfillOptions } from "vite-plugin-node-polyfills"
import { visualizer } from "rollup-plugin-visualizer"

// const nodePolyfillsFix = (options?: PolyfillOptions | undefined): Plugin => {
//   return {
//     ...nodePolyfills(options),
//     resolveId(source: string) {
//       const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process)$/.exec(source)
//       if (m) {
//         return `node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`
//       }
//     },
//   }
// }
// const nodePolyfillsFix = (options?: PolyfillOptions | undefined): Plugin => {
//   return {
//     ...nodePolyfills(options),
//     resolveId(source: string) {
//       const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process|fs)$/.exec(source)
//       if (m) {
//         return `node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`
//       }
//     },
//   }
// }
const nodePolyfillsFix = (options?: PolyfillOptions | undefined): Plugin => {
  const plugin = nodePolyfills(options)
  return {
    ...plugin,
    name: "node-polyfills-fix",
    resolveId(source: string, importer?: string, options?: any) {
      // Handle vite-plugin-node-polyfills shims
      const m = /^vite-plugin-node-polyfills\/shims\/(buffer|global|process|fs)$/.exec(source)
      if (m) {
        return `node_modules/vite-plugin-node-polyfills/shims/${m[1]}/dist/index.cjs`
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
  return {
    plugins: [
      // nodePolyfillsFix({ include: ["buffer", "path", "process", "fs"] }),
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
      include: ["pino"],
      esbuildOptions: {
        define: {
          global: "globalThis",
        },
        plugins: [
          {
            name: "node-polyfills-fix",
            setup(build) {
              // Handle the fs/promises import that's causing issues
              build.onResolve({ filter: /^fs\/promises$/ }, () => {
                return {
                  path: "fs/promises",
                  namespace: "node-polyfill",
                }
              })

              build.onLoad({ filter: /.*/, namespace: "node-polyfill" }, (args) => {
                if (args.path === "fs/promises") {
                  return {
                    contents: `
                      export const readFile = () => Promise.resolve('');
                      export const writeFile = () => Promise.resolve();
                      export const mkdir = () => Promise.resolve();
                      export const readdir = () => Promise.resolve([]);
                      export const stat = () => Promise.resolve({ isDirectory: () => false });
                      export default {};
                    `,
                    loader: "js",
                  }
                }
                return null
              })
            },
          },
        ],
      },
    },
    server: {
      // port: 5173,
    },
  }
})

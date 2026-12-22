import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import type { Connect, Plugin } from "vite"

const require = createRequire(import.meta.url)

export const BB_THREADS_WASM = path.join(
  path.dirname(require.resolve("@aztec-foundation/bb.js")),
  "barretenberg_wasm/barretenberg-threads.wasm.gz",
)

export function bbWasmAsset(source = BB_THREADS_WASM): Plugin {
  let fileName: string | undefined
  return {
    name: "bb-wasm-asset",
    config(_config, { command }) {
      if (command !== "build") return { define: { __BB_WASM_PATH__: "undefined" } }
      const stem = `barretenberg-${createHash("sha256")
        .update(readFileSync(source))
        .digest("hex")
        .slice(0, 10)}`
      fileName = `assets/${stem}-threads.wasm.gz`
      return { define: { __BB_WASM_PATH__: JSON.stringify(`/assets/${stem}.wasm.gz`) } }
    },
    generateBundle() {
      if (fileName) this.emitFile({ type: "asset", fileName, source: readFileSync(source) })
    },
    configurePreviewServer(server) {
      server.middlewares.use(gzipEncodedWasm)
    },
  }
}

const gzipEncodedWasm: Connect.NextHandleFunction = (req, res, next) => {
  if ((req.url ?? "").split("?")[0].endsWith(".wasm.gz")) {
    res.setHeader("Content-Encoding", "gzip")
    res.setHeader("Content-Type", "application/wasm")
  }
  next()
}

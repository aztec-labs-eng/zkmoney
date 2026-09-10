import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, type Plugin } from "vite"
import { readCircuit, TREE_CIRCUITS, type TreeCircuit } from "./circuitSource"

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

const MANIFEST = at("public/manifest.json")

/**
 * The compiled invoice tree. Bundled rather than fetched: MV3 forbids remote code, and the vk
 * hashes the root pins are hashes of these exact files. `circuitSource` decides which copy —
 * freshly compiled, or the one committed beside the circuits.
 */
const CIRCUIT_DIR = process.env.INVOICE_TREE_DIR ?? at("../contracts/circuits/invoiceTree")

/** Content-script assets Chrome loads by name. A stylesheet the script injects itself would be
 *  subject to the host page's CSP; one the manifest declares is not. */
const CONTENT_ASSETS = [["content/inThread.css", at("public/content/inThread.css")]] as const

// The popup ships with the UI module. Making it a conditional input keeps the extension buildable
// (background + manifest only) before that module lands.
const popup = [at("src/ui/index.html"), at("public/index.html")].find(existsSync)

/**
 * Puts the fixed filenames an unpacked extension is loaded by at the root of dist: the manifest
 * (which Vite would otherwise not see, publicDir being off) and each HTML document, which Rollup
 * otherwise names after its path relative to the project root.
 */
function extensionLayout(): Plugin {
  return {
    name: "extension-layout",
    apply: "build",
    // vite:build-html emits the document; the rename has to land after it.
    enforce: "post",
    buildStart() {
      this.addWatchFile(MANIFEST)
      this.emitFile({ type: "asset", fileName: "manifest.json", source: readFileSync(MANIFEST) })
      for (const [fileName, source] of CONTENT_ASSETS) {
        this.addWatchFile(source)
        this.emitFile({ type: "asset", fileName, source: readFileSync(source) })
      }
      const absent: string[] = []
      let archived = 0
      for (const circuit of Object.keys(TREE_CIRCUITS) as TreeCircuit[]) {
        const found = readCircuit(CIRCUIT_DIR, circuit)
        if (!found) {
          absent.push(TREE_CIRCUITS[circuit].compiled)
          continue
        }
        if (found.from === "archived") archived += 1
        this.addWatchFile(found.path)
        this.emitFile({
          type: "asset",
          fileName: TREE_CIRCUITS[circuit].bundled,
          source: found.json,
        })
      }
      // Which copy shipped. A build that silently took the committed archive over a recompile
      // nobody noticed had failed would prove the old circuit and say nothing.
      const total = Object.keys(TREE_CIRCUITS).length
      if (archived > 0)
        this.info(`proving: ${archived} of ${total} circuits from the committed archive`)
      // Tolerated, because the extension is buildable before the circuits land. Said out loud,
      // because the alternative is an extension that installs and then cannot prove, and the only
      // symptom is ERR_FILE_NOT_FOUND in a console nobody is watching.
      if (absent.length > 0) {
        this.warn(
          `proving is not bundled: ${absent.join(", ")} missing under ${CIRCUIT_DIR}, ` +
            `and no committed copy either. Run pnpm build:circuits, from the repo root.`,
        )
      }
    },
    generateBundle(_options, bundle) {
      for (const [name, output] of Object.entries(bundle)) {
        if (output.type !== "asset" || !name.endsWith(".html")) continue
        // `index.html` is the popup by convention; every other document keeps its own name, so
        // adding a page is adding an input rather than editing this plugin.
        const base = name.split("/").pop()!
        const fileName = base === "index.html" ? "popup.html" : base
        delete bundle[name]
        bundle[fileName] = { ...output, fileName }
      }
    },
  }
}

export default defineConfig({
  // Off, so the manifest is emitted rather than copied and public/index.html can be a build input.
  publicDir: false,
  plugins: [react(), extensionLayout()],
  // bb.js and the two Noir modules ship their own wasm; pre-bundling them rewrites the
  // `new URL(..., import.meta.url)` the worker and wasm loaders depend on.
  optimizeDeps: {
    exclude: ["@aztec/bb.js", "@aztec/noir-acvm_js", "@aztec/noir-noirc_abi"],
  },
  // bb.js spawns its thread pool as module workers.
  worker: { format: "es" },
  build: {
    outDir: at("dist"),
    emptyOutDir: true,
    target: "esnext",
    sourcemap: true,
    // The preload polyfill is an inline script, which the MV3 content security policy blocks.
    modulePreload: false,
    rollupOptions: {
      input: {
        background: at("src/background/index.ts"),
        ...(popup ? { popup } : {}),
        pay: at("public/pay.html"),
        prove: at("src/prove/page/prove.html"),
      },
      output: {
        format: "es",
        entryFileNames: (chunk) =>
          chunk.name === "background" ? "background/index.js" : "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
})

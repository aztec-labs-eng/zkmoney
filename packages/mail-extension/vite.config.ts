import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react-swc"
import { defineConfig, loadEnv, type Plugin } from "vite"
import { CIRCUITS, type Circuit, readCircuit } from "./circuitSource"

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url))

const MANIFEST = at("public/manifest.json")

/**
 * The compiled circuits. Bundled rather than fetched: MV3 forbids remote code, and the vk hashes
 * the escrow's registry admits are hashes of these exact files. `circuitSource` decides which copy —
 * freshly compiled, or the one committed beside the circuits.
 */
const CIRCUIT_DIR = process.env.INVOICE_CIRCUITS_DIR ?? at("../contracts/circuits")

/**
 * Files Chrome loads by name rather than through the bundler.
 *
 * The stylesheet, because one the script injects itself is subject to the host page's CSP and one
 * the manifest declares is not. The font, because all three surfaces are the same product and the
 * brand face is half of what says so; it is read from the design system rather than copied, so
 * there is one Sen in this repo and a build fails loudly if it moves.
 */
const CONTENT_ASSETS = [
  ["content/inThread.css", at("public/content/inThread.css")],
  ["fonts/Sen-VariableFont.ttf", at("../design-system/fonts/Sen-VariableFont.ttf")],
] as const

/**
 * Where the invoice service answers. The pay page files a message there and asks it to pay, so the
 * origin has to be a host permission, and a manifest is static: it is written in at build time.
 */
export const SERVICE_ORIGIN = new URL(process.env.VITE_INVOICE_SCANNER_ORIGIN ?? "http://localhost:8090").origin

function manifestWithService(env: Record<string, string>): string {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as {
    host_permissions: string[]
    externally_connectable?: { matches: string[] }
  }
  const pattern = `${new URL(env.VITE_INVOICE_SCANNER_ORIGIN ?? SERVICE_ORIGIN).origin}/*`
  if (!manifest.host_permissions.includes(pattern)) manifest.host_permissions.push(pattern)
  manifest.externally_connectable = { matches: [...walletOriginPatterns(env)] }
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/**
 * The origins a wallet page may reach the extension from. `VITE_WALLET_ORIGINS` lists match
 * patterns; absent, the build's wallet plus any local port, so the popup's wallet setting can point
 * at a development wallet without a rebuild.
 */
function walletOriginPatterns(env: Record<string, string>): string[] {
  const walletOrigin = new URL(env.VITE_WALLET_ORIGIN ?? "http://localhost:5173").origin
  const listed = (env.VITE_WALLET_ORIGINS ?? "").split(",").map((p) => p.trim()).filter(Boolean)
  const patterns = listed.length ? listed : [`${walletOrigin}/*`, "http://localhost:*/*", "http://127.0.0.1:*/*"]
  return [...new Set(patterns)]
}

// The popup ships with the UI module. Making it a conditional input keeps the extension buildable
// (background + manifest only) before that module lands.
const popup = [at("src/ui/index.html"), at("public/index.html")].find(existsSync)

/**
 * Puts the fixed filenames an unpacked extension is loaded by at the root of dist: the manifest
 * (which Vite would otherwise not see, publicDir being off) and each HTML document, which Rollup
 * otherwise names after its path relative to the project root.
 */
function extensionLayout(env: Record<string, string>): Plugin {
  return {
    name: "extension-layout",
    apply: "build",
    // vite:build-html emits the document; the rename has to land after it.
    enforce: "post",
    buildStart() {
      this.addWatchFile(MANIFEST)
      this.emitFile({ type: "asset", fileName: "manifest.json", source: manifestWithService(env) })
      for (const [fileName, source] of CONTENT_ASSETS) {
        this.addWatchFile(source)
        this.emitFile({ type: "asset", fileName, source: readFileSync(source) })
      }
      const absent: string[] = []
      let archived = 0
      for (const circuit of Object.keys(CIRCUITS) as Circuit[]) {
        const found = readCircuit(CIRCUIT_DIR, circuit)
        if (!found) {
          absent.push(CIRCUITS[circuit].compiled)
          continue
        }
        if (found.from === "archived") archived += 1
        this.addWatchFile(found.path)
        this.emitFile({
          type: "asset",
          fileName: CIRCUITS[circuit].bundled,
          source: found.json,
        })
      }
      // Which copy shipped. A build that silently took the committed archive over a recompile
      // nobody noticed had failed would prove the old circuit and say nothing.
      const total = Object.keys(CIRCUITS).length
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

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_")
  return {
  // Off, so the manifest is emitted rather than copied and public/index.html can be a build input.
  publicDir: false,
  plugins: [react(), extensionLayout(env)],
  // The wallet setting checks an origin against the same patterns the manifest admits.
  define: { "import.meta.env.VITE_WALLET_ORIGINS": JSON.stringify(walletOriginPatterns(env).join(",")) },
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
        entryFileNames: (chunk) => (chunk.name === "background" ? "background/index.js" : "assets/[name]-[hash].js"),
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
}
})

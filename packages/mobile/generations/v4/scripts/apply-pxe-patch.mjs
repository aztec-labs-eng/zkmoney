// Post-install fixups for the frozen v4 install (run from package.json's
// `postinstall` on every npm install / npm ci). Two things, both idempotent:
//
//   1. Re-apply the syncContractNotes PXE patch (the exit's escrow-note read
//      needs it). The patch is the repo's canonical pnpm-format git diff
//      (patches/). npm has no patch mechanism and patch-package rejects
//      pnpm-format patches, so apply the diff directly with `patch -p1`.
//
//   2. Neutralize @aztec/foundation@4.3.0's browser detection. Upstream uses
//      `const IS_BROWSER = typeof self !== 'undefined'` to pick its crypto
//      backend: browser → sync-WASM `BarretenbergSync`, else → async
//      `Barretenberg`. React Native's setUpGlobals ALWAYS defines `global.self`
//      (react-native/Libraries/Core/setUpGlobals.js), so on device IS_BROWSER is
//      wrongly TRUE and v4 crypto takes the sync-WASM branch — which the mobile
//      @aztec/bb.js fork stubs out (native is async-only), throwing
//      "BarretenbergSync.<op> is unavailable on the mobile build". Forcing
//      IS_BROWSER=false routes v4 crypto down its async `Barretenberg` branch,
//      which resolves to the native bb-rn fork and works. (Grumpkin has no such
//      branch — always BarretenbergSync — so it's handled by the foundation-v4
//      native crypto graft in metroResolvers/generationV4Resolver.js, not here.)
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here) // generations/v4
const nodeModules = join(root, "node_modules")

// ---- 1. syncContractNotes PXE patch ------------------------------------------
const patch = join(root, "patches", "@aztec__pxe@4.3.0.patch")
const pxe = join(nodeModules, "@aztec", "pxe")
const pxeMarker = join(pxe, "dest", "pxe.js")
if (!existsSync(pxe)) {
  console.log("[v4-postinstall] @aztec/pxe not installed — skipping PXE patch")
} else if (existsSync(pxeMarker) && readFileSync(pxeMarker, "utf8").includes("syncContractNotes")) {
  console.log("[v4-postinstall] syncContractNotes already present — skipping PXE patch")
} else {
  execFileSync("patch", ["-p1", "-i", patch], { cwd: pxe, stdio: "inherit" })
  console.log("[v4-postinstall] applied syncContractNotes patch to @aztec/pxe")
}

// ---- 2. foundation browser-detection fix -------------------------------------
const NEEDLE = "const IS_BROWSER = typeof self !== 'undefined'"
const REPLACE =
  "const IS_BROWSER = false /* patched: RN's setUpGlobals defines self, so this is not a browser — force the async native bb path (see this file's header) */"

function walkJs(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") walkJs(p, out)
    } else if (entry.name.endsWith(".js")) {
      out.push(p)
    }
  }
}

const foundation = join(nodeModules, "@aztec", "foundation")
if (!existsSync(foundation)) {
  console.log("[v4-postinstall] @aztec/foundation not installed — skipping IS_BROWSER fix")
} else {
  const files = []
  walkJs(foundation, files)
  let fixed = 0
  for (const f of files) {
    const src = readFileSync(f, "utf8")
    if (src.includes(NEEDLE)) {
      writeFileSync(f, src.split(NEEDLE).join(REPLACE))
      fixed++
    }
  }
  console.log(
    fixed
      ? `[v4-postinstall] forced IS_BROWSER=false in ${fixed} @aztec/foundation file(s)`
      : "[v4-postinstall] IS_BROWSER already patched (or pattern absent) — skipping",
  )
}

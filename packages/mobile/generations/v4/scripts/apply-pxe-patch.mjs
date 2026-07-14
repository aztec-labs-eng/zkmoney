// Post-install fixups for the frozen v4 install (run from package.json's
// `postinstall` on every npm install / npm ci). Four things, all idempotent:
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
//
//   3. Align frozen_notes_refund noir_input public params with the cut's circuit
//      ABI (chain_id / rollup_version / l1_portal — not the underscore forms).
//
//   4. Await mobile async abiEncode/abiDecode inside @aztec/noir-noir_js. Upstream
//      Noir.execute assumes sync WASM ABI helpers; noirc_abi_rn is async JSI, so
//      without await the Promise is passed to executeProgram and throws
//      TypeError: undefined is not a function (initialWitness.entries).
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

// ---- 3. frozen_notes_refund noir_input public-param names --------------------
// The cut's circuit ABI uses chain_id / rollup_version / l1_portal (beta.21), but
// the companion dest/noir_input.js emitted underscore names (_chain_id, …) from a
// newer oxide mapper. abi_encode then fails with Missing argument: chain_id.
// Other refund circuits in the same cut already use the non-underscore names.
const noirInput = join(
  root,
  "oxide/yarn-project/refund-proof/dest/frozen_notes_refund/noir_input.js",
)
if (!existsSync(noirInput)) {
  console.log("[v4-postinstall] frozen_notes_refund noir_input absent — skipping ABI rename")
} else {
  const src = readFileSync(noirInput, "utf8")
  if (!src.includes("_chain_id:")) {
    console.log("[v4-postinstall] frozen_notes_refund noir_input already ABI-aligned — skipping")
  } else {
    writeFileSync(
      noirInput,
      src
        .replace(/_chain_id:/g, "chain_id:")
        .replace(/_rollup_version:/g, "rollup_version:")
        .replace(/_l1_portal:/g, "l1_portal:"),
    )
    console.log("[v4-postinstall] renamed frozen_notes_refund noir_input public params to match circuit ABI")
  }
}

// ---- 4. noir_js await async noirc_abi_rn helpers -----------------------------
function replaceOnce(src, old, neu) {
  if (src.includes(neu)) return { src, changed: false, already: true }
  if (!src.includes(old)) return { src, changed: false, already: false }
  return { src: src.replace(old, neu), changed: true, already: false }
}

const noirJsLib = join(nodeModules, "@aztec", "noir-noir_js", "lib")
if (!existsSync(noirJsLib)) {
  console.log("[v4-postinstall] @aztec/noir-noir_js not installed — skipping async ABI await")
} else {
  const edits = [
    [
      "witness_generation.mjs",
      "const witnessMap = abiEncode(compiledProgram.abi, inputs);",
      "const witnessMap = await abiEncode(compiledProgram.abi, inputs);",
    ],
    [
      "witness_generation.cjs",
      "const witnessMap = (0, noirc_abi_1.abiEncode)(compiledProgram.abi, inputs);",
      "const witnessMap = await (0, noirc_abi_1.abiEncode)(compiledProgram.abi, inputs);",
    ],
    [
      "program.mjs",
      "const { return_value: returnValue } = abiDecode(this.circuit.abi, main_witness);",
      "const { return_value: returnValue } = await abiDecode(this.circuit.abi, main_witness);",
    ],
    [
      "program.cjs",
      "const { return_value: returnValue } = (0, noirc_abi_1.abiDecode)(this.circuit.abi, main_witness);",
      "const { return_value: returnValue } = await (0, noirc_abi_1.abiDecode)(this.circuit.abi, main_witness);",
    ],
  ]
  let changed = 0
  let already = 0
  let missing = 0
  for (const [file, old, neu] of edits) {
    const p = join(noirJsLib, file)
    if (!existsSync(p)) {
      missing++
      continue
    }
    const before = readFileSync(p, "utf8")
    const { src, changed: did, already: was } = replaceOnce(before, old, neu)
    if (did) {
      writeFileSync(p, src)
      changed++
    } else if (was) {
      already++
    } else {
      missing++
    }
  }
  console.log(
    `[v4-postinstall] noir_js async ABI await: changed=${changed} already=${already} missing=${missing}`,
  )
}

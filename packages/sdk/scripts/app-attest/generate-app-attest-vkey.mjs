#!/usr/bin/env node
/**
 * Generate the verification key for a recursively-verified circuit and write
 * it as a base64-encoded TS constant inside that circuit's AUTO-GEN block of
 * @obsidion/core/constants/index.ts. `--circuit` selects which (see CIRCUITS).
 *
 * Single source of truth for the pinned VK constants: this script reads the
 * compiled circuit JSON produced by `nargo compile`, derives the VK via
 * @aztec/bb.js (same path the cert-chain test fixture generator uses —
 * `bb write_vk` CLI hits a bigfield-limb assertion for this circuit on
 * bb 4.3.0-nightly.20260421), and rewrites the contents between the
 * `// ── BEGIN AUTO-GEN: app_attest_chain vkey ──` and
 * `// ── END AUTO-GEN: app_attest_chain vkey ──` markers in --out.
 *
 * Lives under packages/sdk/scripts/app-attest/ alongside the cert-chain
 * fixture generators (generate-cert-chain-proof.mjs and friends), not at
 * repo-root scripts/ — @aztec/bb.js is only declared in sdk's dependencies,
 * and Node's upward module resolution from here finds it without a new
 * workspace dep.
 *
 * Usage:
 *   node packages/sdk/scripts/app-attest/generate-app-attest-vkey.mjs \
 *     --in  packages/contracts/src/artifacts/target/app_attest_chain/app_attest_chain.json \
 *     --out packages/core/src/constants/index.ts
 *
 * Both --in and --out are required; --circuit defaults to app_attest_chain.
 * Exits non-zero on any error.
 */

import { readFileSync, writeFileSync } from "fs"
import { Barretenberg, UltraHonkBackend } from "@aztec/bb.js"

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

const VKEY_FIELD_COUNT = 115
const VKEY_BYTES = VKEY_FIELD_COUNT * 32

/** Circuits whose recursive VK is pinned in @obsidion/core/constants, keyed by `--circuit`. */
const CIRCUITS = {
  app_attest_chain: {
    constName: "APP_ATTEST_VK_BASE64",
    consumers: "Mobile, sdk, and the SponsorZK fee path",
  },
  sipa_user_resolution: {
    constName: "SIPA_RESOLUTION_VK_BASE64",
    consumers: "The web wallet's SIPA self-broadcast and the ClaimFPC deploy config",
  },
}

function parseArgs(argv) {
  const args = { in: null, out: null, circuit: "app_attest_chain" }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--in") args.in = argv[++i]
    else if (a === "--out") args.out = argv[++i]
    else if (a === "--circuit") args.circuit = argv[++i]
  }
  return args
}

function usage() {
  console.error(
    "Usage: node generate-app-attest-vkey.mjs --in <circuit.json> --out <constants.ts> " +
      `[--circuit ${Object.keys(CIRCUITS).join("|")}]`,
  )
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.in || !args.out) {
    usage()
    process.exit(2)
  }
  const circuit = CIRCUITS[args.circuit]
  if (!circuit) {
    console.error(`Unknown --circuit "${args.circuit}" (known: ${Object.keys(CIRCUITS).join(", ")})`)
    process.exit(2)
  }
  // Line-anchored — each marker must appear exactly once as the whole content of its own line,
  // so a stray BEGIN/END inside an unrelated string or comment cannot make the splice slice
  // through live code.
  const BEGIN_MARKER = `// ── BEGIN AUTO-GEN: ${args.circuit} vkey ──`
  const END_MARKER = `// ── END AUTO-GEN: ${args.circuit} vkey ──`
  const BEGIN_RE = new RegExp("^" + escapeRegex(BEGIN_MARKER) + "$", "gm")
  const END_RE = new RegExp("^" + escapeRegex(END_MARKER) + "$", "gm")

  let acir
  try {
    acir = JSON.parse(readFileSync(args.in, "utf-8"))
  } catch (err) {
    console.error(`Failed to read circuit JSON at ${args.in}: ${err.message}`)
    process.exit(1)
  }

  const bytecode = acir.bytecode
  if (!bytecode || typeof bytecode !== "string") {
    console.error(`Circuit JSON at ${args.in} has no string 'bytecode' field`)
    process.exit(1)
  }

  let target
  try {
    target = readFileSync(args.out, "utf-8")
  } catch (err) {
    console.error(`Failed to read target file at ${args.out}: ${err.message}`)
    process.exit(1)
  }

  const beginMatches = [...target.matchAll(BEGIN_RE)]
  const endMatches = [...target.matchAll(END_RE)]
  if (beginMatches.length !== 1 || endMatches.length !== 1) {
    console.error(
      `Expected exactly one ${BEGIN_MARKER} and one ${END_MARKER} on their own lines in ${args.out}.\n` +
        `Found: ${beginMatches.length} BEGIN, ${endMatches.length} END.`,
    )
    process.exit(1)
  }
  const beginIdx = beginMatches[0].index
  const endIdx = endMatches[0].index
  if (endIdx <= beginIdx) {
    console.error(
      `END marker appears before BEGIN marker in ${args.out}.`,
    )
    process.exit(1)
  }

  console.log(`Computing ${args.circuit} VK via @aztec/bb.js UltraHonkBackend...`)
  const api = await Barretenberg.new({})
  let vkBytes
  try {
    const backend = new UltraHonkBackend(bytecode, api)
    vkBytes = await backend.getVerificationKey({ verifierTarget: "noir-recursive" })
  } finally {
    await api.destroy().catch(() => {})
  }

  console.log(`VK derived: ${vkBytes.length} bytes (${vkBytes.length / 32} fields)`)

  if (vkBytes.length !== VKEY_BYTES) {
    console.error(
      `Unexpected VK byte length: got ${vkBytes.length}, expected ${VKEY_BYTES} ` +
        `(${VKEY_FIELD_COUNT} × 32). Consumers hardcode 115 fields and would silently ` +
        `truncate or under-read on a length change. If this is intentional, update every ` +
        `consumer's VKEY_FIELD_COUNT first, then this helper's expected length.`,
    )
    process.exit(1)
  }

  const base64 = Buffer.from(vkBytes).toString("base64")

  const newBlockBody =
    BEGIN_MARKER +
    "\n" +
    "// AUTO-GENERATED by packages/sdk/scripts/app-attest/generate-app-attest-vkey.mjs\n" +
    `// (run via \`pnpm build-contracts -c ${args.circuit}\`). Do NOT edit by hand —\n` +
    "// the regenerator rewrites everything between the BEGIN/END markers verbatim,\n" +
    `// and only inert literals survive. ${circuit.consumers} all\n` +
    `// import ${circuit.constName} from here.\n` +
    "// prettier-ignore\n" +
    `export const ${circuit.constName} = ${JSON.stringify(base64)}\n` +
    END_MARKER

  const before = target.slice(0, beginIdx)
  const after = target.slice(endIdx + END_MARKER.length)
  const next = before + newBlockBody + after

  if (next === target) {
    console.log(`No change to ${args.out}`)
    return
  }

  writeFileSync(args.out, next)
  console.log(`Updated ${args.out}`)
}

main().catch((err) => {
  console.error(`generate-app-attest-vkey failed: ${err?.stack || err?.message || err}`)
  process.exit(1)
})

/**
 * Re-pin GENERATIONS portalAddress + erc20Address (and rollup `version`) from the live dual-band
 * sandbox manifests. Every harness redeploy rotates those L1 addresses; the app build reads them
 * from @obsidion/core/constants.
 *
 * Usage:
 *   pnpm oxide:sandbox:pin-generations
 *   pnpm oxide:sandbox:pin-generations --dry-run
 */
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs"
import { dirname, resolve } from "path"
import { fileURLToPath } from "url"
import { parseArgs } from "util"
import { extractOxideEnvTuple } from "@obsidion/core/oxide"

const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, "../../..")
const DEFAULT_CONSTANTS = resolve(REPO_ROOT, "packages/core/src/constants/index.ts")
// v4 = the frozen worktree's own manifest server; v5 = this tree's config-service
// (base band only — the launcher never serves documents on an offset port).
const DEFAULT_V4_URL = "http://localhost:8082/oxide/sandbox.json"
const DEFAULT_V5_URL = "http://localhost:8083/oxide/sandbox.json"
const DEFAULT_V4_PATH = resolve(
  REPO_ROOT,
  "../obsidion-wallet-migration-v4/packages/backend/address-registry/sandbox.json",
)
const DEFAULT_V5_PATH = resolve(HERE, "../config-service/generated/oxide/sandbox.json")

type BandPins = { portal: string; token: string; rollupVersion: string }

function printHelp(): void {
  console.log(`Usage:
  pnpm oxide:sandbox:pin-generations

Reads the v4 (:8082, the frozen worktree's server) and v5 (:8083, this tree's config-service —
base band only) oxide manifests and rewrites portalAddress + erc20Address (+ rollup version) on
the matching GENERATIONS entries in packages/core/src/constants/index.ts.

Options:
  --constants <path>   GENERATIONS source file (default: packages/core/src/constants/index.ts)
  --v4Url <url>        v4 band manifest (default: ${DEFAULT_V4_URL})
  --v5Url <url>        v5 band manifest (default: ${DEFAULT_V5_URL})
  --v4Path <path>      Fallback on-disk v4 manifest
  --v5Path <path>      Fallback on-disk v5 manifest
  --versionKey <key>   Manifest versions.* key override for BOTH bands (default: prefer v4/v5 per band, else sole key)
  --dry-run            Print the pins without writing
  -h, --help           Show this help
`)
}

async function loadManifest(url: string, path: string): Promise<unknown> {
  try {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.json()
  } catch (error) {
    if (!existsSync(path)) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`failed to fetch ${url} (${message}) and no fallback at ${path}`)
    }
    console.log(`  (fell back to ${path})`)
    return JSON.parse(readFileSync(path, "utf8"))
  }
}

function versionKeyOf(manifest: unknown, override?: string, prefer?: string): string {
  if (override) return override
  const versions = (manifest as { versions?: Record<string, unknown> })?.versions
  const keys = versions && typeof versions === "object" ? Object.keys(versions) : []
  if (prefer && keys.includes(prefer)) return prefer
  if (keys.length === 1) return keys[0]!
  if (keys.includes("v5")) return "v5"
  if (keys.includes("v4")) return "v4"
  throw new Error(`manifest versions has ${keys.length} keys (${keys.join(", ")}); pass --versionKey`)
}

function pinsFrom(manifest: unknown, versionKey: string): BandPins {
  const { tuple } = extractOxideEnvTuple(manifest, versionKey)
  if (!L1_ADDRESS.test(tuple.portal)) throw new Error(`bad portal: ${tuple.portal}`)
  if (!L1_ADDRESS.test(tuple.token)) throw new Error(`bad token: ${tuple.token}`)
  if (!/^\d+$/.test(tuple.rollupVersion)) {
    throw new Error(`manifest versions.${versionKey}.current.rollupVersion missing/non-numeric`)
  }
  return {
    portal: tuple.portal.toLowerCase(),
    token: tuple.token.toLowerCase(),
    rollupVersion: tuple.rollupVersion,
  }
}

/** Rewrite portalAddress / erc20Address / version on the GENERATIONS entry with `stack: "<stack>"`. */
export function pinGenerationsSource(
  source: string,
  pins: { v4: BandPins; v5: BandPins },
): string {
  let out = source
  for (const [stack, band] of [
    ["v4", pins.v4],
    ["v5", pins.v5],
  ] as const) {
    const marker = `stack: "${stack}"`
    const markerIdx = out.indexOf(marker)
    if (markerIdx < 0) throw new Error(`GENERATIONS has no ${marker} entry`)

    // Walk back to the entry's opening `{`.
    let start = markerIdx
    while (start > 0 && out[start] !== "{") start--
    if (out[start] !== "{") throw new Error(`could not find object start for ${marker}`)

    let depth = 0
    let end = -1
    for (let i = start; i < out.length; i++) {
      const ch = out[i]
      if (ch === "{") depth++
      else if (ch === "}") {
        depth--
        if (depth === 0) {
          end = i + 1
          break
        }
      }
    }
    if (end < 0) throw new Error(`unclosed GENERATIONS entry for ${marker}`)

    let block = out.slice(start, end)
    const replaceField = (name: string, value: string) => {
      const re = new RegExp(`${name}:\\s*"(0x[0-9a-fA-F]+)"`)
      if (!re.test(block)) throw new Error(`${marker} entry missing ${name}`)
      block = block.replace(re, `${name}: "${value}"`)
    }
    replaceField("portalAddress", band.portal)
    replaceField("erc20Address", band.token)
    // `version: <n>,` is the on-chain rollupVersion detectGenerations matches.
    if (!/version:\s*\d+/.test(block)) throw new Error(`${marker} entry missing version: <n>`)
    block = block.replace(/version:\s*\d+/, `version: ${band.rollupVersion}`)

    out = out.slice(0, start) + block + out.slice(end)
  }
  return out
}

function atomicWrite(path: string, contents: string): void {
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, contents)
  try {
    renameSync(tmp, path)
  } catch (error) {
    try {
      unlinkSync(tmp)
    } catch {
      /* ignore */
    }
    throw error
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      constants: { type: "string" },
      v4Url: { type: "string" },
      v5Url: { type: "string" },
      v4Path: { type: "string" },
      v5Path: { type: "string" },
      versionKey: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })

  if (values.help) return printHelp()

  const constantsPath = resolve(values.constants ?? DEFAULT_CONSTANTS)
  const v4Url = values.v4Url ?? DEFAULT_V4_URL
  const v5Url = values.v5Url ?? DEFAULT_V5_URL
  const v4Path = resolve(values.v4Path ?? DEFAULT_V4_PATH)
  const v5Path = resolve(values.v5Path ?? DEFAULT_V5_PATH)

  console.log("Loading v4 manifest...")
  const v4Manifest = await loadManifest(v4Url, v4Path)
  console.log("Loading v5 manifest...")
  const v5Manifest = await loadManifest(v5Url, v5Path)

  const v4Key = versionKeyOf(v4Manifest, values.versionKey, "v4")
  const v5Key = versionKeyOf(v5Manifest, values.versionKey, "v5")
  const v4 = pinsFrom(v4Manifest, v4Key)
  const v5 = pinsFrom(v5Manifest, v5Key)

  if (v4.token !== v5.token) {
    throw new Error(
      `shared.token mismatch across bands (v4=${v4.token} v5=${v5.token}) — run the adopt-shared v5 deploy first`,
    )
  }

  console.log(`v4: portal=${v4.portal}  rollupVersion=${v4.rollupVersion}`)
  console.log(`v5: portal=${v5.portal}  rollupVersion=${v5.rollupVersion}`)
  console.log(`shared erc20: ${v4.token}`)

  if (!existsSync(constantsPath)) throw new Error(`constants file not found: ${constantsPath}`)
  const before = readFileSync(constantsPath, "utf8")
  const after = pinGenerationsSource(before, { v4, v5 })

  if (before === after) {
    console.log(`✅ ${constantsPath} already pinned to these addresses.`)
    return
  }

  if (values["dry-run"]) {
    console.log("--dry-run: not writing. Diff would touch portalAddress / erc20Address / version.")
    return
  }

  atomicWrite(constantsPath, after)
  console.log(`✅ Wrote ${constantsPath}`)
  console.log("Rebuild the app in place (Xcode build-and-run) so the device picks up the new pins.")
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack || error.message : error)
    process.exit(1)
  })
}

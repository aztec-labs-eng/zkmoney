import { existsSync, readFileSync, writeFileSync } from "fs"
import { createRequire } from "module"
import { dirname, join, resolve } from "path"
import { fileURLToPath } from "url"
import {
  type ConfigOhttpBlock,
  type ConfigProfile,
  isConfigProfileId,
  parseConfigProfile,
  parseOhttpPin,
} from "@obsidion/config-client"
import { PACKAGE_ROOT } from "./profiles.ts"

/** The committed OHTTP pins, `<profileId>.json`, which the wallet build bakes too. */
export const DEFAULT_OHTTP_PIN_DIR = join(
  dirname(createRequire(import.meta.url).resolve("@obsidion/config-client/package.json")),
  "ohttp",
)

/** The committed relay picks, `<profileId>.relay`: a stand-in's name, while the primary is down. */
export const DEFAULT_OHTTP_PICK_DIR = join(PACKAGE_ROOT, "ohttp")

export interface OhttpDirs {
  pinDir?: string
  pickDir?: string
}

/**
 * The profile's `ohttp` block, from its committed pin and pick, never from a gateway or a
 * published document, so every publish of a commit carries the same block. Undefined when the
 * profile has no pin.
 */
export function ohttpBlock(profileId: string, dirs: OhttpDirs = {}): ConfigOhttpBlock | undefined {
  const pinFile = join(dirs.pinDir ?? DEFAULT_OHTTP_PIN_DIR, `${profileId}.json`)
  const pickFile = join(dirs.pickDir ?? DEFAULT_OHTTP_PICK_DIR, `${profileId}.relay`)
  const pick = existsSync(pickFile) ? readFileSync(pickFile, "utf8").trim() : undefined
  if (!existsSync(pinFile)) {
    if (pick !== undefined) throw new Error(`${pickFile} is committed, but ${pinFile} is not`)
    return undefined
  }
  let pin
  try {
    pin = parseOhttpPin(JSON.parse(readFileSync(pinFile, "utf8")))
  } catch (e) {
    throw new Error(`${pinFile}: ${(e as Error).message}`)
  }
  if (pick === undefined) return pin
  if (!pin.relays.some((r) => r.name === pick && !r.independent)) {
    throw new Error(
      `${pickFile}: "${pick}" is not a stand-in relay of the pin; delete the file to use the primary`,
    )
  }
  return { ...pin, relay: pick }
}

/** The document with its `ohttp` block replaced by the committed one. */
export function embedOhttpPin(profile: ConfigProfile, dirs: OhttpDirs = {}): ConfigProfile {
  const { ohttp: _, ...rest } = profile
  const block = ohttpBlock(profile.profileId, dirs)
  return parseConfigProfile(block ? { ...rest, ohttp: block } : rest)
}

/**
 * The deploy's compose step: rewrites a composed profile file in place, changing only its `ohttp`
 * key, and refuses a result the schema rejects.
 */
export function embedOhttpPinFile(path: string, dirs: OhttpDirs = {}): void {
  const doc = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
  if (!isConfigProfileId(doc.profileId)) throw new Error(`${path}: no valid profileId`)
  const block = ohttpBlock(doc.profileId, dirs)
  delete doc.ohttp
  if (block) doc.ohttp = block
  parseConfigProfile(doc)
  writeFileSync(path, JSON.stringify(doc, null, 2) + "\n")
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const path = process.argv[2]
    if (!path) throw new Error("usage: pnpm embed:ohttp <profile.json>")
    embedOhttpPinFile(path)
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  }
}

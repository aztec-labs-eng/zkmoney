import { existsSync, readFileSync } from "fs"
import { join } from "path"
import { type ConfigProfile, parseConfigProfile, parseOhttpPin } from "@obsidion/config-client"
import { PACKAGE_ROOT } from "./profiles.ts"

/** The committed OHTTP pins, `<profileId>.json`: the gateway's public keys and the relay list. */
export const DEFAULT_OHTTP_PIN_DIR = join(PACKAGE_ROOT, "ohttp")

/**
 * The document with its `ohttp` block taken from the profile's committed pin, never from a
 * gateway, so a publish is reproducible from the commit. The relay pick carries over unless
 * `relay` names another. A profile with no pin publishes no block.
 */
export function embedOhttpPin(profile: ConfigProfile, dir: string, relay?: string): ConfigProfile {
  const { ohttp: previous, ...rest } = profile
  const file = join(dir, `${profile.profileId}.json`)
  if (!existsSync(file)) {
    if (relay) throw new Error(`--ohttp-relay "${relay}" is set, but ${file} is not committed`)
    return parseConfigProfile(rest)
  }
  let pin
  try {
    pin = parseOhttpPin(JSON.parse(readFileSync(file, "utf8")))
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`)
  }
  const pick = relay ?? previous?.relay
  return parseConfigProfile({ ...rest, ohttp: { ...pin, ...(pick ? { relay: pick } : {}) } })
}

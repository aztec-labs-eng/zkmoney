import { createHash } from "node:crypto"
import { type GatewayKey, deriveGatewayKey, serializeKeyConfigs } from "@obsidion/ohttp"

export interface GatewayKeys {
  /** Every key the gateway opens requests with. */
  readonly keys: readonly GatewayKey[]
  /** The `application/ohttp-keys` list: the next key first when there is one. */
  readonly keyList: Uint8Array
}

const SEED = /^[0-9a-f]{64}$/i

/**
 * The key id is derived from the seed, so a seed keeps its id when `KEY_SEED_NEXT` is promoted to
 * `KEY_SEED` at the end of a rotation, and builds that pin it keep working.
 */
export function keyIdOf(seed: Uint8Array): number {
  return createHash("sha256").update("obsidion ohttp key id").update(seed).digest()[0]!
}

function parseSeed(name: string, hex: string): Uint8Array {
  if (!SEED.test(hex)) throw new Error(`${name} must be 32 bytes of hex`)
  return Uint8Array.from(Buffer.from(hex, "hex"))
}

/** The current key, and the next one during a rotation. */
export async function loadKeys(current: string, next: string | undefined): Promise<GatewayKeys> {
  const seeds = [parseSeed("KEY_SEED", current)]
  if (next !== undefined) seeds.unshift(parseSeed("KEY_SEED_NEXT", next))
  const ids = seeds.map(keyIdOf)
  if (new Set(ids).size !== ids.length) {
    throw new Error("KEY_SEED and KEY_SEED_NEXT give the same key id; generate another next seed")
  }
  const keys = await Promise.all(seeds.map((seed, i) => deriveGatewayKey(ids[i]!, seed)))
  for (const seed of seeds) seed.fill(0)
  return { keys, keyList: serializeKeyConfigs(keys.map((k) => k.config)) }
}

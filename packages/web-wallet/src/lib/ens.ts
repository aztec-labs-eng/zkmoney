import { createPublicClient, type Address } from "viem"
import { normalize } from "viem/ens"
import { getConfig, l1ChainFor, l1Transport } from "../config/env"

/** A client for the active L1, or null when that chain has no ENS registry (a local chain). */
function ensClient() {
  const config = getConfig()
  const chain = l1ChainFor(config.l1ChainId)
  if (!chain.contracts?.ensUniversalResolver) return null
  return createPublicClient({ chain, transport: l1Transport(config) })
}

function isNormalized(name: string): boolean {
  try {
    return normalize(name) === name
  } catch {
    return false
  }
}

const names = new Map<string, Promise<string | null>>()

/** The address's ENS primary name on the active L1. Best effort: any failure reads as no name. */
export function lookupEnsName(address: Address): Promise<string | null> {
  const key = address.toLowerCase()
  let name = names.get(key)
  if (!name) {
    name = (async () => {
      const primary = (await ensClient()?.getEnsName({ address })) ?? null
      // ENSIP-19: an unnormalized primary name reads as none, so a look-alike name never shows.
      return primary && isNormalized(primary) ? primary : null
    })().catch(() => {
      names.delete(key)
      return null
    })
    names.set(key, name)
  }
  return name
}

import type { Address, PublicClient } from "viem"
import { normalize } from "viem/ens"

/** A client on the L1 whose ENS names the lookups resolve. */
export type EnsClient = Pick<PublicClient, "getEnsName">
/** The active L1's client, or null on a chain with no ENS registry. Read per lookup. */
export type GetEnsClient = () => EnsClient | null

function isNormalized(name: string): boolean {
  try {
    return normalize(name) === name
  } catch {
    return false
  }
}

const names = new Map<string, Promise<string | null>>()

/** The address's ENS primary name, cached per address. Best effort: any failure reads as none. */
export function lookupEnsName(getClient: GetEnsClient, address: Address): Promise<string | null> {
  const key = address.toLowerCase()
  let name = names.get(key)
  if (!name) {
    name = (async () => {
      const primary = (await getClient()?.getEnsName({ address })) ?? null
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

// ENS resolution against mainnet, shared by the drip and resolve endpoints.
// Deliberately uncached: stealth-address names (e.g. Fluidkey *.fkey.id) return
// a fresh address per CCIP lookup, and caching would pin one address.

import { createPublicClient, http, zeroAddress } from "viem"
import { mainnet } from "viem/chains"
import { ensRpcUrl } from "./config.js"
import { debugLog } from "./debug.js"
import { RecipientError } from "./recipient.js"

let client: ReturnType<typeof createPublicClient> | undefined
let clientRpcUrl: string | undefined

/** Returns null when the name has no address record. */
export async function lookupEnsAddress(name: string): Promise<`0x${string}` | null> {
  if (!client) {
    clientRpcUrl = ensRpcUrl()
    client = createPublicClient({ chain: mainnet, transport: http(clientRpcUrl) })
  }
  const address = await client.getEnsAddress({ name })
  const result = !address || address === zeroAddress ? null : address
  debugLog("ens resolve", {
    name,
    chain: mainnet.name,
    chainId: mainnet.id,
    rpcUrl: clientRpcUrl,
    resolved: result,
  })
  return result
}

export async function resolveEnsName(name: string): Promise<`0x${string}`> {
  const address = await lookupEnsAddress(name)
  if (!address) throw new RecipientError(`"${name}" does not resolve to an address`)
  return address
}

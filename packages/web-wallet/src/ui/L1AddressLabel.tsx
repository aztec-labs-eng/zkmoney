import { useEffect, useState } from "react"
import { createPublicClient, type Address } from "viem"
import { normalize } from "viem/ens"
import { getConfig, l1ChainFor, l1Transport } from "../config/env"
import { shortAddr } from "./format"

const names = new Map<string, Promise<string | null>>()

function isNormalized(name: string): boolean {
  try {
    return normalize(name) === name
  } catch {
    return false
  }
}

/** The address's ENS primary name on the active L1. Best effort: any failure reads as no name. */
function ensName(address: Address): Promise<string | null> {
  const key = address.toLowerCase()
  let name = names.get(key)
  if (!name) {
    name = (async () => {
      const config = getConfig()
      const chain = l1ChainFor(config.l1ChainId)
      // A local chain has no ENS registry.
      if (!chain.contracts?.ensUniversalResolver) return null
      const client = createPublicClient({ chain, transport: l1Transport(config) })
      const primary = await client.getEnsName({ address })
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

/** An L1 address as its ENS primary name on the active L1, else `0x1234…abcd`. */
export function L1AddressLabel({ address }: { address: string }) {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setName(null)
    void ensName(address as Address).then((n) => live && setName(n))
    return () => {
      live = false
    }
  }, [address])
  return name ? (
    <span className="ww-ens-name" title={`${name}\n${address}`}>
      {name}
    </span>
  ) : (
    <>{shortAddr(address)}</>
  )
}

import { useEffect, useState } from "react"
import type { Address } from "viem"
import { lookupEnsName } from "@obsidion/front-core"
import { ensClient } from "../lib/ens"
import { shortAddr } from "./format"

/** An L1 address as its ENS primary name on the active L1, else `0x1234…abcd`. */
export function L1AddressLabel({ address }: { address: string }) {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setName(null)
    void lookupEnsName(ensClient, address as Address).then((n) => live && setName(n))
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

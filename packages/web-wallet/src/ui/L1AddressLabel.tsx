import { useEnsName } from "@obsidion/front-core"
import { blo } from "blo"
import type { Address } from "viem"
import { ensClient } from "../lib/ens"
import { shortL1Addr } from "./format"

/** An L1 address: its blockie, then its ENS primary name on the active L1 or `0xAbCdE…12345`. */
export function L1AddressLabel({ address }: { address: string }) {
  const name = useEnsName(address, ensClient)
  return (
    <>
      <img className="ww-blockie" src={blo(address as Address)} alt="" width={16} height={16} />
      {name ? (
        <span className="ww-ens-name" title={`${name}\n${address}`}>
          {name}
        </span>
      ) : (
        shortL1Addr(address)
      )}
    </>
  )
}

import { useEnsName } from "@obsidion/front-core"
import { ensClient } from "../lib/ens"
import { shortAddr } from "./format"

/** An L1 address as its ENS primary name on the active L1, else `0x1234…abcd`. */
export function L1AddressLabel({ address }: { address: string }) {
  const name = useEnsName(address, ensClient)
  return name ? (
    <span className="ww-ens-name" title={`${name}\n${address}`}>
      {name}
    </span>
  ) : (
    <>{shortAddr(address)}</>
  )
}

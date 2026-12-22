import { blo } from "blo"
import type { Address } from "viem"
import { l1AddressParts } from "./format"

export function Blockie({ address, size = 16 }: { address: string; size?: number }) {
  return (
    <img className="ww-blockie" src={blo(address as Address)} alt="" width={size} height={size} />
  )
}

export function L1AddressText({ address, cut }: { address: string; cut?: boolean }) {
  const { head, middle, tail } = l1AddressParts(address)
  return (
    <span className="ww-l1-addr">
      <strong>{head}</strong>
      {middle && (cut ? "…" : middle)}
      <strong>{tail}</strong>
    </span>
  )
}

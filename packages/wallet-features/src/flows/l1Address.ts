import { getAddress, isAddress } from "viem"

export function l1AddressParts(address: string): { head: string; middle: string; tail: string } {
  const value = isAddress(address, { strict: false }) ? getAddress(address) : address
  if (value.length <= 12) return { head: value, middle: "", tail: "" }
  return { head: value.slice(0, 7), middle: value.slice(7, -5), tail: value.slice(-5) }
}

export function shortL1Addr(address: string): string {
  const { head, middle, tail } = l1AddressParts(address)
  return middle ? `${head}…${tail}` : head
}

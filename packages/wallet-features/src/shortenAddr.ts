export function shortenAddressSm(address: string) {
  return address.substring(0, 6) + "..." + address.substring(address.length - 4)
}

/** `0x1234…abcd`: the middle ellipsis for addresses and hashes. */
export function shortAddr(value: string): string {
  return value.length <= 10 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`
}

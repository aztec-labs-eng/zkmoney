export function shortenAddressSm(address: string) {
  return address.substring(0, 6) + "..." + address.substring(address.length - 4)
}

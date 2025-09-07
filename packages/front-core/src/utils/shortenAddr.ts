export function shortenAddress(address: string) {
  return (
    address.substring(0, 10) + "..." + address.substring(address.length - 10)
  );
}

export function shortenAddressSm(address: string) {
  return (
    address.substring(0, 6) + "..." + address.substring(address.length - 4)
  );
}

export function shortenTxHash(address: string) {
  return (
    address.substring(0, 10) + "..." + address.substring(address.length - 10)
  );
}

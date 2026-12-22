import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"

export async function compAddrToAztecAddr(compAddr: string) {
  return AztecAddress.fromStringUnsafe(compAddr.slice(0, 66))
}

export async function compAddrToAztecAddrStr(compAddr: string) {
  return (await compAddrToAztecAddr(compAddr)).toString()
}

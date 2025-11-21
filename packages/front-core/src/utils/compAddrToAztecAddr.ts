import { CompleteAddress } from "@aztec/stdlib/contract"

export async function compAddrToAztecAddr(compAddr: string) {
  return (await CompleteAddress.fromString(compAddr)).address
}

export async function compAddrToAztecAddrStr(compAddr: string) {
  return (await compAddrToAztecAddr(compAddr)).toString()
}

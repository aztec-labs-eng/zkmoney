import { zeroAddress } from "viem"
import { NATIVE_ETH } from "@obsidion/l1-contracts/deposit_tokens.js"

export const isNativeEth = (token: string | undefined): boolean => {
  const lower = token?.toLowerCase()
  return lower === zeroAddress || lower === NATIVE_ETH.toString().toLowerCase()
}

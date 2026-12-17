import { zeroAddress } from "viem"
import { NATIVE_ETH } from "@obsidion/l1-contracts/deposit_tokens.js"

/** Whether `token` names ETH: the zero address a recovery uses, or the marker a sweep route uses. */
export const isNativeEth = (token: string | undefined): boolean => {
  const lower = token?.toLowerCase()
  return lower === zeroAddress || lower === NATIVE_ETH.toString().toLowerCase()
}

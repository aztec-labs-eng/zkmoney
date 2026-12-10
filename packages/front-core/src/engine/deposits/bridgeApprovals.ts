import { decodeFunctionData, encodeFunctionData, erc20Abi } from "viem"
import { WalletError } from "../errors"
import type { BridgeInQuote, BridgeTx } from "../../core/services/crossChain/types"

/**
 * A quote's approvals, each granting `allowance` instead of what its bridge call pulls, so a later
 * quote for the same send that pulls up to `allowance` needs no approval of its own. An approval of
 * zero resets the allowance first and stays zero.
 */
export function approvalsUpTo(quote: Pick<BridgeInQuote, "txs">, allowance: bigint): BridgeTx[] {
  return quote.txs.slice(0, -1).map((tx) => {
    const call = decodeFunctionData({ abi: erc20Abi, data: tx.data })
    if (call.functionName !== "approve")
      throw new WalletError("invariant", `A bridge approval calls ${call.functionName}`)
    const [spender, amount] = call.args
    if (amount === 0n) return tx
    return {
      ...tx,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [spender, allowance],
      }),
    }
  })
}

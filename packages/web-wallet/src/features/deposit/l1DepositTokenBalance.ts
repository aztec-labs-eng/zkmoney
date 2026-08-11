import { createPublicClient, erc20Abi, formatUnits, type Address } from "viem"
import { getConfig, l1Transport } from "../../config/env"
import { getOxideTuple, requireTupleField } from "../../config/oxideTuple"

export type L1TokenBalance = {
  /** Raw ERC-20 units. */
  raw: bigint
  /** Display units as a number (for form comparisons). */
  value: number
  /** `${value} ${symbol}` — exact, never rounded up. */
  display: string
  symbol: string
  decimals: number
}

/** Deposit-token balance for `account` on the active network's L1. */
export async function readL1DepositTokenBalance(account: Address): Promise<L1TokenBalance> {
  const config = getConfig()
  const publicClient = createPublicClient({ transport: l1Transport(config) })
  const tuple = await getOxideTuple(config)
  const token = requireTupleField(tuple, "token") as Address
  const [raw, decimals, symbol] = await Promise.all([
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }),
  ])
  const formatted = formatUnits(raw, decimals)
  return {
    raw,
    value: Number(formatted),
    display: `${formatted} ${symbol}`,
    symbol,
    decimals,
  }
}

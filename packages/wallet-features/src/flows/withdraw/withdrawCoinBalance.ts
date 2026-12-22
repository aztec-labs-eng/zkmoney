import { zeroAddress, type Address } from "viem"
import { coinPricing, type CoinPricing } from "../../deposit/coinBalance"
import type { BridgeOutChain } from "./bridgeOutQuote"

export interface WithdrawCoinRead {
  l1: boolean
  token: Address | undefined
  pricing: CoinPricing
}

export function withdrawCoinRead(
  symbol: string,
  chainId: number,
  ctx: {
    l1ChainId: number
    routes: readonly Pick<BridgeOutChain, "chain" | "tokens">[]
    l1Tokens: readonly { symbol: string; address: Address }[] | undefined
  },
): WithdrawCoinRead | undefined {
  const pricing = coinPricing(ctx.l1Tokens ?? [], symbol)
  if (chainId !== ctx.l1ChainId) {
    const route = ctx.routes.find((r) => r.chain.chainId === chainId)
    const token = route?.tokens.find((t) => t.symbol === symbol)?.address
    return token ? { l1: false, token, pricing } : undefined
  }
  if (symbol === "DAI") return { l1: true, token: undefined, pricing }
  if (symbol === "ETH") return { l1: true, token: zeroAddress, pricing }
  const token = ctx.l1Tokens?.find((t) => t.symbol === symbol)?.address
  return token ? { l1: true, token, pricing } : undefined
}

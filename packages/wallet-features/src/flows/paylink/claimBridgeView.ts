import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { QueryState } from "@obsidion/front-core/headless"
import type { BridgeOutToken } from "@obsidion/sdk"
import {
  bridgeOutDecimals,
  type BridgeOutAnswer,
  type BridgeOutChain,
  type BridgeOutChainProfile,
  type BridgeOutPriced,
} from "../withdraw/bridgeOutQuote"
import { claimBridgeKey, type ClaimRouteState } from "./claimRouteTransition"

export interface ClaimBridge {
  route: BridgeOutChain
  token: BridgeOutToken
  decimals: number
  quote?: BridgeOutPriced
  failed: boolean
  feeAtomic?: bigint
}

export function selectClaimBridge(
  state: ClaimRouteState,
  routes: readonly BridgeOutChain[],
  amount: bigint | undefined,
  read: QueryState<BridgeOutAnswer> | undefined,
): ClaimBridge | undefined {
  const { route: chosen } = state
  if (chosen.kind !== "bridge") return undefined
  const route = routes.find((r) => r.chain.chainId === chosen.chainId)
  if (!route) return undefined
  const { token } = chosen
  const decimals = bridgeOutDecimals(token, chosen.chainId)
  const priced =
    amount !== undefined && state.priced?.key === claimBridgeKey(chosen.chainId, token, amount)
      ? state.priced.quote
      : undefined
  const failed = read?.status === "failed" || (read?.status === "ready" && !!read.value.below)
  if (!priced || amount === undefined) return { route, token, decimals, failed }
  const landed = priced.minReceived * 10n ** BigInt(DEFAULT_DECIMALS - decimals)
  return {
    route,
    token,
    decimals,
    quote: priced,
    failed,
    feeAtomic: amount > landed ? amount - landed : 0n,
  }
}

export const claimBridgeCovers = (
  bridge: ClaimBridge,
  amount: bigint | undefined,
  tip: bigint,
): boolean | undefined =>
  bridge.quote && amount !== undefined
    ? amount > bridge.quote.withdrawalFee + bridge.quote.withdrawalRelayerTip + tip
    : undefined

export function claimBridgeChoice(
  bridge: ClaimBridge,
  proverTip: bigint,
):
  | {
      chain: BridgeOutChainProfile
      token: BridgeOutToken
      quote: BridgeOutPriced
      proverTip: bigint
    }
  | undefined {
  const { quote } = bridge
  if (quote?.proverTip !== proverTip) return undefined
  return { chain: bridge.route.chain, token: bridge.token, quote, proverTip }
}

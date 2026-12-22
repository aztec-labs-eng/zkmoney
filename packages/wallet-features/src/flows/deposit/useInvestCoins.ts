import { useMemo } from "react"
import type { DepositTokenOption, DepositTokens, Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { BridgeInvested } from "./bridgeChains"
import { selectBridgeInvested, selectInvestCoins, type InvestCoin } from "./investDeposit"

export function useInvestCoins(
  { investLine }: Pick<Session, "investLine">,
  tokens: Pick<DepositTokens, "options">,
  offered: readonly Pick<DepositTokenOption, "symbol">[],
  settling: boolean,
): InvestCoin[] {
  const { lines } = useStore(investLine)
  return selectInvestCoins(lines, tokens, offered, settling)
}

export function useBridgeInvested(
  { page }: { page: { chain: Pick<Session["page"]["chain"], "spotAssets"> } },
  coins: readonly InvestCoin[],
  settling: boolean,
): BridgeInvested {
  const read = useStore(page.chain.spotAssets, (assets) => assets.status)
  return useMemo(() => selectBridgeInvested(coins, read, settling), [coins, read, settling])
}

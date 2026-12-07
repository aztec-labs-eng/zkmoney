import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import chainsCopy from "@obsidion/wallet-features/chains.copy"
import type { BridgeOutChain } from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { preferredBridgeChain } from "@obsidion/wallet-features/flows/deposit/bridgeChains"
import type { WithdrawFlowEntry } from "@obsidion/wallet-features/withdrawEntry"
import { UNREAD } from "@obsidion/front-core"
import { useOxideTuple } from "@obsidion/wallet-features/flows/withdraw/useOxideTuple"

const NO_ROUTES: readonly BridgeOutChain[] = []

/**
 * The bridge-out routes and what reads them: the chains a withdrawal reaches (Ethereum, then each
 * route's chain), whether the routes are known yet, and the entry "To your app, card or wallet"
 * opens the flow on.
 */
export function useBridgeOutRoutes() {
  const session = useSession()
  const { page } = session
  const tuple = useOxideTuple(session)
  const routesRead = useStore(tuple ? page.bridgeOutRoutes(tuple.l2Token) : UNREAD)
  const routes = routesRead.status === "ready" ? routesRead.value : NO_ROUTES
  const l1ChainId = page.config.l1ChainId
  const bridgeStart = preferredBridgeChain(
    routes.map((route) => route.chain),
    l1ChainId,
  )
  const bridgeEntry: WithdrawFlowEntry = bridgeStart ? { startChainId: bridgeStart.chainId } : {}
  return {
    routes,
    withdrawChains: [
      { chainId: l1ChainId, name: chainsCopy.ethereum },
      ...routes.map(({ chain }) => chain),
    ],
    routesKnown: tuple === null || routesRead.status !== "pending",
    bridgeEntry,
  }
}

/** The chains a withdrawal reaches: Ethereum, then each bridge-out route's chain. */
export function useWithdrawChains() {
  return useBridgeOutRoutes().withdrawChains
}

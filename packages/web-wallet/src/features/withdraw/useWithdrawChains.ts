import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import chainsCopy from "../../ui/chains.copy"
import type { BridgeOutChain } from "@obsidion/wallet-features/engine/withdraw/bridgeOutQuote"
import { UNREAD } from "@obsidion/front-core"
import { useOxideTuple } from "./useOxideTuple"

const NO_ROUTES: BridgeOutChain[] = []

/** The chains a withdrawal reaches: Ethereum, then each bridge-out route's chain. */
export function useWithdrawChains() {
  const { page } = useSession()
  const tuple = useOxideTuple()
  const routesRead = useStore(tuple ? page.bridgeOutRoutes(tuple.l2Token) : UNREAD)
  const routes = routesRead.status === "ready" ? routesRead.value : NO_ROUTES
  return [
    { chainId: page.config.l1ChainId, name: chainsCopy.ethereum },
    ...routes.map(({ chain }) => chain),
  ]
}

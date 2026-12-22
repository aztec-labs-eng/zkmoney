import type { BridgeOutProviderId } from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import type { BridgeInStatus } from "../crossChain/types"

export interface BridgeOutTracking {
  id: BridgeOutProviderId
  status(executeTxHash: Hex): Promise<BridgeInStatus | undefined>
  fill(chainId: number, fillTxHash: Hex, recipient: Address): Promise<bigint | undefined>
}

export interface BridgeOutProvider<Route, Ask, Quote> extends BridgeOutTracking {
  routes(token: string): Promise<Route[]>
  quote(ask: Ask): Promise<Quote>
}

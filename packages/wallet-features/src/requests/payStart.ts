import type { RequestInlinePacket } from "@obsidion/front-core/headless"
import type { BridgeInStart } from "../deposit/depositStart"

export interface PayStart {
  request: RequestInlinePacket
  bridge?: BridgeInStart
  origin?: { chainId: number; symbol: string }
}

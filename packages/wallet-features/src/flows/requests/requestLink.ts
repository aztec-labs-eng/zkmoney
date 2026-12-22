import { formatUnits } from "viem"
import {
  requestMoney,
  type PaymentRequest,
  type RequestInlinePacket,
} from "@obsidion/front-core/headless"

export type RequestLinkProblem = "expired" | "wrongNetwork" | "wrongToken" | "legacyUnverifiable"

export function validateRequestPacket(
  packet: RequestInlinePacket,
  env: { rollupAddress: string; l2Token: string; requireTokenAddress: boolean },
  now: number,
): RequestLinkProblem | null {
  if (packet.expiresAt && now > packet.expiresAt) return "expired"
  if (packet.compact) return null
  if (packet.networkId !== env.rollupAddress) return "wrongNetwork"
  if (packet.tokenAddress) {
    if (packet.tokenAddress.toLowerCase() !== env.l2Token.toLowerCase()) return "wrongToken"
  } else if (env.requireTokenAddress) {
    return "legacyUnverifiable"
  }
  return null
}

export function requestAmountDisplay(packet: RequestInlinePacket): string {
  if (packet.amountAtomic <= 0n) return ""
  return formatUnits(packet.amountAtomic, packet.tokenDecimals ?? 6)
}

export function savedRequestAmountDisplay(request: PaymentRequest): string {
  const { atomic, decimals } = requestMoney(request)
  return atomic > 0n ? formatUnits(atomic, decimals) : ""
}

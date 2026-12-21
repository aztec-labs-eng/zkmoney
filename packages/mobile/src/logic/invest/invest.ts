import type { InvestDepositView } from "@obsidion/mobile-engine/protocol"

/**
 * What the Invest deposit page shows: the address to copy, then to send to, the deposit on its
 * way, the deposit in Invest, or funds over the most one deposit sends.
 */
export type InvestDepositStage = "copy" | "waiting" | "arriving" | "added" | "limit"

export function investDepositStage(
  copied: boolean,
  view: InvestDepositView | undefined,
): InvestDepositStage {
  if (view?.arrived) return "added"
  if (view?.overLimit) return "limit"
  if (view?.funded) return "arriving"
  return copied ? "waiting" : "copy"
}

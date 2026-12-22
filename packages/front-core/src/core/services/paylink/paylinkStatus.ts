import type { LinkFacts } from "../../../types/transactions"

export type PaylinkStatusKind = "awaitingClaim" | "claimed" | "refunded" | "migrated" | "expired"

export function paylinkStatusFor(tx: LinkFacts, nowSec: number): PaylinkStatusKind {
  if (tx.isRefunded) return "refunded"
  if (tx.isClaimed) return "claimed"
  if (tx.isMigrated) return "migrated"
  if (tx.untilClaimable != null && tx.untilClaimable < nowSec) return "expired"
  return "awaitingClaim"
}

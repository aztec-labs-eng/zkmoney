import type { Money, PaymentRequest } from "@obsidion/front-core/headless"
import { requestAmountLabel } from "../format"

const MS_PER_DAY = 86_400_000

export type ShareStatusStyle = "awaitingClaim" | "paid" | "cancelled" | "failed"

export interface ShareStatus {
  label: string
  badgeStyle: ShareStatusStyle
  active: boolean
}

export function requestShareStatus(request: PaymentRequest, now: number): ShareStatus {
  if (request.status === "fulfilled") return { label: "Paid", badgeStyle: "paid", active: false }
  if (request.status === "cancelled")
    return { label: "Cancelled", badgeStyle: "cancelled", active: false }
  if (request.status === "declined")
    return { label: "Declined", badgeStyle: "cancelled", active: false }
  if (request.expiresAt != null && now > request.expiresAt)
    return { label: "Expired", badgeStyle: "failed", active: false }
  return { label: "Unpaid", badgeStyle: "awaitingClaim", active: true }
}

export function linkExpiryLabel(expiresAt: number | undefined, now: number): string | null {
  if (expiresAt == null) return null
  const remaining = expiresAt - now
  if (remaining <= 0) return "Expired"
  const days = Math.ceil(remaining / MS_PER_DAY)
  return days === 1 ? "1 day" : `${days} days`
}

export function requestShareText(amount: Money): string {
  return amount.atomic > 0n
    ? `Requesting ${requestAmountLabel(amount)} on zk.money`
    : "Requesting a payment on zk.money"
}

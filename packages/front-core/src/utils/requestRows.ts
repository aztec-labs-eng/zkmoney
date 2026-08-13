/**
 * Payment-request → activity-feed row projection shared by mobile (Home pending tab + Activity)
 * and web (Activity + Home preview). Pending, non-expired requests only; platforms decorate the
 * rows with their own action sets and avatar rendering.
 */
import type { PaymentRequest } from "../core/storages/RequestStorage"

export interface RequestRowView {
  id: string
  kind: "incoming" | "outgoingContact" | "outgoingLink"
  counterparty: string
  /** Bare tag — drives the gradient avatar and contact navigation. Unset for link requests. */
  contactTag?: string
  statusLabel: "You owe" | "Owes you" | "Pending"
  /** Signed fiat, or "Any amount" for a zero-amount link request. */
  amount: string
  /** Raw USD amount — prefill for a fulfilling send. */
  amountValue: number
  timestampMs: number
  /** Feed-filter direction: money would leave on an incoming request, arrive on an outgoing one. */
  direction: "in" | "out"
}

function usd(amount: number, sign: "+" | "-"): string {
  return `${sign}$${amount.toFixed(2)}`
}

function isExpired(request: PaymentRequest, now: number): boolean {
  return request.expiresAt != null && now > request.expiresAt
}

export interface PaidLinkRowView {
  id: string
  counterparty: string
  amount: string
  timestampMs: number
}

/** Fulfilled outgoing link requests — the Activity stand-in for the collapsed SIPA deposit. */
export function buildPaidLinkRows(
  requests: PaymentRequest[],
  sipaTimeByAddress: ReadonlyMap<string, number>,
): PaidLinkRowView[] {
  return requests
    .filter((r) => r.direction === "outgoing" && r.kind === "link" && r.status === "fulfilled")
    .map((r) => {
      const sipaTime = r.sipaAddress ? sipaTimeByAddress.get(r.sipaAddress.toLowerCase()) : undefined
      return {
        id: r.id,
        counterparty: "Requested via link",
        amount: r.amount > 0 ? usd(r.amount, "+") : "Any amount",
        timestampMs: sipaTime ?? r.createdAt,
      }
    })
}

export function buildRequestRows(requests: PaymentRequest[], now: number): RequestRowView[] {
  return requests
    .filter((r) => r.status === "pending" && !isExpired(r, now))
    .map((r): RequestRowView => {
      const base = { id: r.id, timestampMs: r.createdAt, amountValue: r.amount }
      if (r.direction === "incoming") {
        return {
          ...base,
          kind: "incoming",
          counterparty: `@${r.contactTag}`,
          contactTag: r.contactTag,
          statusLabel: "You owe",
          amount: usd(r.amount, "-"),
          direction: "out",
        }
      }
      if (r.kind === "link") {
        return {
          ...base,
          kind: "outgoingLink",
          counterparty: "Requested via link",
          statusLabel: "Pending",
          amount: r.amount > 0 ? usd(r.amount, "+") : "Any amount",
          direction: "in",
        }
      }
      return {
        ...base,
        kind: "outgoingContact",
        counterparty: `@${r.contactTag}`,
        contactTag: r.contactTag,
        statusLabel: "Owes you",
        amount: usd(r.amount, "+"),
        direction: "in",
      }
    })
}

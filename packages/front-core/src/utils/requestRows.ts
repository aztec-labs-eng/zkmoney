/**
 * Payment-request → activity-feed row projection shared by mobile and web. Platforms decorate the
 * rows with their own action sets and avatars. Fulfilled outgoing links keep a paid-link row;
 * the matching verified receive is omitted from Activity and resolved only for "Paid by".
 */
import type { ContactRow } from "../hooks/useContactsDirectory"
import { resolveContactForTx, type TxContactDirectory } from "../core/txContactResolution"
import type { PaymentRequest } from "../core/storages/RequestStorage"
import type { Transaction } from "../types/transactions"
import { isZeroAddress, validateAddress } from "./validate"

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
  fulfillmentTxHash?: string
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
        fulfillmentTxHash: r.fulfillmentTxHash,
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

/** Lowercase fulfillment hashes for fulfilled outgoing link requests. */
export function paidLinkFulfillmentHashes(
  requests: ReadonlyArray<Pick<PaymentRequest, "direction" | "kind" | "status" | "fulfillmentTxHash">>,
): Set<string> {
  const hashes = new Set<string>()
  for (const request of requests) {
    if (request.direction !== "outgoing" || request.kind !== "link" || request.status !== "fulfilled") {
      continue
    }
    const hash = request.fulfillmentTxHash?.toLowerCase()
    if (hash) hashes.add(hash)
  }
  return hashes
}

/** Drop verified receives whose hash already fulfills a paid request link. */
export function withoutPaidLinkReceives<T extends { action?: string; txHash?: string }>(
  transactions: readonly T[],
  hashes: ReadonlySet<string>,
): T[] {
  if (hashes.size === 0) return transactions.slice()
  return transactions.filter(
    (tx) => tx.action !== "receive" || !tx.txHash || !hashes.has(tx.txHash.toLowerCase()),
  )
}

/** Request-link SIPAs render as the request row, not a generic deposit. */
export function isRequestLinkedSipaDeposit(
  record: { sipaAddress: string },
  requests: ReadonlyArray<Pick<PaymentRequest, "sipaAddress">>,
): boolean {
  const addr = record.sipaAddress.toLowerCase()
  return requests.some((request) => request.sipaAddress?.toLowerCase() === addr)
}

export interface PaidLinkPayer {
  displayName: string
  contact?: ContactRow
}

function payerDisplayName(from: string | undefined, contact: ContactRow | undefined): string | undefined {
  if (contact) return contact.name
  if (!from || isZeroAddress(from) || validateAddress(from)) return undefined
  return from.startsWith("@") ? from : `@${from}`
}

/** Resolve who paid a fulfilled request link from its matching verified receive. */
export function payerForPaidLink(
  request: Pick<PaymentRequest, "fulfillmentTxHash">,
  transactions: ReadonlyArray<Transaction>,
  directory: TxContactDirectory,
): PaidLinkPayer | undefined {
  const hash = request.fulfillmentTxHash?.toLowerCase()
  if (!hash) return undefined
  const tx = transactions.find((row) => row.action === "receive" && row.txHash?.toLowerCase() === hash)
  if (!tx) return undefined
  const from = "from" in tx && typeof tx.from === "string" ? tx.from : undefined
  const senderL2 =
    "senderL2Address" in tx && typeof tx.senderL2Address === "string" ? tx.senderL2Address : undefined
  const contact = resolveContactForTx(from ?? "", senderL2, directory)
  const displayName = payerDisplayName(from, contact)
  if (!displayName) return undefined
  return { displayName, contact }
}

import { PaymentRequestCappedFieldsSchema } from "@obsidion/sdk"
import { encodeRecord } from "../store/persistentStore"
import type { StoredRequest } from "./requests"

/** A cap on stored incoming requests: how many, and their stored size in UTF-8 bytes. */
export interface RequestBudget {
  count: number
  bytes: number
}

/**
 * What the account keeps of the incoming requests it has not paid: open, expired, declined and
 * cancelled ones. Each sender keeps its newest within `perSender`, and the account its newest
 * within `account`. A request within the wire caps is stored in at most about 1.3 KB.
 */
export const INCOMING_REQUEST_BUDGETS = {
  perSender: { count: 20, bytes: 16 * 1024 },
  account: { count: 500, bytes: 256 * 1024 },
} as const satisfies Record<string, RequestBudget>

/**
 * A declined incoming request keeps only what tells a re-delivery of it apart: its id, its
 * requester and its date. The wallet never shows a declined incoming request.
 */
export function declinedIncoming(row: StoredRequest): StoredRequest {
  const { id, contactTag, asset, direction, createdAt, kind } = row
  return { id, contactTag, amount: 0, asset, direction, status: "declined", createdAt, kind }
}

/**
 * A saved row as the budgets keep it. An incoming row whose requester tag, amount, token or network
 * breaks its wire cap came from no wallet, and is dropped. A declined incoming row keeps only what
 * `declinedIncoming` keeps.
 */
export function retainedRow(row: StoredRequest): StoredRequest | undefined {
  if (row.direction !== "incoming") return row
  const capped = PaymentRequestCappedFieldsSchema.safeParse({
    requesterTag: row.contactTag,
    amountAtomic: row.amountAtomic,
    token: row.tokenAddress,
    networkId: row.networkId,
  })
  if (!capped.success) return undefined
  return row.status === "declined" ? declinedIncoming(row) : row
}

const storedBytes = (row: StoredRequest) => new TextEncoder().encode(encodeRecord(row)).length

const fits = (used: RequestBudget, bytes: number, budget: RequestBudget) =>
  used.count + 1 <= budget.count && used.bytes + bytes <= budget.bytes

/**
 * The ids of the incoming requests the budgets drop. Newest first, each unpaid request is kept when
 * it fits in what its sender's and the account's newer kept requests leave of `perSender` and
 * `account`. `paid` names the requests a payment fulfilled, which never count. A dropped request
 * that arrives again is dropped again while the newer requests kept stay as they are.
 */
export function overBudget(stored: readonly StoredRequest[], paid: ReadonlySet<string>): string[] {
  const { perSender, account: accountBudget } = INCOMING_REQUEST_BUDGETS
  const held = stored
    .filter((r) => r.direction === "incoming" && !paid.has(r.id))
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  const senders = new Map<string, RequestBudget>()
  const account: RequestBudget = { count: 0, bytes: 0 }
  const dropped: string[] = []
  for (const row of held) {
    const key = row.contactTag.trim().toLowerCase()
    const sender = senders.get(key) ?? { count: 0, bytes: 0 }
    const bytes = storedBytes(row)
    if (!fits(sender, bytes, perSender) || !fits(account, bytes, accountBudget)) {
      dropped.push(row.id)
      continue
    }
    senders.set(key, { count: sender.count + 1, bytes: sender.bytes + bytes })
    account.count += 1
    account.bytes += bytes
  }
  return dropped
}

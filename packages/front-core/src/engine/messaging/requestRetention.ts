import { PaymentRequestStoredFieldsSchema } from "@obsidion/sdk"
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
 * within `account`. A stored request is at most about 0.9 KB once its fields pass the wire caps.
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
 * A saved row as the budgets keep it: an incoming row the wire caps would refuse today is dropped,
 * and a declined incoming one keeps only what `declinedIncoming` keeps.
 */
export function retainedRow(row: StoredRequest): StoredRequest | undefined {
  if (row.direction !== "incoming") return row
  const fields = PaymentRequestStoredFieldsSchema.safeParse({
    requesterTag: row.contactTag,
    amountAtomic: row.amountAtomic,
    token: row.tokenAddress,
    tokenSymbol: row.asset,
    networkId: row.networkId,
    note: row.note,
  })
  if (!fields.success) return undefined
  return row.status === "declined" ? declinedIncoming(row) : row
}

const storedBytes = (row: StoredRequest) => new TextEncoder().encode(encodeRecord(row)).length

const fits = (used: RequestBudget, bytes: number, budget: RequestBudget) =>
  used.count + 1 <= budget.count && used.bytes + bytes <= budget.bytes

/**
 * The ids of the incoming requests the budgets drop. Of the unpaid ones, newest first, each sender
 * keeps its newest within `perSender` and the account its newest within `account`. Once a
 * request breaks a budget, no older one fits it, so a re-delivered request older than every kept
 * one is dropped again. `paid` names the requests a payment fulfilled, which never count.
 */
export function overBudget(
  stored: readonly StoredRequest[],
  paid: ReadonlySet<string>,
  budgets: { perSender: RequestBudget; account: RequestBudget } = INCOMING_REQUEST_BUDGETS,
): string[] {
  const held = stored
    .filter((r) => r.direction === "incoming" && r.status !== "paid" && !paid.has(r.id))
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
  const senders = new Map<string, RequestBudget>()
  const full = new Set<string>()
  const account: RequestBudget = { count: 0, bytes: 0 }
  let accountFull = false
  const dropped: string[] = []
  for (const row of held) {
    const key = row.contactTag.trim().toLowerCase()
    const sender = senders.get(key) ?? { count: 0, bytes: 0 }
    const bytes = storedBytes(row)
    const fitsSender = !full.has(key) && fits(sender, bytes, budgets.perSender)
    const fitsAccount = !accountFull && fits(account, bytes, budgets.account)
    if (fitsSender && fitsAccount) {
      senders.set(key, { count: sender.count + 1, bytes: sender.bytes + bytes })
      account.count += 1
      account.bytes += bytes
      continue
    }
    dropped.push(row.id)
    if (!fitsSender) full.add(key)
    if (!fitsAccount) accountFull = true
  }
  return dropped
}

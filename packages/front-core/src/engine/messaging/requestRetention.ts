import { encodeRecord } from "../store/persistentStore"
import type { StoredRequest } from "./requests"

export interface RequestBudget {
  count: number
  bytes: number
}

export const INCOMING_REQUEST_BUDGETS = {
  perSender: { count: 20, bytes: 16 * 1024 },
  account: { count: 500, bytes: 256 * 1024 },
} as const satisfies Record<string, RequestBudget>

export function declinedIncoming(row: StoredRequest): StoredRequest {
  const { id, contactTag, asset, direction, createdAt, kind, tokenDecimals } = row
  return {
    id,
    contactTag,
    amountAtomic: "0",
    tokenDecimals,
    asset,
    direction,
    status: "declined",
    createdAt,
    kind,
  }
}

const storedBytes = (row: StoredRequest) => new TextEncoder().encode(encodeRecord(row)).length

const fits = (used: RequestBudget, bytes: number, budget: RequestBudget) =>
  used.count + 1 <= budget.count && used.bytes + bytes <= budget.bytes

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

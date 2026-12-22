import {
  WalletError,
  requestKey,
  type BridgeInPays,
  type Database,
} from "@obsidion/front-core/headless"
import type { Address } from "viem"

export const UNRESOLVED_PAYMENTS_KEY = "webwallet.unresolved-payments"

export const PAY_PAGE_HOLD_MS = 24 * 60 * 60 * 1000

export interface PaymentHold {
  at: number
  submission: string
  sent?: string
}

export type UnresolvedPayments = ReadonlyMap<string, PaymentHold>

export const paymentOf = (
  request: { requestId: string; requesterTag: string },
  standing: boolean,
) => (standing ? `tag:${request.requesterTag}` : `request:${requestKey(request.requestId)}`)

const entry = (network: string, payment: string) => `${network}:${payment.toLowerCase()}`

export const bridgePays =
  (payment: string, now: number) =>
  (paid: BridgeInPays, startTime: number): boolean =>
    payment.startsWith("tag:")
      ? payment.toLowerCase() ===
          paymentOf({ requestId: "", requesterTag: paid.payee }, true).toLowerCase() &&
        now - startTime < PAY_PAGE_HOLD_MS
      : paid.requestId !== undefined &&
        payment === paymentOf({ requestId: paid.requestId, requesterTag: paid.payee }, false)

const lapsed = (key: string, hold: PaymentHold, now: number) =>
  key.includes(":tag:") && now - hold.at >= PAY_PAGE_HOLD_MS

export function paymentHeld(
  state: { unresolvedPayments: UnresolvedPayments },
  network: string,
  payment: string,
  payees: readonly Address[],
  now: number,
): PaymentHold | undefined {
  for (const key of [payment, ...payees].map((p) => entry(network, p))) {
    const hold = state.unresolvedPayments.get(key)
    if (hold && !lapsed(key, hold, now)) return hold
  }
  return undefined
}

function change(
  db: Database,
  next: (held: UnresolvedPayments) => UnresolvedPayments | undefined,
): Promise<void> {
  return db.write(async (w) => {
    const raw = await w.get(UNRESOLVED_PAYMENTS_KEY)
    const held = next(new Map(Object.entries(raw ? (JSON.parse(raw) as object) : {})))
    if (!held) return
    if (held.size === 0) w.remove(UNRESOLVED_PAYMENTS_KEY)
    else w.put(UNRESOLVED_PAYMENTS_KEY, JSON.stringify(Object.fromEntries(held)))
  })
}

export async function holdPayment(
  db: Database,
  network: string,
  payment: string,
  hold: Omit<PaymentHold, "at">,
  now: number,
): Promise<void> {
  if (!db.durable()) throw new WalletError("deposit.holdNotDurable")
  const key = entry(network, payment)
  let other = false
  try {
    await change(db, (held) => {
      const saved = held.get(key)
      other = !!saved && !lapsed(key, saved, now) && saved.submission !== hold.submission
      if (other) return undefined
      const next = new Map([...held].filter(([k, h]) => !lapsed(k, h, now)))
      return next.set(key, { ...hold, at: now })
    })
  } catch (err) {
    throw new WalletError("deposit.holdUnsaved", undefined, { cause: err })
  }
  if (other) throw new WalletError("deposit.sendHeld")
}

export function clearPayment(
  db: Database,
  network: string,
  payments: readonly string[],
  submission?: string,
): Promise<void> {
  return change(db, (held) => {
    const next = new Map(held)
    for (const key of payments.map((p) => entry(network, p))) {
      const saved = held.get(key)
      if (saved && (!submission || saved.submission === submission)) next.delete(key)
    }
    return next.size === held.size ? undefined : next
  })
}

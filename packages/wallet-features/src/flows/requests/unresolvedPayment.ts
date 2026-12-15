/**
 * A request payment this browser sent or approved, with nothing here to show it settled. The pay
 * sheet holds until the payer chooses to pay again. The payer may have no account, so the hold is
 * page device state, saved before a desktop approval or a browser wallet's prompt. It is kept under
 * the request a link names, or under the tag a bare `/pay/<tag>` page pays, never under the deposit
 * address: a reload after a payment lands, or after anyone sends to the link's address, resolves a
 * new one. Another send's hold refuses a new one until the payer chooses to pay again.
 */
import {
  WalletError,
  requestKey,
  type BridgeInPays,
  type Database,
} from "@obsidion/front-core/headless"
import type { Address } from "viem"

/** The device key the holds are saved under, as one JSON object. */
export const UNRESOLVED_PAYMENTS_KEY = "webwallet.unresolved-payments"

/**
 * How long a `/pay/<tag>` page warns after a payment approved on it, whether or not it landed. The
 * page takes many payments by design, so its hold ends on its own; a request link's never does.
 */
export const PAY_PAGE_HOLD_MS = 24 * 60 * 60 * 1000

/** One held payment: when it was approved, under which submission, and what left the wallet. */
export interface PaymentHold {
  at: number
  submission: string
  /** Base units sent, as a decimal string; absent where the sheet did not know it. */
  sent?: string
}

/**
 * Request payments held, by `<network>:<payment>`, and by `<network>:<payee address>` where an
 * older build saved them: each may still be on its way.
 */
export type UnresolvedPayments = ReadonlyMap<string, PaymentHold>

/** What a hold is kept under: the link's request, or the tag of a bare `/pay/<tag>` page. */
export const paymentOf = (
  request: { requestId: string; requesterTag: string },
  standing: boolean,
) => (standing ? `tag:${request.requesterTag}` : `request:${requestKey(request.requestId)}`)

const entry = (network: string, payment: string) => `${network}:${payment.toLowerCase()}`

/**
 * Whether a bridge-in that pays `paid`, started at `startTime`, holds `payment` at `now`: the same
 * request, or the same `/pay/<tag>` page within its hold's lifetime.
 */
export const bridgePays =
  (payment: string, now: number) =>
  (paid: BridgeInPays, startTime: number): boolean =>
    payment.startsWith("tag:")
      ? payment.toLowerCase() ===
          paymentOf({ requestId: "", requesterTag: paid.payee }, true).toLowerCase() &&
        now - startTime < PAY_PAGE_HOLD_MS
      : paid.requestId !== undefined &&
        payment === paymentOf({ requestId: paid.requestId, requesterTag: paid.payee }, false)

/** A `/pay/<tag>` hold past its lifetime holds nothing. */
const lapsed = (key: string, hold: PaymentHold, now: number) =>
  key.includes(":tag:") && now - hold.at >= PAY_PAGE_HOLD_MS

/**
 * The hold on `payment` at `now`, if any. Older builds kept a hold under the payee's address, so
 * one under any of `payees`, the addresses the request was paid at, holds too.
 */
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

/** One commit over the saved holds; `change` returns undefined to leave them. */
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

/**
 * Resolves once the hold is saved, so nothing is approved without it. A database that does not
 * outlive the page cannot hold, so it refuses. `now` dates the hold, and drops lapsed ones.
 */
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

/** Drops the holds on `payments`; with `submission`, only that approval's. */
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

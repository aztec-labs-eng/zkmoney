// The payment the app queues behind the last one, kept with the account's records so that a
// restart of the page or the app that drops it can say so (internal-docs/mobile/README.md, "Paying and
// requesting").
import { bestEffort, bestEffortSync } from "@obsidion/core/errors"
import { memoryStore, type Database, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { QueuedPayment } from "../protocol"

const KEY = "mobile/queued"

/** `value` as a queued payment, or undefined when it is not one. */
export function queuedOf(value: unknown): QueuedPayment | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const { kind, amount, tag, requestId, requesterPin, address, chainId, gas } = value as Record<
    string,
    unknown
  >
  if (kind !== "send" && kind !== "createPaylink" && kind !== "withdraw" && kind !== "moveSavings")
    return undefined
  if (typeof amount !== "string") return undefined
  if (tag !== undefined && typeof tag !== "string") return undefined
  if (requestId !== undefined && typeof requestId !== "string") return undefined
  if (requesterPin !== undefined && typeof requesterPin !== "string") return undefined
  if (address !== undefined && typeof address !== "string") return undefined
  if (
    chainId !== undefined &&
    (typeof chainId !== "number" || !Number.isInteger(chainId) || chainId <= 0)
  )
    return undefined
  if (gas !== undefined && (typeof gas !== "string" || !/^\d+$/.test(gas))) return undefined
  return {
    kind,
    amount,
    ...(tag && { tag }),
    ...(requestId && { requestId }),
    ...(requestId && requesterPin && { requesterPin }),
    ...(address && { address }),
    ...(chainId !== undefined && { chainId }),
    ...(gas && { gas }),
  }
}

export interface QueuedPayments {
  /**
   * The payment an earlier page kept queued, which never went. This page says it, as it says a
   * failed payment: until the app asks for the next one.
   */
  dropped: ReadonlyStore<QueuedPayment | undefined>
  /** Keeps the payment the app queued, in place of any it kept before. */
  hold(payment: QueuedPayment): Promise<void>
  /** Takes out the payment the app queued, which the person cancelled. */
  forget(): Promise<void>
  /** The app asked for a payment: the queued one went, or another, and the dropped one is said. */
  asked(): Promise<void>
}

/**
 * The account's queued payment, in `db`, its Session's records. A page opens one account, so the
 * payment it finds there as it opens was queued under an earlier page, which the page or the app
 * ended before the payment went. It takes that one out as it reads it, so only this page says it.
 * A read that fails, or finds no payment it can read, says nothing, since the account opens without it.
 */
export async function openQueued(db: Database): Promise<QueuedPayments> {
  const keep = (payment: QueuedPayment | undefined) =>
    db.write(async (w) => {
      if (payment) w.put(KEY, JSON.stringify(payment))
      else w.remove(KEY)
    })
  const left = await bestEffort("unknown", db.get(KEY))
  if (left !== undefined) await bestEffort("unknown", keep(undefined))
  const dropped = memoryStore(
    left === undefined
      ? undefined
      : bestEffortSync("unknown", () => queuedOf(JSON.parse(left)), undefined),
  )
  return {
    dropped: dropped.readonly,
    hold: keep,
    forget: () => keep(undefined),
    async asked() {
      dropped.set(undefined)
      await keep(undefined)
    },
  }
}

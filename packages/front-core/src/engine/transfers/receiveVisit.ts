import { subscribedStore } from "../store/liveStore"
import { memoryStore, type ReadonlyStore } from "../store/store"
import type { ReceiveCode } from "./receiveCodes"

/** One showing of Receive, from the screen opening to its leaving. */
export interface ReceiveVisit {
  /** Counts the showings, so a code resolved for an earlier one never shows in a later one. */
  id: number
  /**
   * The id of the code the visit opened, `<networkId>.<tag>`: a later code keeps its amount and note,
   * and another network or name opens the visit again.
   */
  opened?: string
  /** The code to show, once the visit resolved it; none while a paid code's next one is minted. */
  code?: ReceiveCode
  /**
   * The request a payment paid in this visit, while Receive shows its receipt: its code never shows
   * again, and the next code stays as it is until the payee leaves the receipt.
   */
  paid?: string
}

export type ReceiveVisitEvent =
  /** Receive shows again: a new visit, with no code yet. */
  | { type: "start" }
  /** A code the visit resolved, for the code id `opened`. */
  | { type: "code"; visit: number; opened: string; code: ReceiveCode }
  /** The visit's code, for `requestId`, was paid. */
  | { type: "paid"; visit: number; requestId: string }
  /** The payee left the receipt for the next code. */
  | { type: "receiptSeen"; visit: number }

/** An event for an earlier visit, or a payment of a code the visit no longer shows, changes nothing. */
export function receiveVisitTransition(v: ReceiveVisit, e: ReceiveVisitEvent): ReceiveVisit {
  if (e.type === "start") return { id: v.id + 1 }
  if (e.visit !== v.id) return v
  switch (e.type) {
    case "code":
      return e.code.requestId === v.paid ? v : { ...v, opened: e.opened, code: e.code }
    case "paid":
      return v.code?.requestId === e.requestId
        ? { id: v.id, opened: v.opened, paid: e.requestId }
        : v
    case "receiptSeen":
      return { id: v.id, opened: v.opened, code: v.code }
  }
}

/** Receive's visits: a memory **Store** of the one showing now, which its Task and screen share. */
export interface ReceiveVisits {
  /** The visit Receive shows. Subscribing starts a visit, and it lasts until the last reader leaves. */
  readonly visit: ReadonlyStore<ReceiveVisit>
  /** Receive shows: someone reads `visit`. */
  readonly shown: ReadonlyStore<boolean>
  apply(event: Exclude<ReceiveVisitEvent, { type: "start" }>): void
}

export function createReceiveVisits(): ReceiveVisits {
  const shown = memoryStore(false)
  const visit = subscribedStore<ReceiveVisit>({ id: 0 }, () => {
    apply({ type: "start" })
    shown.set(true)
    return () => shown.set(false)
  })
  const apply = (event: ReceiveVisitEvent) => visit.set(receiveVisitTransition(visit.get(), event))
  return { visit: visit.readonly, shown: shown.readonly, apply }
}

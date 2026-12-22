import { subscribedStore } from "../store/liveStore"
import { memoryStore, type ReadonlyStore } from "../store/store"
import type { ReceiveCode } from "./receiveCodes"

export interface ReceiveVisit {
  id: number
  opened?: string
  code?: ReceiveCode
  paid?: string
}

export type ReceiveVisitEvent =
  | { type: "start" }
  | { type: "code"; visit: number; opened: string; code: ReceiveCode }
  | { type: "paid"; visit: number; requestId: string }
  | { type: "receiptSeen"; visit: number }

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

export interface ReceiveVisits {
  readonly visit: ReadonlyStore<ReceiveVisit>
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

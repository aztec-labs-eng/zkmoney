import { WalletError } from "../errors"
import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"
import type { CardSignedIntent } from "./wire"

/** Exact signed bytes survive an ambiguous HTTP response. No session token is persisted. */
export interface CardCommand {
  id: string
  method: "POST" | "PUT"
  path: string
  /** Missing only on legacy records, which cannot prove nonacceptance. */
  authVersion?: string
  intent: CardSignedIntent
  state: "prepared" | "unknown" | "pending" | "completed" | "refused"
  operation?: string
}
export type CardCommandEvent =
  | { type: "prepare"; command: CardCommand }
  | { type: "unknown" }
  | { type: "notAccepted" }
  | { type: "accepted"; operation: string }
  | { type: "resolved"; operation: string; state: "completed" | "refused" }

export function cardCommandTransition(
  current: CardCommand | undefined,
  event: CardCommandEvent,
): CardCommand | undefined {
  if (event.type === "prepare") {
    if (
      current &&
      (current.method !== event.command.method ||
        current.path !== event.command.path ||
        current.authVersion !== event.command.authVersion ||
        JSON.stringify(current.intent) !== JSON.stringify(event.command.intent))
    ) {
      throw new WalletError("card.intentConflict")
    }
    return current ?? { ...event.command, state: "prepared", operation: undefined }
  }
  if (!current || current.state === "completed" || current.state === "refused") return undefined
  if (event.type === "unknown")
    return current.operation ? undefined : { ...current, state: "unknown" }
  if (event.type === "accepted") {
    if (current.operation && current.operation !== event.operation)
      throw new WalletError("card.intentConflict")
    return { ...current, state: "pending", operation: event.operation }
  }
  if (event.type === "notAccepted")
    return current.operation ? undefined : { ...current, state: "refused" }
  if (current.operation !== event.operation) return undefined
  return { ...current, state: event.state }
}

/** The session namespace prevents another account from resuming a saved signed command. */
export function createCardCommands(db: Database) {
  const store = persistentStore<CardCommand>(db, {
    prefix: "card/commands",
    version: 1,
    id: (r) => r.id,
    load: "all",
  })
  return {
    ready: store.ready,
    view: store.view,
    async apply(id: string, event: CardCommandEvent) {
      if (event.type === "prepare" && !db.durable())
        throw new WalletError("card.storageUnavailable")
      if (
        event.type === "prepare" &&
        (event.command.id !== id || event.command.intent.requestRef !== id)
      ) {
        throw new WalletError("card.intentConflict")
      }
      return store.apply(id, (current) => cardCommandTransition(current, event))
    },
  }
}

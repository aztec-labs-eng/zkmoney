import { WalletError } from "../errors"
import type { Database } from "../store/database"
import { persistentStore } from "../store/persistentStore"
import type { CardSignedIntent } from "./wire"

export interface CardWithdrawalCommand {
  vaultId: string
  /** Exact canonical W bytes, encoded as padded Base64. */
  intent: string
  stage: "waitingApproval" | "preparing" | "unknown" | "submitted" | "included" | "delivered"

  txHash?: string
  /** Wallet observation deadline. It does not prove canonical expiry or nonacceptance. */
  expiresAtMs?: number
}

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
  withdrawal?: CardWithdrawalCommand
}
export type CardCommandEvent =
  | { type: "prepare"; command: CardCommand }
  | { type: "withdrawalStart"; operation: string }
  | { type: "withdrawalNotBroadcast" }
  | { type: "withdrawalHash"; txHash: string; expiresAtMs: number }
  | { type: "withdrawalProgress"; stage: "unknown" | "submitted" | "included" }
  | { type: "withdrawalFinalized"; txHash: string }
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
        JSON.stringify(current.intent) !== JSON.stringify(event.command.intent) ||
        current.withdrawal?.vaultId !== event.command.withdrawal?.vaultId ||
        current.withdrawal?.intent !== event.command.withdrawal?.intent)
    ) {
      throw new WalletError("card.intentConflict")
    }
    return (
      current ?? {
        ...event.command,
        state: "prepared",
        operation: undefined,
        withdrawal: event.command.withdrawal
          ? {
              vaultId: event.command.withdrawal.vaultId,
              intent: event.command.withdrawal.intent,
              stage: "waitingApproval",
            }
          : undefined,
      }
    )
  }
  if (!current || current.state === "completed" || current.state === "refused") return undefined
  if (event.type.startsWith("withdrawal")) {
    const withdrawal = current.withdrawal
    if (!withdrawal || !current.operation || current.state !== "pending")
      throw new WalletError("card.intentConflict")
    if (event.type === "withdrawalStart") {
      if (current.operation !== event.operation) throw new WalletError("card.intentConflict")
      return withdrawal.stage === "waitingApproval"
        ? { ...current, withdrawal: { ...withdrawal, stage: "preparing" } }
        : undefined
    }
    // Only a live SDK rejection before onTxHash can reset the attempt. A restart cannot infer it.
    if (event.type === "withdrawalNotBroadcast") {
      if (withdrawal.stage !== "preparing" || withdrawal.txHash)
        throw new WalletError("card.intentConflict")
      return { ...current, withdrawal: { ...withdrawal, stage: "waitingApproval" } }
    }
    if (event.type === "withdrawalHash") {
      if (
        !/^0x[0-9a-fA-F]{64}$/.test(event.txHash) ||
        !Number.isSafeInteger(event.expiresAtMs) ||
        event.expiresAtMs < 0 ||
        (withdrawal.txHash && withdrawal.txHash !== event.txHash) ||
        !["preparing", "unknown"].includes(withdrawal.stage)
      )
        throw new WalletError("card.intentConflict")
      return {
        ...current,
        withdrawal: { ...withdrawal, txHash: event.txHash, expiresAtMs: event.expiresAtMs },
      }
    }
    if (event.type === "withdrawalProgress") {
      if (
        withdrawal.stage === "waitingApproval" ||
        (event.stage !== "unknown" && !withdrawal.txHash)
      )
        throw new WalletError("card.intentConflict")
      return { ...current, withdrawal: { ...withdrawal, stage: event.stage } }
    }
    if (event.type === "withdrawalFinalized") {
      if (!withdrawal.txHash || withdrawal.txHash !== event.txHash)
        throw new WalletError("card.intentConflict")
      return {
        ...current,
        state: "completed",
        withdrawal: { ...withdrawal, stage: "delivered" },
      }
    }
  }
  if (event.type === "unknown")
    return current.operation ? undefined : { ...current, state: "unknown" }
  if (event.type === "accepted") {
    if (current.operation && current.operation !== event.operation)
      throw new WalletError("card.intentConflict")
    return { ...current, state: "pending", operation: event.operation }
  }
  if (event.type === "notAccepted")
    return current.operation ? undefined : { ...current, state: "refused" }
  if (event.type !== "resolved" || current.withdrawal || current.operation !== event.operation)
    return undefined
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
      if (event.type === "prepare" && event.command.withdrawal) {
        await store.ready
        return db.write(async (w) => {
          const key = `card/active-withdrawal/${event.command.withdrawal!.vaultId}`
          const active = await w.get(key)
          if (active && active !== id) {
            const previous = await store.get(active, w)
            if (!previous || !["completed", "refused"].includes(previous.state))
              throw new WalletError("card.intentConflict")
          }
          const next = await store.apply(id, (current) => cardCommandTransition(current, event), w)
          if (next) w.put(key, id)
          return next
        })
      }
      return store.apply(id, (current) => cardCommandTransition(current, event))
    },
  }
}

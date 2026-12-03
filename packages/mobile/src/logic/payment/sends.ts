import type { EngineStore } from "../engineClient/engineClient.ts"
import { onWallet, paymentSince, type EnginePayment } from "./payment.ts"

/** The pay sheet's ask for a send or a withdrawal. */
export interface Send {
  /** When the sheet asked the page for it. */
  at: number
  /** The payment's kind. A paylink's sheet asks for none, since it follows its own payment. */
  kind: "send" | "withdraw"
  /** Wallet carries it: the pay sheet goes. */
  carried?: true
}

export interface Sends {
  get(): Send | undefined
  subscribe(listener: () => void): () => void
  /** The pay sheet asked the page for a payment, now. Returns when, so the sheet keeps its own. */
  ask(kind: Send["kind"]): number
  /** The page replied that it sent the payment: Wallet carries it, whatever its steps showed. */
  carry(): void
  /** A pay sheet opened, or confirmed a new payment: no earlier ask counts. */
  clear(): void
}

/**
 * The pay sheet's ask, which Wallet carries once its passkey answered (docs/mobile/README.md). Only
 * a payment of the ask's kind that began since the ask counts: an earlier one can still be the
 * page's last, and an ask outlives its sheet until the next one opens.
 */
export function followSends(payment: EngineStore<EnginePayment>): Sends {
  let current: Send | undefined
  const listeners = new Set<() => void>()
  const set = (next: Send | undefined) => {
    current = next
    for (const listener of listeners) listener()
  }
  const follow = () => {
    if (!current || current.carried) return
    const ours = paymentSince(payment.get(), current.at)
    if (ours?.kind === current.kind && onWallet(ours)) set({ ...current, carried: true })
  }
  payment.subscribe(follow)
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    ask(kind) {
      const at = Date.now()
      set({ at, kind })
      return at
    },
    carry() {
      if (current && !current.carried) set({ ...current, carried: true })
    },
    clear() {
      if (current) set(undefined)
    },
  }
}

import type { EngineStore } from "../engineClient/engineClient.ts"
import { onWallet, paymentSince, type EnginePayment } from "./payment.ts"

/** The pay sheet's ask for a payment. */
export interface Send {
  /** When the sheet asked the page for it. */
  at: number
  /** Wallet carries it once its passkey answered. A paylink's sheet follows its own payment. */
  carries: boolean
  /** Wallet carries it: the pay sheet goes. */
  carried?: true
}

export interface Sends {
  get(): Send | undefined
  subscribe(listener: () => void): () => void
  /** The pay sheet asked the page for a payment, now. */
  ask(send: { carries: boolean }): void
  /** The page replied that it sent the payment: Wallet carries it, whatever its steps showed. */
  carry(): void
  /** The pay sheet opened afresh, or went back to its form: it asks for nothing. */
  clear(): void
}

/**
 * The pay sheet's ask, which Wallet carries once its passkey answered (docs/mobile/README.md). Only
 * a payment that began since the ask counts: an earlier one can still be the page's last.
 */
export function followSends(payment: EngineStore<EnginePayment>): Sends {
  let current: Send | undefined
  const listeners = new Set<() => void>()
  const set = (next: Send | undefined) => {
    current = next
    for (const listener of listeners) listener()
  }
  const follow = () => {
    if (!current?.carries || current.carried) return
    const ours = paymentSince(payment.get(), current.at)
    if (ours && onWallet(ours)) set({ ...current, carried: true })
  }
  payment.subscribe(follow)
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    ask({ carries }) {
      set({ at: Date.now(), carries })
      follow()
    },
    carry() {
      if (current && !current.carried) set({ ...current, carried: true })
    },
    clear() {
      if (current) set(undefined)
    },
  }
}

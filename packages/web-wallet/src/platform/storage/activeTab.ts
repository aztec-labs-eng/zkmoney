import { WalletError } from "@obsidion/core/errors"
import type { ReadonlyStore, Store } from "@obsidion/front-core"

/**
 * Whether this page is the active tab: the one tab of the origin that runs the wallet. `pending`
 * until the tab has opened its databases. `revoked` once another tab takes over or the boot fails:
 * only a reload, which drops all its state, starts the page over. A revoked page never becomes
 * active again. The page holds it.
 */
export type TabState = "pending" | "active" | "revoked"

export class InactiveTabError extends Error {
  constructor(state: TabState) {
    super(`This tab is not the active zk.money tab: it is ${state}`)
    this.name = "InactiveTabError"
  }
}

export function isActiveTab(tab: ReadonlyStore<TabState>): boolean {
  return tab.get() === "active"
}

export function activateTab(tab: Store<TabState>): void {
  if (tab.get() === "revoked")
    throw new WalletError("invariant", "activateTab called on a revoked tab")
  tab.set("active")
}

export function revokeTab(tab: Store<TabState>): void {
  tab.set("revoked")
}

/**
 * The node, refusing `sendTx` unless this tab is the active tab: a tab another tab took over can no
 * longer record what it sends, so the new active tab would end a transaction it sent as
 * interrupted.
 */
export function sendOnlyWhileActive<T extends object>(node: T, tab: ReadonlyStore<TabState>): T {
  return new Proxy(node, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property)
      if (typeof value !== "function") return value
      // Bound to the target: the client underneath synthesizes its methods per read.
      const method = value.bind(target) as (...args: unknown[]) => unknown
      if (property !== "sendTx") return method
      return async (...args: unknown[]) => {
        const state = tab.get()
        if (state !== "active") throw new InactiveTabError(state)
        return method(...args)
      }
    },
  })
}

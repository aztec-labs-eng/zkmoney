import { WalletError } from "@obsidion/core/errors"
import type { ReadonlyStore, Store } from "@obsidion/front-core"

export type TabState = "pending" | "active" | "revoked"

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

export function sendOnlyWhileActive<T extends object>(node: T, tab: ReadonlyStore<TabState>): T {
  return new Proxy(node, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property)
      if (typeof value !== "function") return value
      const method = value.bind(target) as (...args: unknown[]) => unknown
      if (property !== "sendTx") return method
      return async (...args: unknown[]) => {
        const state = tab.get()
        if (state !== "active")
          throw new WalletError(
            "withdrawal.inactiveTab",
            `This tab is not the active zk.money tab: it is ${state}`,
            { data: { state } },
          )
        return method(...args)
      }
    },
  })
}

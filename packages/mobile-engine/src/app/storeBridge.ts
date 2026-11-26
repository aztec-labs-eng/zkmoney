// The app reads the signed-in Session's Stores and runs its flows by name, over the bridge.
import { WalletError } from "@obsidion/core/errors"
import { encodeRecord, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { BridgedActions, BridgedStores } from "../protocol"

/** What a Session puts on the bridge. The protocol's types check each entry. */
export interface Bridged {
  stores: { [S in keyof BridgedStores]: ReadonlyStore<BridgedStores[S]> }
  actions: {
    [A in keyof BridgedActions]: (
      params: BridgedActions[A]["params"],
    ) => Promise<BridgedActions[A]["result"]>
  }
}

export interface StoreBridge {
  subscribe(params: { id: string; store: string }): null
  unsubscribe(params: { id: string }): null
  /** The action named `method`, when the signed-in Session has one. */
  action(method: string): ((params: never) => Promise<unknown>) | undefined
  close(): void
}

/**
 * Mirrors Stores to the app. Once the app subscribes to a Store by name, `post` gets its value, and
 * again after each change to it. The changes of one front-core batch go out as one message, so a
 * derived Store never reaches the app ahead of its sources.
 */
export function storeBridge(
  current: () => Bridged | undefined,
  post: (values: string) => void,
): StoreBridge {
  const subscribed = new Map<string, () => void>()
  /** Each subscription's last value as JSON, which the bridge does not post twice. */
  const sent = new Map<string, string>()
  let pending: Set<string> | undefined
  const queue = (id: string, value: unknown) => {
    // JSON drops an undefined member, and the app must hear a Store that empties.
    const encoded = encodeRecord(value ?? null)
    if (sent.get(id) === encoded) return
    sent.set(id, encoded)
    if (!pending) {
      const ids = (pending = new Set())
      queueMicrotask(() => {
        pending = undefined
        const values = [...ids].flatMap((i) => {
          const json = sent.get(i)
          return json === undefined ? [] : [`${JSON.stringify(i)}:${json}`]
        })
        if (values.length > 0) post(`{${values.join(",")}}`)
      })
    }
    pending.add(id)
  }
  const session = () => {
    const bridged = current()
    if (!bridged) throw new WalletError("invariant", "no account is signed in")
    return bridged
  }
  return {
    subscribe({ id, store: name }) {
      const { stores } = session()
      if (!Object.hasOwn(stores, name)) throw new WalletError("invariant", `no store named ${name}`)
      const store: ReadonlyStore<unknown> = stores[name as keyof BridgedStores]
      subscribed.get(id)?.()
      sent.delete(id)
      subscribed.set(
        id,
        store.subscribe(() => queue(id, store.get())),
      )
      queue(id, store.get())
      return null
    },
    unsubscribe({ id }) {
      subscribed.get(id)?.()
      subscribed.delete(id)
      sent.delete(id)
      return null
    },
    action(method) {
      const actions = current()?.actions
      return actions && Object.hasOwn(actions, method)
        ? (actions[method as keyof BridgedActions] as (params: never) => Promise<unknown>)
        : undefined
    },
    close() {
      for (const stop of subscribed.values()) stop()
      subscribed.clear()
      sent.clear()
    },
  }
}

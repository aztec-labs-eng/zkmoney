import { useSyncExternalStore } from "react"
import type { BridgedStores, StoreName } from "@obsidion/mobile-engine/protocol"
import type { EngineClient } from "./engineClient.ts"

/** Reads one of the page's Stores, as the web's `useStore` reads front-core's. */
export function useEngineStore<S extends StoreName>(
  client: Pick<EngineClient, "store">,
  name: S,
): BridgedStores[S] | undefined {
  const store = client.store(name)
  return useSyncExternalStore(store.subscribe, store.get)
}

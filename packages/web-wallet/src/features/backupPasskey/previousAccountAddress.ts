import { memoryStore } from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"

const KEY = "obsidion_previous_account_address"

const store = memoryStore<string | undefined>(undefined)
let saved: string | undefined

/**
 * The previous account the watcher last found, saved per account so the feed and the bell know it
 * from the first frame rather than once the watcher's search answers. A store of its own: the
 * session, which builds the bell, cannot import the watcher, which imports the session.
 */
export const previousAccountAddress = store.readonly

/** Reads the saved address of the account the session opens for. */
export function loadPreviousAccountAddress(): void {
  saved = webStorage.getItemNow(KEY) ?? undefined
  store.set(saved)
}

/** The watcher's finding, saved for the next open; undefined when the account has none. */
export function savePreviousAccountAddress(address: string | undefined): void {
  store.set(address)
  if (address === saved) return
  saved = address
  const write = address ? webStorage.setItem(KEY, address) : webStorage.removeItem(KEY)
  write.catch((err: unknown) => console.warn("[previousAccount] address not saved", err))
}

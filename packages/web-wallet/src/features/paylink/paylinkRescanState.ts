import { useSyncExternalStore } from "react"
import { createExternalState } from "../../lib/externalState"

/** The account whose latest paylink rescan on this page read every link it made. */
const rescanned = createExternalState<string | undefined>(undefined)

export function markPaylinksRescanned(account: string | undefined): void {
  rescanned.set(account?.toLowerCase())
}

/**
 * Whether this page's stored rows hold every paylink `account` made. A fresh device has none until
 * the rescan rebuilds them from chain, after the wallet mounts.
 */
export function usePaylinksRescanned(account: string | undefined): boolean {
  const done = useSyncExternalStore(rescanned.subscribe, rescanned.get, rescanned.get)
  return !!account && done === account.toLowerCase()
}

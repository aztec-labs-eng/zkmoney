/**
 * Provider seam over the PendingRegistrationStore singleton. The adapter is registered at both
 * entry roots (`app/_layout.tsx`, `app/onboarding.tsx` — module scope, ahead of any render) and by
 * the test helper; consumers import only this module, so no read guards against boot ordering and
 * no suite pulls the native AsyncStorage chain in through src/platform.
 */
import { PendingRegistrationStore, type IStorageAdapter } from "@obsidion/front-core"

let adapter: IStorageAdapter | undefined

/**
 * Keeps the first adapter of a given class — a same-class re-registration (Fast Refresh
 * re-evaluating the root layout) wraps the same backing storage, so nothing forks. A different
 * class WOULD fork state between consumers, so it throws.
 */
export function providePendingRegistrationAdapter(next: IStorageAdapter): void {
  if (adapter && adapter.constructor !== next.constructor) {
    throw new Error("pendingRegistrationStore: a different adapter class is already registered")
  }
  adapter ??= next
}

export function pendingRegistrationStore(): PendingRegistrationStore {
  if (!adapter) throw new Error("pendingRegistrationStore: no adapter registered")
  return PendingRegistrationStore.get(adapter)
}

/** Test seam: drops the registered adapter alongside the suite's singleton reset. */
export function resetPendingRegistrationAdapter(): void {
  adapter = undefined
}
